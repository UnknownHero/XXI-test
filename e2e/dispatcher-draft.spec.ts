import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newChat, say, getChat } from '../src/chat'
import { getDb } from '../src/engine/db'
import { setSettings } from '../src/engine/telemetry'
import { listInbox } from '../src/engine/inbox'
import { takeOverChat, dispatcherReply } from '../src/manual'

test('Диспетчер принимает первое отправленное сообщение до регистрации и отвечает под тем же номером', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinic-draft-takeover-')),
    old = process.env.DB_PATH
  process.env.DB_PATH = join(dir, 'desk.sqlite')
  try {
    setSettings({ agentEnabled: false })
    const chat = newChat('admin_mhc')
    expect(listInbox('dispatcher').items).toHaveLength(0)
    await say('admin_mhc', chat.id, 'Нужна помощь в регистратуре', 's1')
    expect(listInbox('dispatcher').items).toMatchObject([{ id: chat.id, kind: 'chat' }])
    expect(() => takeOverChat('it', chat.id)).toThrow()
    expect(() => takeOverChat('admin_child', chat.id)).toThrow()
    const ticket = takeOverChat('dispatcher', chat.id)
    expect(ticket).toMatchObject({ number: chat.number, status: 'review', dispatcherClaimed: true })
    const text = 'Уже уточняю у ответственного, вернусь с ответом.'
    expect(dispatcherReply('dispatcher', ticket.id, text, 'once').history.at(-1)?.text).toBe(text)
    expect(getChat('admin_mhc', chat.id).ticketId).toBe(ticket.id)
    expect(listInbox('dispatcher').items).toMatchObject([{ id: ticket.id, kind: 'ticket' }])
  } finally {
    getDb().close()
    if (old === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = old
    rmSync(dir, { recursive: true, force: true })
  }
})
