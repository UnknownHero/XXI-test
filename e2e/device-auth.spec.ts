import { test, expect } from '@playwright/test'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

type State = {
  state: 'disconnected' | 'pending' | 'connected' | 'expired' | 'denied' | 'error'
  userCode?: string
  verificationUrl?: string
  expiresAt?: string
}
const prefix = '/openai-device'
let server: Server
let url: string
let web: ChildProcess | undefined
let dir: string
let current: State
let issuing: number

test.beforeEach(async () => {
  const { createAdminServer } = await import(pathToFileURL(resolve('agent/admin-http.mjs')).href)
  current = { state: 'disconnected' }
  issuing = 0
  dir = await mkdtemp(join(tmpdir(), 'clinic-pi-ingress-'))
  server = createAdminServer({
    assetsDir: resolve('admin-ui/dist'),
    deviceAuth: {
      async status() {
        return current
      },
      async start() {
        if (current.state === 'connected' || current.state === 'pending') return current
        issuing++
        current = {
          state: 'pending',
          userCode: 'DEMO-000' + issuing,
          verificationUrl: 'https://auth.openai.com/codex/device',
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        }
        // Два HTTP-запроса могут пересечься, пока провайдер выдаёт код.
        await new Promise((resolve) => setTimeout(resolve, 40))
        return current
      },
    },
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const target = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const reservation = createServer()
  await new Promise<void>((done) => reservation.listen(0, '127.0.0.1', done))
  const port = (reservation.address() as AddressInfo).port
  await new Promise<void>((done) => reservation.close(() => done()))
  web = spawn(process.execPath, ['.output/server/index.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: String(port),
      PI_ADMIN_URL: target,
      DB_PATH: join(dir, 'desk.sqlite'),
      AGENT_MODE: 'fixture',
      NODE_ENV: 'production',
    },
    stdio: 'ignore',
  })
  url = 'http://127.0.0.1:' + port
  await expect
    .poll(async () => {
      try {
        return (await fetch(url)).status
      } catch {
        return 0
      }
    })
    .toBe(200)
})
test.afterEach(async () => {
  if (web && web.exitCode === null && web.signalCode === null) {
    const stopped = once(web, 'exit')
    web.kill('SIGTERM')
    await stopped
  }
  web = undefined
  if (dir) await rm(dir, { recursive: true, force: true })
  server.closeAllConnections()
  await new Promise<void>((done) => server.close(() => done()))
})

test('Оператор получает код с отдельной страницы только после нажатия кнопки', async ({ page }) => {
  // У теста есть только тестовый сервер. Ссылку на провайдера проверяем в DOM.
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === url) return route.continue()
    return route.abort()
  })
  const badge = page.locator('[data-auth-state]')
  const code = page.locator('[data-device-code]')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const refresh = button('Обновить статус')
  await page.goto(url)
  await expect(page.getByRole('heading', { name: 'Вход в систему' })).toBeVisible()
  const response = await page.goto(url + prefix)
  expect(response?.headers()['cache-control']).toContain('no-store')
  await expect(page.getByRole('heading', { name: 'Подключение Pi' })).toBeVisible()
  await expect(page.getByLabel('Код владельца')).toHaveCount(0)
  await expect(button('Получить код')).toBeVisible()
  expect(issuing).toBe(0)
  await expect(badge).toHaveText('Не подключён')
  await page.reload()
  await expect(badge).toHaveAttribute('data-auth-state', 'disconnected')
  expect(issuing).toBe(0)
  await button('Получить код').click()
  await expect(code).toHaveText('DEMO-0001')
  await expect(page.getByRole('link', { name: 'Открыть OpenAI' })).toHaveAttribute(
    'href',
    'https://auth.openai.com/codex/device',
  )
  await expect(button('Скопировать код')).toBeVisible()
  await expect(badge).toHaveText('Ожидает подтверждения')
  await page.reload()
  await expect(code).toHaveText('DEMO-0001')
  expect(issuing).toBe(1)

  for (const [state, title] of [
    ['expired', 'Срок кода истёк'],
    ['denied', 'Доступ отклонён'],
    ['error', 'Ошибка авторизации'],
  ] as const) {
    current = { state }
    await refresh.click()
    await expect(badge).toHaveText(title)
    await expect(code).toHaveCount(0)
    const next = issuing + 1
    await button(state === 'expired' ? 'Обновить код' : 'Получить новый код').click()
    await expect(code).toHaveText('DEMO-000' + next)
  }

  current = { state: 'connected' }
  await refresh.click()
  await expect(badge).toHaveText('Подключён')
  await expect(code).toHaveCount(0)
  await expect(button('Получить код')).toHaveCount(0)
  await page.reload()
  await expect(badge).toHaveText('Подключён')
  expect(issuing).toBe(4)
})

test('Два браузера одновременно запрашивают код; только инициатор видит его и продолжает попытку после обновления', async ({
  browser,
}) => {
  const first = await browser.newContext()
  const second = await browser.newContext()
  const api = url + prefix + '/api'
  try {
    const contexts = [first, second]
    const pages = await Promise.all(contexts.map((ctx) => ctx.newPage()))
    for (const page of pages) {
      await page.goto(url + prefix)
      await expect(page.getByRole('button', { name: 'Получить код', exact: true })).toBeVisible()
    }
    const post = (context: typeof first) =>
      context.request.post(api + '/device', { headers: { Origin: url }, data: {} })
    const responses = await Promise.all(
      pages.map(async (page) => {
        const [response] = await Promise.all([
          page.waitForResponse(
            (res) => res.url() === api + '/device' && res.request().method() === 'POST',
          ),
          page.getByRole('button', { name: 'Получить код', exact: true }).click(),
        ])
        return response
      }),
    )
    const payloads = await Promise.all(responses.map((res) => res.json()))
    expect(responses.map((res) => res.status())).toEqual([200, 200])
    expect(payloads.map((p) => p.state).sort()).toEqual(['pending', 'pending_elsewhere'])
    const winner = payloads.findIndex((p) => p.state === 'pending')
    const other = 1 - winner
    expect((await responses[winner].allHeaders())['set-cookie']).toMatch(
      /pi_device_flow=.*; HttpOnly/i,
    )
    expect((await responses[other].allHeaders())['set-cookie']).toBeUndefined()
    const assertHidden = (snapshot: Record<string, unknown>) => {
      expect(snapshot.state).toBe('pending_elsewhere')
      expect(Object.keys(snapshot).filter((k) => k !== 'state' && k !== 'expiresAt')).toEqual([])
    }
    assertHidden(payloads[other])
    expect(payloads[winner].userCode).toBe('DEMO-0001')
    await Promise.all(pages.map((page) => page.reload()))
    await expect(pages[winner].locator('[data-device-code]')).toHaveText('DEMO-0001')
    await expect(pages[other].locator('[data-auth-state]')).toHaveText(
      'Подключение в другом браузере',
    )
    await expect(pages[other].locator('[data-device-code]')).toHaveCount(0)
    await expect(pages[other].getByRole('link', { name: 'Открыть OpenAI' })).toHaveCount(0)
    await expect(
      pages[other].getByRole('button', { name: 'Получить код', exact: true }),
    ).toHaveCount(0)
    const repeats = await Promise.all([post(contexts[other]), post(contexts[winner])])
    assertHidden(await repeats[0].json())
    expect((await repeats[1].json()).userCode).toBe('DEMO-0001')
    expect(issuing).toBe(1)
    current = { state: 'connected' }
    for (const page of pages) {
      await page.getByRole('button', { name: 'Обновить статус' }).click()
      await expect(page.locator('[data-auth-state]')).toHaveText('Подключён')
      await expect(page.locator('[data-device-code]')).toHaveCount(0)
    }
  } finally {
    await Promise.all([first.close(), second.close()])
  }
})

test('Уже подключённый Pi виден новому браузеру без повторного входа', async ({
  page,
  request,
}) => {
  current = { state: 'connected' }
  const api = url + prefix + '/api'
  const get = await request.get(api + '/status')
  expect(await get.json()).toEqual({ state: 'connected' })
  await page.goto(url + prefix)
  await expect(page.locator('[data-auth-state]')).toHaveText('Подключён')
  await expect(page.getByText('Аккаунт ChatGPT подключён к Pi.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Получить код' })).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-auth-state]')).toHaveText('Подключён')
  const reissue = await request.post(api + '/device', { headers: { Origin: url }, data: {} })
  expect(reissue.status()).toBe(200)
  expect(await reissue.json()).toEqual({ state: 'connected' })
  expect(reissue.headers()['set-cookie']).toBeUndefined()
  expect(issuing).toBe(0)
})

test('Выдача кода требует POST со страницы клиента и не требует отдельной разблокировки', async ({
  request,
}) => {
  const api = url + prefix + '/api'
  const get = await request.get(api + '/status')
  expect(get.status()).toBe(200)
  expect(await get.json()).toEqual({ state: 'disconnected' })
  expect(get.headers()['cache-control']).toContain('no-store')
  expect(get.headers()['set-cookie']).toBeUndefined()
  expect(get.headers()['access-control-allow-origin']).toBeUndefined()
  const post = (headers: Record<string, string>, data: object | string = {}) =>
    request.post(api + '/device', { headers, data })
  expect((await post({})).status()).toBe(403)
  expect((await post({ Origin: 'http://example.invalid' })).status()).toBe(403)
  expect((await post({ Origin: url, 'Content-Type': 'text/plain' }, '{}')).status()).toBe(415)
  expect((await post({ Origin: url }, { extra: true })).status()).toBe(400)
  expect((await request.get(api + '/device')).status()).toBe(405)
  expect(
    (await request.post(api + '/unlock', { headers: { Origin: url }, data: {} })).status(),
  ).toBe(404)
  expect(issuing).toBe(0)
  // TLS завершается перед веб-приложением: HTTP идёт на локальный стенд,
  // заголовки Host/Origin представляют внешний HTTPS-адрес.
  const publicHost = 'desk.example.test'
  const secure = await post({ Host: publicHost, Origin: 'https://' + publicHost })
  expect(secure.status()).toBe(200)
  expect((await secure.json()).state).toBe('pending')
  expect(secure.headers()['set-cookie']).toContain('pi_device_flow=')
  expect(secure.headers()['set-cookie']).toMatch(/; Secure(?:;|$)/i)
  expect(issuing).toBe(1)
})
