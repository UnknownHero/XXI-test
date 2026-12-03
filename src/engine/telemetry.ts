import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { getDb, remember, transaction } from './db'
import { pricing, tokenCostUsd } from './pricing'

export const pausedMessage = 'Агент выключен. Обработка продолжится автоматически после включения.'

export type Settings = {
  agentEnabled: boolean
  agentPausedUntil: number | null
  autoDispatch: boolean
  manualMinutes: number
  hourlyRub: number
}
export type Usage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}
type TraceMessage = { role: 'system' | 'developer' | 'user' | 'assistant'; text: string }
type TurnTrace = {
  request: { messages: TraceMessage[]; tools: string[]; effort: string | null } | null
  reply: string | null
  http: number | null
}
export type Turn = {
  trace?: TurnTrace | null
  number: number
  model: string
  thinking: string
  durationMs: number | null
  usage: Usage | null
  noTools: boolean | null
  outcome: 'accepted' | 'invalid_format' | 'error'
  receipt: string | null
}
export type Context = { ticketId?: string; chatId?: string }
export type Call = {
  id: string
  ticketId: string | null
  chatId: string | null
  kind: 'chat' | 'route'
  status: 'running' | 'success' | 'error'
  source: string
  startedAt: string
  finishedAt: string | null
  model: string
  thinking: string
  wallMs: number | null
  modelMs: number | null
  totalTokens: number | null
  costUsd: number | null
  decision: string | null
  errorCode: string | null
  turns: Turn[]
}
export type Economy = {
  manualMinutes: number
  agentMinutes: number
  savedMinutes: number
  grossRub: number
  costUsd: number | null
}
type Scope = { role: string; clinic?: string | null; department?: string | null }
const defaults: Settings = {
  agentEnabled: true,
  agentPausedUntil: null,
  autoDispatch: true,
  manualMinutes: 10,
  hourlyRub: 600,
}
const initialized = new WeakSet<DatabaseSync>()

function store() {
  const db = getDb()
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS agent_settings (singleton INTEGER PRIMARY KEY CHECK(singleton=1), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_calls (
        id TEXT PRIMARY KEY,ticketId TEXT,chatId TEXT,kind TEXT NOT NULL,status TEXT NOT NULL,
        source TEXT NOT NULL,model TEXT NOT NULL,thinking TEXT NOT NULL,startedAt TEXT NOT NULL,finishedAt TEXT,wallMs INTEGER,
        decision TEXT,errorCode TEXT,turns TEXT NOT NULL DEFAULT '[]');
      CREATE INDEX IF NOT EXISTS calls_by_ticket ON agent_calls(ticketId);
      CREATE INDEX IF NOT EXISTS calls_by_chat ON agent_calls(chatId);`)
    if (!db.isTransaction) initialized.add(db)
  }
  return db
}
export function settings(): Settings {
  const row = store().prepare('SELECT body FROM agent_settings WHERE singleton=1').get()
  const current: Settings = row ? { ...defaults, ...JSON.parse(String(row.body)) } : { ...defaults }
  if (current.agentPausedUntil !== null && current.agentPausedUntil <= Date.now()) {
    return { ...current, agentEnabled: true, agentPausedUntil: null }
  }
  return current
}
export function setSettings(update: Partial<Settings>): Settings {
  if (
    !update ||
    typeof update !== 'object' ||
    Array.isArray(update) ||
    Object.keys(update).some((key) => !Object.hasOwn(defaults, key))
  )
    throw Error('Неизвестный параметр.')
  const db = store()
  return transaction(() => {
    const next = { ...settings(), ...update }
    if ('agentEnabled' in update && !('agentPausedUntil' in update)) next.agentPausedUntil = null
    if (
      typeof next.agentEnabled !== 'boolean' ||
      (next.agentPausedUntil !== null &&
        (next.agentEnabled || !Number.isSafeInteger(next.agentPausedUntil) || next.agentPausedUntil < 0)) ||
      typeof next.autoDispatch !== 'boolean' ||
      !Number.isFinite(next.manualMinutes) ||
      next.manualMinutes < 0 ||
      next.manualMinutes > 14400 ||
      !Number.isFinite(next.hourlyRub) ||
      next.hourlyRub < 0 ||
      next.hourlyRub > 10000000
    )
      throw Error('Проверьте параметры расчёта.')
    db.prepare(
      `INSERT INTO agent_settings VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET body=excluded.body`,
    ).run(JSON.stringify(next))
    if ('agentEnabled' in update) {
      // Changing the token fences late model results even when a worker lives in another process.
      if (!next.agentEnabled) {
        const deadline = next.agentPausedUntil
        const at = deadline === null ? null : new Date(deadline).toISOString()
        const active = db.prepare(`SELECT t.id, (
          SELECT MAX(h.attempt) FROM ticket_history h WHERE h.ticketId=t.id AND h.status='analysis_started'
        ) AS attempt FROM tickets t WHERE t.status='registered' AND t.leaseToken IS NOT NULL`).all()
        for (const row of active) {
          remember(String(row.id), 'analysis_retry', pausedMessage, Number(row.attempt) || null, at)
        }
        db.prepare("UPDATE tickets SET leaseToken=NULL,leaseUntil=0,dueAt=?,lastError=? WHERE status='registered'")
          .run(deadline ?? 0, pausedMessage)
        db.prepare("UPDATE chat_pending SET token=lower(hex(randomblob(16))),lease_until=0,retry_at=?,error=?")
          .run(deadline ?? 0, pausedMessage)
      } else {
        db.prepare(`UPDATE tickets SET dueAt=0,lastError=CASE WHEN lastError=? THEN NULL ELSE lastError END
          WHERE status='registered' AND leaseToken IS NULL`).run(pausedMessage)
        db.prepare('UPDATE chat_pending SET retry_at=0 WHERE lease_until=0').run()
      }
    }
    return next
  })
}
export function beginCall(
  kind: Call['kind'],
  context: Context,
  model: string,
  thinking: string,
): string {
  const id = randomUUID()
  store()
    .prepare(
      `INSERT INTO agent_calls(id,ticketId,chatId,kind,status,source,model,thinking,startedAt)
    VALUES(?,?,?,?,'running','pi',?,?,?)`,
    )
    .run(
      id,
      context.ticketId ?? null,
      context.chatId ?? null,
      kind,
      model,
      thinking,
      new Date().toISOString(),
    )
  return id
}
function visibleTrace(value: unknown): TurnTrace | null {
  if (!value || typeof value !== 'object') return null
  const {request, reply, http} = value as Partial<TurnTrace>
  return {
    request: request && Array.isArray(request.messages) ? {
      messages: request.messages.filter(m => m && ['system','developer','user','assistant'].includes(m.role) && typeof m.text === 'string')
        .slice(0, 60).map(m => ({role: m.role, text: m.text.length > 200000 ? m.text.slice(0, 200000) + ' … [сокращено]' : m.text})),
      tools: Array.isArray(request.tools) ? request.tools.filter(t => typeof t === 'string' && t.length <= 120).slice(0,40) : [],
      effort: typeof request.effort === 'string' && request.effort.length < 20 ? request.effort : null,
    } : null,
    reply: typeof reply === 'string' ? reply.slice(0, 24000) : null,
    http: typeof http === 'number' && Number.isInteger(http) && http >= 100 && http <= 599 ? http : null,
  }
}
// Copy only case-visible fields from the authenticated agent response.
function cleanTurns(raw: unknown, model: string, thinking: string): Turn[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 2).map((value, index) => {
    const t = value && typeof value === 'object' ? value : {}
    const u = t.usage
    const usage =
      u &&
      ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'].every(
        (k) => Number.isSafeInteger(u[k]) && u[k] >= 0,
      )
        ? {
            input: u.input,
            output: u.output,
            cacheRead: u.cacheRead,
            cacheWrite: u.cacheWrite,
            totalTokens: u.totalTokens,
          }
        : null
    return {
      trace: visibleTrace(t.trace),
      number: index + 1,
      model:
        typeof t.model === 'string' && /^[a-zA-Z0-9._/-]{1,120}$/.test(t.model) ? t.model : model,
      thinking:
        typeof t.thinking === 'string' && /^[a-z]{1,12}$/.test(t.thinking) ? t.thinking : thinking,
      durationMs: Number.isSafeInteger(t.durationMs) && t.durationMs >= 0 ? t.durationMs : null,
      noTools: typeof t.noTools === 'boolean' ? t.noTools : null,
      usage,
      receipt: typeof t.receipt === 'string' && /^[a-f0-9]{20}$/.test(t.receipt) ? t.receipt : null,
      outcome: ['accepted', 'invalid_format', 'error'].includes(t.outcome) ? t.outcome : 'error',
    }
  })
}
export function finishCall(
  id: string,
  status: 'success' | 'error',
  raw: unknown,
  wallMs: number,
  decision: string | null,
  errorCode: string | null,
) {
  const db = store()
  const row = db.prepare('SELECT model,thinking FROM agent_calls WHERE id=?').get(id)
  if (!row) throw Error('Вызов модели не зарегистрирован.')
  const turns = cleanTurns(raw, String(row.model), String(row.thinking))
  db.prepare(
    `UPDATE agent_calls SET status=?,finishedAt=?,wallMs=?,decision=?,errorCode=?,turns=? WHERE id=? AND status='running'`,
  ).run(
    status,
    new Date().toISOString(),
    Math.round(wallMs),
    decision,
    errorCode,
    JSON.stringify(turns),
    id,
  )
}
function total(values: (number | null)[]): number | null {
  if (!values.length || values.some((v) => v === null)) return null
  return values.reduce<number>((sum, n) => sum + n!, 0)
}
function decode(row: Record<string, unknown>): Call {
  const turns: Turn[] = JSON.parse(String(row.turns))
  // Backend and HTTP timeouts are at most 90 seconds. A dead worker cannot
  // report a finish timestamp, model usage or duration on its next startup.
  const interrupted =
    row.status === 'running' && Date.parse(String(row.startedAt)) < Date.now() - 300_000
  return {
    ...row,
    ...(interrupted ? { status: 'error', errorCode: 'INTERRUPTED' } : {}),
    turns,
    modelMs: total(turns.map((t) => t.durationMs)),
    totalTokens: total(turns.map((t) => t.usage?.totalTokens ?? null)),
    costUsd: total(turns.map((t) => (t.usage ? tokenCostUsd(t.model, t.usage) : null))),
  } as Call
}
function hasChats(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chats'").get()
}
const analysisEvents = "h.status IN ('recommendation_ready','review')"
function queryCases(scope?: Scope, ticketId?: string) {
  const db = store()
  const hasChat = hasChats(db)
  const where: string[] = []
  const args: string[] = []
  if (ticketId !== undefined) {
    where.push('t.id=?')
    args.push(ticketId)
  }
  if (scope && scope.role !== 'dispatcher') {
    if (scope.role === 'admin' && scope.clinic) {
      where.push('t.clinic=?')
      args.push(scope.clinic)
    } else if (scope.role === 'service' && scope.department) {
      where.push("t.route=? AND t.status IN ('queued','delivered','in_progress','done')")
      args.push(scope.department)
    } else where.push('0')
  }
  const filter = where.length ? ' WHERE ' + where.join(' AND ') : ''
  const chatCount = hasChat
    ? "(SELECT COUNT(*) FROM chats j JOIN chat_messages m ON m.chat_id=j.id WHERE j.ticket_id=t.id AND m.role='user')"
    : '0'
  const selections = db
    .prepare(
      `SELECT t.id,t.suggestion,${chatCount} AS chatCount,
    (SELECT COUNT(*) FROM ticket_history h WHERE h.ticketId=t.id AND ${analysisEvents}) AS analysisCount
    FROM tickets t ${filter}`,
    )
    .all(...args)
  const linked = hasChat
    ? 'LEFT JOIN chats j ON j.id=c.chatId JOIN tickets t ON t.id=coalesce(c.ticketId,j.ticket_id)'
    : 'JOIN tickets t ON t.id=c.ticketId'
  const rows = db
    .prepare(
      `SELECT c.*,t.id AS linked FROM agent_calls c ${linked} ${filter} ORDER BY c.startedAt,c.rowid`,
    )
    .all(...args)
  const groups = new Map<string, Call[]>()
  for (const { linked, ...record } of rows) {
    const key = String(linked)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(decode(record))
  }
  return selections.map((t) => {
    const calls = groups.get(String(t.id)) ?? []
    const success = calls.filter((c) => c.status === 'success')
    const routes = success.filter((c) => c.kind === 'route')
    const complete =
      routes.length >= Number(t.analysisCount) &&
      success.filter((c) => c.kind === 'chat').length >= Number(t.chatCount)
    const analyzed = Number(t.analysisCount) > 0 || !!t.suggestion
    const eligible =
      analyzed && complete && routes.some((c) => c.turns.some((t) => t.outcome === 'accepted'))
    return { calls, analyzed, complete, eligible }
  })
}
function observed(calls: Call[]) {
  const turns = calls.flatMap((c) => c.turns)
  const prices = turns
    .map((t) => (t.usage ? tokenCostUsd(t.model, t.usage) : null))
    .filter((n) => n !== null)
  const tokens = turns.flatMap((t) => (t.usage ? [t.usage.totalTokens] : []))
  return {
    knownCostUsd: total(prices),
    knownTokens: total(tokens),
    missingCostCalls: calls.filter((c) => c.costUsd === null).length,
    unknownUsageTurns: turns.filter((t) => t.usage === null).length,
  }
}
// A failed call can have one metered turn and another with no usage report.
function measuredComparison(groups: Call[][], config: Settings, baselineCount = groups.length) {
  const calls = groups.flat()
  const data = observed(calls)
  const manualRub = baselineCount * config.manualMinutes * config.hourlyRub / 60
  const agentRub = (data.knownCostUsd ?? 0) * pricing.usdRub
  const measuredTime = groups.filter(group => group.some(c => c.wallMs !== null || c.turns.some(t => t.durationMs !== null)))
  const elapsedMs = calls.reduce((sum,c) => sum + (c.wallMs ?? c.turns.reduce((n,t) => n + (t.durationMs ?? 0), 0)), 0)
  return { cases: baselineCount, measuredTimeCases: measuredTime.length, elapsedMs, manualRub, agentRub,
    differenceRub: manualRub - agentRub, tokens: data.knownTokens ?? 0, missingCostCalls: data.missingCostCalls, calls: calls.length }
}

function stats(calls: Call[], complete = true) {
  return {
    ...observed(calls),
    hasUntrackedWork: !complete,
    calls,
    tokens: complete ? total(calls.map((c) => c.totalTokens)) : null,
    modelMs: complete ? total(calls.map((c) => c.modelMs)) : null,
    wallMs: complete ? total(calls.map((c) => c.wallMs)) : null,
    costUsd: complete ? total(calls.map((c) => c.costUsd)) : null,
  }
}
function economic(s: Settings, wallMs: number, costUsd: number | null): Economy {
  const agentMinutes = wallMs / 60000
  return {
    manualMinutes: s.manualMinutes,
    agentMinutes,
    savedMinutes: s.manualMinutes - agentMinutes,
    grossRub: (s.manualMinutes * s.hourlyRub) / 60,
    costUsd,
  }
}
export function diagnostics(ticketId: string, chatId?: string | null) {
  if (!ticketId) {
    const rows = chatId
      ? store()
          .prepare('SELECT * FROM agent_calls WHERE chatId=? ORDER BY startedAt,rowid')
          .all(chatId)
      : []
    const calls = rows.map(decode)
    const db = store()
    const userCount =
      chatId && hasChats(db)
        ? Number(
            db
              .prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id=? AND role='user'")
              .get(chatId)?.n,
          )
        : 0
    return {
      ...stats(calls, calls.filter((c) => c.status === 'success').length >= userCount),
      comparison: measuredComparison([calls], settings()),
      economy: null,
    }
  }
  const selected = queryCases(undefined, ticketId)[0]
  const result = stats(selected?.calls ?? [], selected?.complete ?? false)
  const economy =
    selected?.eligible && result.wallMs !== null
      ? economic(settings(), result.wallMs, result.costUsd)
      : null
  return { ...result, economy, comparison: measuredComparison([result.calls], settings()) }
}
export function summary(scope?: Scope) {
  const config = settings()
  const cases = queryCases(scope)
  const db = store()
  let openDrafts = 0
  const draftGroups = new Map<string, Call[]>()
  if (
    hasChats(db) &&
    (!scope || scope.role === 'dispatcher' || (scope.role === 'admin' && scope.clinic))
  ) {
    const restrictClinic = scope?.role === 'admin'
    const result = db
      .prepare(
        `SELECT COUNT(*) AS n FROM chats c WHERE c.ticket_id IS NULL
      AND EXISTS(SELECT 1 FROM chat_messages m WHERE m.chat_id=c.id AND m.role='user') ${restrictClinic ? 'AND c.clinic=?' : ''}`,
      )
      .get(...(restrictClinic ? [scope.clinic!] : []))
    openDrafts = Number(result?.n)
    const draftRows = db.prepare(
      'SELECT a.* FROM agent_calls a JOIN chats c ON c.id=a.chatId WHERE c.ticket_id IS NULL AND a.ticketId IS NULL' +
      (restrictClinic ? ' AND c.clinic=?' : '')
    ).all(...(restrictClinic ? [scope.clinic!] : []))
    for (const row of draftRows) {
      const key = String(row.chatId)
      const group = draftGroups.get(key) ?? []
      group.push(decode(row))
      draftGroups.set(key, group)
    }
  }
  const completed = cases.filter((c) => c.analyzed).length
  const eligible = cases.filter((c) => c.eligible && c.calls.every((call) => call.wallMs !== null))
  const calls = eligible.flatMap((c) => c.calls)
  const agentMinutes = calls.reduce((n, c) => n + c.wallMs!, 0) / 60000
  const manualMinutes = eligible.length * config.manualMinutes
  return {
    settings: config,
    comparison: measuredComparison([...cases.filter(c => c.calls.length > 0).map(c => c.calls), ...draftGroups.values()], config),
    ...observed(calls),
    completed,
    eligible: eligible.length,
    excluded: completed - eligible.length,
    unassessed: cases.length - eligible.length + openDrafts,
    openDrafts,
    manualMinutes,
    agentMinutes,
    savedMinutes: manualMinutes - agentMinutes,
    grossRub: (manualMinutes * config.hourlyRub) / 60,
    costUsd: total(calls.map((c) => c.costUsd)),
    measuredAttempts: calls.length,
    totalTokens: total(calls.map((c) => c.totalTokens)),
  }
}
