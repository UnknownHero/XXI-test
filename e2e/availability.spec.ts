import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { visibleAvailability } from '../src/server/agent-availability'

test('На новой установке без подписки сразу открывается ручной режим, проверка доступности не вызывает модель', async () => {
  const oldMode = process.env.AGENT_MODE,
    oldUrl = process.env.AGENT_URL
  const paths: string[] = []
  const server = createServer((req, res) => {
    paths.push(req.url || '')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ok: true, ready: false }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    process.env.AGENT_MODE = 'pi'
    process.env.AGENT_URL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const render = () => visibleAvailability({ id: 'учебный-диалог', agentPaused: false })
    const [chat, ticket] = await Promise.all([render(), render()])
    expect(chat.agentPaused && ticket.agentPaused).toBe(true)
    expect(paths).toEqual(['/health'])
  } finally {
    if (oldMode === undefined) delete process.env.AGENT_MODE
    else process.env.AGENT_MODE = oldMode
    if (oldUrl === undefined) delete process.env.AGENT_URL
    else process.env.AGENT_URL = oldUrl
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})
