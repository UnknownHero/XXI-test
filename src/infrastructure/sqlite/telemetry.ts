import type { Call, Context, Scope, Settings, Turn } from '../../domain/telemetry.ts'
import { getDb, writeConnection } from './connection.ts'

const sql = {
  settings: 'SELECT body FROM agent_settings WHERE singleton=1',
  saveSettings:
    'INSERT INTO agent_settings VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET body=excluded.body',
  analyzing: `SELECT t.id, (SELECT MAX(h.attempt) FROM ticket_history h WHERE h.ticketId=t.id AND h.status='analysis_started') AS attempt
    FROM tickets t WHERE t.status='registered' AND t.leaseToken IS NOT NULL`,
  pauseAnalysis:
    "UPDATE tickets SET leaseToken=NULL,leaseUntil=0,dueAt=?,lastError=? WHERE status='registered'",
  pauseChat:
    'UPDATE chat_pending SET token=lower(hex(randomblob(16))),lease_until=0,retry_at=?,error=?',
  resumeAnalysis: `UPDATE tickets SET dueAt=0,lastError=CASE WHEN lastError=? THEN NULL ELSE lastError END
    WHERE status='registered' AND leaseToken IS NULL`,
  resumeChat: 'UPDATE chat_pending SET retry_at=0 WHERE lease_until=0',
  start: `INSERT INTO agent_calls(id,ticketId,chatId,kind,status,source,model,thinking,startedAt)
    VALUES(?,?,?,?,'running','pi',?,?,?)`,
  model: 'SELECT model,thinking FROM agent_calls WHERE id=?',
  finish: `UPDATE agent_calls SET status=?,finishedAt=?,wallMs=?,decision=?,errorCode=?,turns=? WHERE id=? AND status='running'`,
  chatCalls: 'SELECT * FROM agent_calls WHERE chatId=? ORDER BY startedAt,rowid',
  chatTurns: "SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id=? AND role='user'",
} as const

export const agentJournal = {
  settings(): Partial<Settings> {
    const row = getDb().prepare(sql.settings).get()
    return row ? JSON.parse(String(row.body)) : {}
  },
  saveSettings(settings: Settings) {
    writeConnection().prepare(sql.saveSettings).run(JSON.stringify(settings))
  },
  activeAnalyses() {
    return getDb()
      .prepare(sql.analyzing)
      .all()
      .map((row) => ({ id: String(row.id), attempt: Number(row.attempt) || null }))
  },
  pause(due: number, reason: string) {
    const db = writeConnection()
    db.prepare(sql.pauseAnalysis).run(due, reason)
    db.prepare(sql.pauseChat).run(due, reason)
  },
  resume(reason: string) {
    const db = writeConnection()
    db.prepare(sql.resumeAnalysis).run(reason)
    db.prepare(sql.resumeChat).run()
  },
  start(id: string, kind: Call['kind'], context: Context, model: string, thinking: string) {
    getDb()
      .prepare(sql.start)
      .run(
        id,
        context.ticketId ?? null,
        context.chatId ?? null,
        kind,
        model,
        thinking,
        new Date().toISOString(),
      )
  },
  identity(id: string) {
    const row = getDb().prepare(sql.model).get(id)
    return row ? { model: String(row.model), thinking: String(row.thinking) } : null
  },
  finish(
    id: string,
    status: 'success' | 'error',
    wallMs: number,
    decision: string | null,
    errorCode: string | null,
    turns: Turn[],
  ) {
    getDb()
      .prepare(sql.finish)
      .run(
        status,
        new Date().toISOString(),
        Math.round(wallMs),
        decision,
        errorCode,
        JSON.stringify(turns),
        id,
      )
  },
  chatCalls(chatId: string) {
    return getDb().prepare(sql.chatCalls).all(chatId)
  },
  userTurns(chatId: string) {
    return Number(getDb().prepare(sql.chatTurns).get(chatId)?.n ?? 0)
  },
}

export function caseRows(scope?: Scope, ticketId?: string) {
  const db = getDb()
  const where: string[] = [],
    args: string[] = []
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
  const filter = where.length ? 'WHERE ' + where.join(' AND ') : ''
  const selections = db
    .prepare(
      `SELECT t.id,t.suggestion,
    (SELECT COUNT(*) FROM chats j JOIN chat_messages m ON m.chat_id=j.id WHERE j.ticket_id=t.id AND m.role='user') AS chatCount,
    (SELECT COUNT(*) FROM ticket_history h WHERE h.ticketId=t.id AND h.status IN ('recommendation_ready','review')) AS analysisCount
    FROM tickets t ${filter}`,
    )
    .all(...args)
  const rows = db
    .prepare(
      `SELECT c.*,t.id AS linked FROM agent_calls c
    LEFT JOIN chats j ON j.id=c.chatId JOIN tickets t ON t.id=coalesce(c.ticketId,j.ticket_id) ${filter}
    ORDER BY c.startedAt,c.rowid`,
    )
    .all(...args)
  return { selections, rows }
}
export function openDraftRows(clinic?: string) {
  const filter = clinic ? 'AND c.clinic=?' : '',
    args = clinic ? [clinic] : []
  const db = getDb()
  const count = db
    .prepare(
      `SELECT COUNT(*) AS n FROM chats c WHERE c.ticket_id IS NULL
    AND EXISTS(SELECT 1 FROM chat_messages m WHERE m.chat_id=c.id AND m.role='user') ${filter}`,
    )
    .get(...args)
  const rows = db
    .prepare(
      `SELECT a.* FROM agent_calls a JOIN chats c ON c.id=a.chatId
    WHERE c.ticket_id IS NULL AND a.ticketId IS NULL ${filter}`,
    )
    .all(...args)
  return { count: Number(count?.n), rows }
}
