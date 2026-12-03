import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createTicket, ticketDetail } from '../src/engine/api'
import { getDb } from '../src/engine/db'
import { serviceReply } from '../src/service-reply'

test('Исполнитель пишет в ленту, подтверждает шаг формой и может безопасно повторить отправку', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinic-service-')),
    old = process.env.DB_PATH
  process.env.DB_PATH = join(dir, 'tickets.sqlite')
  try {
    const ticket = createTicket('admin_mhc', 'SVC', 'МХЦ', 'Сломался принтер')
    getDb()
      .prepare("UPDATE tickets SET route='ИТ',status='delivered',phase='service_wait' WHERE id=?")
      .run(ticket.id)
    expect(() =>
      serviceReply('facilities', ticket.id, 'm', 'delivered', 'Проверю', false),
    ).toThrow()
    expect(() => serviceReply('admin_mhc', ticket.id, 'm', 'delivered', 'Проверю', false)).toThrow()
    const reply = () => serviceReply('it', ticket.id, 'm', 'delivered', 'Проверяю принтер', false)
    expect(reply().phase).toBe('service_wait')
    expect(reply().history.filter((h) => h.status === 'service_message')).toHaveLength(1)
    expect(() =>
      serviceReply('it', ticket.id, 'm', 'delivered', 'Другое сообщение', false),
    ).toThrow()
    expect(serviceReply('it', ticket.id, 's', 'delivered', '', true).status).toBe('in_progress')
    const done = () =>
      serviceReply('it', ticket.id, 'e', 'in_progress', 'Проверочная страница напечатана.', true)
    expect(done().status).toBe('done')
    expect(done().history.filter((h) => h.status === 'service_message')).toHaveLength(2)
    expect(ticketDetail('admin_mhc', ticket.id).history.at(-2)?.text).toBe(
      'Проверочная страница напечатана.',
    )
  } finally {
    getDb().close()
    if (old === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = old
    rmSync(dir, { recursive: true, force: true })
  }
})
