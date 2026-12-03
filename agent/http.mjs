import { createServer } from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { checkInput, ServiceError } from './contract.mjs'

const digest = value => createHash('sha256').update(value).digest()
function send(res, status, data, extra = {}) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...extra})
  res.end(JSON.stringify(data))
}
async function body(req) {
  const buffers = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 160000) throw new ServiceError(413,'TOO_LARGE','Запрос слишком большой.')
    buffers.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(buffers).toString('utf8')) }
  catch { throw new ServiceError(400,'INVALID_JSON','Требуется объект JSON.') }
}

export function createAgentServer({ key, identity, infer, ready, timeoutMs = 60000 }) {
  if (!key?.trim()) throw new Error('AGENT_KEY is required.')
  const secretHash = digest(key)
  let active = 0
  let lastSuccess = null
  let lastFailure = null
  const server = createServer({ headersTimeout:10000, requestTimeout:15000 }, async (req, res) => {
    const path = req.url?.split('?')[0]
    if (req.method === 'GET' && path === '/health') {
      return send(res, 200, {ok:true,ready:await ready(),...identity,configured:identity,active,limit:2,lastSuccess,lastFailure})
    }
    if (req.method !== 'POST' || !['/route','/chat'].includes(path)) return send(res,404,{error:'Неизвестный маршрут.'})
    const kind = path.slice(1)
    function fail(status, code, message, headers, turns) {
      lastFailure = { kind, at:new Date().toISOString(), code, status }
      send(res, status, {code,error:message,...(turns ? {turns} : {})},headers)
    }
    const supplied = req.headers['x-agent-key']
    if (typeof supplied !== 'string' || !timingSafeEqual(secretHash,digest(supplied))) {
      return fail(401,'UNAUTHORIZED','Требуется ключ сервиса.')
    }
    if (active >= 2) return fail(429,'OVERLOADED','Pi занят. Повторите запрос.',{'Retry-After':'2'})
    if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
      return fail(415,'CONTENT_TYPE','Требуется application/json.')
    }
    const controller = new AbortController()
    const disconnected = () => { if (!res.writableEnded) controller.abort() }
    res.once('close', disconnected)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    active++
    try {
      const input = checkInput(kind, await body(req))
      controller.signal.throwIfAborted()
      const answer = await infer(kind,input,controller.signal)
      controller.signal.throwIfAborted()
      const {source,provider,model,thinking,providerThinking,responseModel,api,durationMs,modelTurns,requestUsage,receipt} = answer.meta
      lastSuccess = {source,provider,model,thinking,providerThinking,responseModel,api,durationMs,modelTurns,requestUsage,receipt,at:new Date().toISOString(),kind}
      send(res,200,answer)
    } catch (error) {
      if (timedOut) fail(504,'MODEL_TIMEOUT','Истекло время ожидания модели.',undefined,error?.turns)
      else if (controller.signal.aborted) fail(499,'CLIENT_ABORT','Клиент закрыл запрос.')
      else if (error instanceof ServiceError) fail(error.status,error.code,error.message,undefined,error.turns)
      else fail(502,'PI_FAILURE','Вызов Pi не завершён. Повторите запрос.')
    } finally {
      clearTimeout(timer)
      res.removeListener('close',disconnected)
      active--
    }
  })
  server.maxConnections = 32
  return server
}
