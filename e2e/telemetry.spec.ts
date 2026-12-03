import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { classify, composeChat } from '../src/agent-client'
import { beginCall, settings, setSettings, diagnostics, summary } from '../src/engine/telemetry'
import { getDb, remember, transaction } from '../src/engine/db'
import { createTicket } from '../src/engine/api'
import { newChat } from '../src/chat'
import { pricing, tokenCostUsd } from '../src/engine/pricing'

test('Два хода разбора и ход чата учитываются один раз; неопределённый расход и старые заявки выделяются', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clinic-usage-'))
  const prev = { ...process.env }
  process.env.DB_PATH = join(dir, 'desk.sqlite')
  process.env.AGENT_MODE = 'pi'
  process.env.PI_MODEL = 'gpt-6-luna'
  process.env.PI_THINKING = 'medium'
  process.env.AGENT_KEY = 'synthetic-key'
  const usage = { input: 11, output: 7, cacheRead: 2, cacheWrite: 1, totalTokens: 21 }
  const meta = { provider: 'openai-codex', model: 'gpt-6-luna', thinking: 'medium' }
  const turn = { ...meta, source: 'pi', usage, durationMs: 3, noTools: true, outcome: 'accepted' }
  const ticket = createTicket('admin_mhc', 'meter', 'МХЦ', 'Синтетическая заявка')
  const chat = newChat('admin_mhc')
  getDb().prepare('UPDATE chats SET ticket_id=? WHERE id=?').run(ticket.id, chat.id)
  let fail = false
  let runningWhenReceived = false
  const http = createServer((req, res) => {
    req.resume()
    runningWhenReceived =
      getDb().prepare("SELECT COUNT(*) AS n FROM agent_calls WHERE status='running'").get()?.n === 1
    res.setHeader('content-type', 'application/json')
    if (fail) {
      res.statusCode = 503
      res.end(
        JSON.stringify({
          code: 'PI_UPSTREAM',
          turns: [{ ...turn, usage: null, outcome: 'error' }],
        }),
      )
      return
    }
    const route = req.url === '/route'
    res.end(
      JSON.stringify({
        ...meta,
        reply: 'Ответ тестового сервиса',
        ...(route
          ? {
              route: 'ИТ',
              needsReview: false,
              responder: 'service',
              reason: 'Сбой принтера',
              turns: [{ ...turn, outcome: 'invalid_format' }, turn],
            }
          : { draft: 'Не работает принтер', title: 'Принтер регистратуры', turns: [turn] }),
      }),
    )
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  process.env.AGENT_URL = 'http://127.0.0.1:' + (http.address() as AddressInfo).port
  try {
    expect(settings()).toEqual({
      agentEnabled: true,
      agentPausedUntil: null,
      autoDispatch: true,
      manualMinutes: 10,
      hourlyRub: 600,
    })
    setSettings({ manualMinutes: 12, hourlyRub: 1200 })
    expect(() => setSettings({ hourlyRub: -2 })).toThrow()
    const reply = await composeChat(
      'МХЦ',
      [{ role: 'user', text: 'Исходный конфиденциальный текст' }],
      undefined,
      { chatId: chat.id },
    )
    expect(reply.title).toBe('Принтер регистратуры')
    expect((await classify('Ключевое слово для теста', { ticketId: ticket.id })).needsReview).toBe(
      false,
    )
    expect(runningWhenReceived).toBe(true)
    transaction(() => remember(ticket.id, 'recommendation_ready', 'Тестовая рекомендация принята.'))
    const card = diagnostics(ticket.id, chat.id)
    expect(card.calls.map((c) => c.kind)).toEqual(['chat', 'route'])
    expect(card.calls.flatMap((c) => c.turns.map((t) => t.outcome))).toEqual([
      'accepted',
      'invalid_format',
      'accepted',
    ])
    expect(card.calls.every((c) => c.turns.every((t) => t.noTools === true))).toBe(true)
    expect(card.tokens).toBe(63)
    expect(card.modelMs).toBe(9)
    expect(card.wallMs).toBeGreaterThanOrEqual(0)
    expect(card.costUsd).toBeCloseTo(tokenCostUsd(meta.model, usage)! * 3, 12)
    expect(card.economy?.grossRub).toBe(240)
    expect(JSON.stringify(card)).not.toContain('Исходный конфиденциальный текст')
    expect(diagnostics('', chat.id).tokens).toBe(21)
    const legacy = createTicket('admin_child', 'legacy', 'Детская', 'Без измерений')
    transaction(() => remember(legacy.id, 'recommendation_ready', 'Старые сведения.'))
    expect(diagnostics(legacy.id).costUsd).toBeNull()
    expect(summary()).toMatchObject({
      completed: 2,
      eligible: 1,
      excluded: 1,
      totalTokens: 63,
      grossRub: 240,
    })
    expect(summary({ role: 'admin', clinic: 'Детская' })).toMatchObject({
      completed: 1,
      eligible: 0,
      totalTokens: null,
    })
    expect(summary({ role: 'service', department: 'ИТ' }).completed).toBe(0)
    fail = true
    await expect(classify('Ещё одна попытка', { ticketId: ticket.id })).rejects.toThrow()
    const after = diagnostics(ticket.id)
    expect(after.calls.at(-1)).toMatchObject({
      status: 'error',
      errorCode: 'PI_UPSTREAM',
      totalTokens: null,
    })
    expect(after.costUsd).toBeNull()
    expect(after.tokens).toBeNull()
    expect(after.knownTokens).toBe(63)
    expect(after.knownCostUsd).toBeCloseTo(card.costUsd!, 12)
    expect(after.comparison.tokens).toBe(63)
    expect(after.comparison.manualRub).toBe(240)
    expect(after.comparison.agentRub).toBeCloseTo(card.costUsd! * pricing.usdRub, 10)
    expect(after.comparison.differenceRub).toBeCloseTo(240 - card.costUsd! * pricing.usdRub, 10)
    expect(summary().comparison.differenceRub).toBeCloseTo(after.comparison.differenceRub, 10)
    expect(after.missingCostCalls).toBe(1)
    expect(after.unknownUsageTurns).toBe(1)
    expect(summary()).toMatchObject({ knownTokens: 63, missingCostCalls: 1, totalTokens: null })
    expect(after.calls[0].totalTokens).toBe(21)
    setSettings({ agentEnabled: false })
    await expect(classify('Пауза', { ticketId: ticket.id })).rejects.toThrow(/выключен/)
    expect(diagnostics(ticket.id).calls.length).toBe(3)
    const draft = newChat('admin_child')
    getDb()
      .prepare(
        "INSERT INTO chat_messages(chat_id,role,text,event_key) VALUES(?,'user','Тестовый черновик','draft')",
      )
      .run(draft.id)
    const lost = beginCall('chat', { chatId: draft.id }, meta.model, meta.thinking)
    getDb()
      .prepare('UPDATE agent_calls SET startedAt=? WHERE id=?')
      .run(new Date(Date.now() - 600_000).toISOString(), lost)
    expect(diagnostics('', draft.id).calls[0]).toMatchObject({
      status: 'error',
      errorCode: 'INTERRUPTED',
      wallMs: null,
      totalTokens: null,
      costUsd: null,
    })
    expect(summary({ role: 'admin', clinic: 'Детская' })).toMatchObject({
      openDrafts: 1,
      unassessed: 2,
      eligible: 0,
    })
    expect(summary({ role: 'admin', clinic: 'МХЦ' }).openDrafts).toBe(0)
    expect(summary({ role: 'admin', clinic: 'Детская' }).comparison).toMatchObject({
      cases: 1, missingCostCalls: 1, differenceRub: 240, agentRub: 0, tokens: 0,
    })
    expect(summary().comparison.cases).toBe(2)
  } finally {
    http.closeAllConnections()
    await new Promise<void>((r) => http.close(() => r()))
    getDb().close()
    for (const k of [
      'DB_PATH',
      'AGENT_MODE',
      'AGENT_URL',
      'AGENT_KEY',
      'PI_MODEL',
      'PI_THINKING',
    ]) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
