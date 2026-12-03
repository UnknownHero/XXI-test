import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTicket, decide, ticketDetail, advance } from '../src/engine/api'
import { newChat, getChat, say, confirmChat } from '../src/chat'
import { getDb } from '../src/engine/db'

test.describe('Чат с отдельными временными БД', () => {
  let temp: string
  let originalEnv: NodeJS.ProcessEnv

  test.beforeEach(() => {
    originalEnv = { ...process.env }
    temp = mkdtempSync(join(tmpdir(), 'clinic-access-'))
    process.env.DB_PATH = join(temp, 'tickets.db')
  })
  test.afterEach(() => {
    getDb().close()
    for (const name of [
      'DB_PATH',
      'AGENT_MODE',
      'AGENT_URL',
      'KNOWLEDGE_URL',
      'AGENT_KEY',
      'PI_MODEL',
      'PI_THINKING',
    ]) {
      if (originalEnv[name] === undefined) delete process.env[name]
      else process.env[name] = originalEnv[name]
    }
    rmSync(temp, { recursive: true, force: true })
  })

  test('Права на сервере и повтор подтверждения чата', async () => {
    process.env.AGENT_MODE = 'fixture'
    expect(() => createTicket('admin_mhc', 'E01', 'Детская', 'Тест')).toThrow()
    const chat = newChat('admin_mhc')
    expect(() => getChat('admin_child', chat.id)).toThrow()
    const message = 'Не работает принтер в регистратуре'
    const first = await say('admin_mhc', chat.id, message, 'msg-1')
    expect(first.messages.at(-1)?.source).toBe('fixture')
    expect((await say('admin_mhc', chat.id, message, 'msg-1')).messages).toEqual(first.messages)
    const closed = confirmChat('admin_mhc', chat.id, first.draftVersion!)
    expect(closed.closed).toBe(true)
    const id = closed.ticketId!
    expect(confirmChat('admin_mhc', chat.id, first.draftVersion!).ticketId).toBe(id)
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM tickets').get()?.n).toBe(1)
    await expect(say('admin_mhc', chat.id, 'Вторая задача', 'msg-2')).rejects.toThrow()
    expect(() => ticketDetail('admin_child', id)).toThrow()
    expect(() => ticketDetail('it', id)).toThrow()
    expect(() => decide('admin_mhc', id, 'ИТ')).toThrow()
    expect(() => advance('dispatcher', id, 'delivered')).toThrow()
  })

  test('HTTP-сбой, повтор и запоздалый ответ агента сохраняют ровно один актуальный черновик', async () => {
    process.env.AGENT_MODE = 'pi'
    process.env.AGENT_KEY = 'isolated-test-key'
    process.env.PI_MODEL = 'gpt-6-luna'
    process.env.PI_THINKING = 'medium'

    let unblock!: () => void
    let received!: () => void
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve
    })
    const arrived = new Promise<void>((resolve) => {
      received = resolve
    })
    const calls: {
      clinic: string
      messages: { role: string; text: string }[]
    }[] = []
    const server = createServer(async (req, res) => {
      if (req.url === '/navigation' && req.method === 'GET') {
        res.setHeader('content-type','application/json')
        res.end('[]')
        return
      }
      if (req.url !== '/chat' || req.headers['x-agent-key'] !== 'isolated-test-key') {
        res.writeHead(401).end()
        return
      }
      const parts: Buffer[] = []
      for await (const chunk of req) parts.push(Buffer.from(chunk))
      calls.push(JSON.parse(Buffer.concat(parts).toString('utf8')))
      const attempt = calls.length
      if (attempt === 2) {
        res.writeHead(503).end()
        return
      }
      if (attempt === 3) {
        received()
        await blocked
      }
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          reply: 'Проверьте текст.', title:'Монитор регистратора',
          draft: 'Редакция ' + attempt, templateId:null,missingFields:[],proposal:null,
          provider: 'openai-codex',
          model: 'gpt-6-luna',
          thinking: 'medium',
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    process.env.AGENT_URL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port

    process.env.KNOWLEDGE_URL = process.env.AGENT_URL
    try {
      const me = 'admin_mhc'
      const { id } = newChat(me)
      const first = await say(me, id, 'Не работает монитор регистратора', 'first')
      expect(first.draft).toBe('Редакция 1')
      expect(first.messages.at(-1)).toMatchObject({
        source: 'agent',
        model: 'Pi · gpt-6-luna · medium',
      })

      const second = 'Уточняю, это кабинет 7'
      const failed = await say(me, id, second, 'second')
      expect(failed.pending).toMatchObject({
        messageId: 'second',
        text: second,
        busy: false,
      })
      expect(failed.pending?.error).toBeTruthy()
      expect(failed.draft).toBeNull()
      expect(() => confirmChat(me, id, first.draftVersion!)).toThrow()
      await expect(say(me, id, 'Другая реплика', 'third')).rejects.toThrow()
      await expect(say(me, id, 'Коллизия ключа', 'second')).rejects.toThrow()

      const late = say(me, id, second, 'second')
      await arrived
      expect(getDb().isTransaction).toBe(false)
      expect(getChat(me, id).pending?.busy).toBe(true)
      await say(me, id, second, 'second')
      expect(calls).toHaveLength(3)
      // Моделируем потерю процесса после отправки запроса. Следующий владелец
      // аренды успевает получить ответ раньше первой попытки.
      getDb().prepare('UPDATE chat_pending SET lease_until=0 WHERE chat_id=?').run(id)
      const current = await say(me, id, second, 'second')
      unblock()
      expect((await late).draft).toBe('Редакция 4')
      expect(current.pending).toBeNull()
      expect(current.messages.filter((m) => m.role === 'user' && m.text === second)).toHaveLength(1)
      expect(current.messages.filter((m) => m.source === 'agent')).toHaveLength(2)
      expect(Object.keys(calls[3]).sort()).toEqual(['clinic','knowledge','messages'])
      expect(calls[3].messages.at(-1)).toEqual({ role: 'user', text: second })
      expect(() => confirmChat(me, id, first.draftVersion!)).toThrow()
      const closed = confirmChat(me, id, current.draftVersion!)
      expect(ticketDetail(me, closed.ticketId!).text).toBe('Редакция 4')
    } finally {
      unblock()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
