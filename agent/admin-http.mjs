import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}

function respond(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

const cookieName = 'pi_device_flow='

function ownsAttempt(cookieHeader, attempt) {
  if (!attempt?.token) return false
  const matching = (cookieHeader || '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(cookieName))
  if (matching.length !== 1) return false
  const supplied = Buffer.from(matching[0].slice(cookieName.length))
  const expected = Buffer.from(attempt.token)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

export function createAdminServer({ deviceAuth, assetsDir }) {
  // The SDK also holds pending device grants in memory. A new process restores
  // completed OAuth from its volume and can issue a fresh code if needed.
  let attempt = null

  async function deviceState(req, res, start) {
    for (;;) {
      const observedAttempt = attempt
      if (observedAttempt?.starting) return {state:'pending_elsewhere'}
      const status = await deviceAuth.status()
      // Another POST may have reserved or completed a start while we awaited Pi.
      if (observedAttempt !== attempt) continue
      if (status.state === 'pending') {
        if (ownsAttempt(req.headers.cookie, observedAttempt)) return status
        return status.expiresAt
          ? {state:'pending_elsewhere', expiresAt:status.expiresAt}
          : {state:'pending_elsewhere'}
      }
      if (observedAttempt) observedAttempt.token = null
      if (!start || status.state === 'connected') return {state:status.state}

      // Reserve before calling the SDK. No caller-supplied token can claim a
      // new grant, and concurrent requests never share the code.
      const mine = {token:randomBytes(32).toString('base64url'), starting:true}
      attempt = mine
      try {
        const issued = await deviceAuth.start()
        if (issued.state === 'pending') {
          const secure = req.headers.origin.startsWith('https://') ? '; Secure' : ''
          res.setHeader('Set-Cookie', cookieName + mine.token + '; Path=/openai-device; Max-Age=960; HttpOnly; SameSite=Strict' + secure)
          return issued
        }
        mine.token = null
        return {state:issued.state}
      } finally {
        mine.starting = false
      }
    }
  }

  const server = createServer({ headersTimeout: 10000, requestTimeout: 15000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")

    const host = req.headers.host
    if (!host || !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?$/i.test(host)) return respond(res, 400, {error:'Некорректный адрес.'})
    const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
    const urlPath = req.url?.split('?')[0] || ''
    const prefix = '/openai-device'
    if (urlPath !== prefix && !urlPath.startsWith(prefix + '/')) return respond(res, 404, {error:'Страница не найдена.'})
    const path = urlPath.slice(prefix.length) || '/'
    try {
      if (['/api/device', '/api/status'].includes(path)) {
        const origin = req.headers.origin
        const originAllowed = origin === 'https://' + host || (loopback && origin === 'http://' + host)
        if ((origin && !originAllowed) || (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))) {
          return respond(res, 403, { error: 'Откройте страницу подключения в отдельной вкладке.' })
        }
        if (path === '/api/status' && req.method === 'GET') return respond(res, 200, await deviceState(req, res, false))
        if (path === '/api/device' && req.method === 'POST') {
          if (!originAllowed) return respond(res, 403, { error: 'Откройте страницу на своём домене через HTTPS или на localhost.' })
          if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            return respond(res, 415, { error: 'Требуется application/json.' })
          }
          let body = ''
          for await (const chunk of req) {
            if (Buffer.byteLength(body) + chunk.length > 1024) return respond(res, 413, { error: 'Слишком большой запрос.' })
            body += chunk.toString('utf8')
          }
          if (!/^\s*\{\s*\}\s*$/.test(body)) return respond(res, 400, { error: 'Ожидается пустой объект.' })
          return respond(res, 200, await deviceState(req, res, true))
        }
        res.setHeader('Allow', path === '/api/status' ? 'GET' : 'POST')
        return respond(res, 405, { error: 'Метод недоступен.' })
      }

      const file = path === '/' ? 'index.html' :
        (/^\/assets\/[a-zA-Z0-9._-]+$/.test(path) ? path.slice(1) : null)
      if (!file || !types[extname(file)] || !['GET', 'HEAD'].includes(req.method)) {
        return respond(res, 404, { error: 'Страница не найдена.' })
      }
      const bytes = await readFile(join(assetsDir, file))
      res.writeHead(200, { 'Content-Type': types[extname(file)], 'Content-Length': bytes.length })
      res.end(req.method === 'HEAD' ? undefined : bytes)
    } catch (error) {
      if (error?.code === 'ENOENT') return respond(res, 404, { error: 'Страница не найдена.' })
      return respond(res, 503, { error: 'Сервис подключения временно недоступен.' })
    }
  })
  return server
}
