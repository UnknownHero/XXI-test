// Executed inside web: read-only independent observations, no imports from the application.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'

const queries = {
  registrations: 'SELECT count(*) AS n FROM tickets',
  failed:
    "SELECT count(DISTINCT ticketId) AS n FROM ticket_history WHERE status='delivery_retry' AND note LIKE '%503%'",
  attempts: "SELECT attempts FROM tickets WHERE status='delivered'",
}
const [command, ...extra] = process.argv.slice(2)
if (extra.length) throw Error('Unexpected probe argument')
if (command === 'tasks' || ['up', 'down', 'drop_ack'].includes(command)) {
  const list = command === 'tasks',
    key = process.env.QUEUE_KEY,
    base = process.env.QUEUE_URL
  if (!key || !base) throw Error('Missing demo queue configuration')
  const r = await fetch(new URL(list ? '/tasks' : '/mode', base), {
    method: list ? 'GET' : 'POST',
    headers: { 'x-queue-key': key, 'content-type': 'application/json' },
    body: list ? undefined : JSON.stringify({ mode: command }),
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  if (!r.ok) throw Error('Receiver HTTP ' + r.status)
  console.log(JSON.stringify(await r.json()))
} else {
  const sql =
    command === 'report'
      ? readFileSync('report.sql', 'utf8')
      : Object.hasOwn(queries, command)
        ? queries[command as keyof typeof queries]
        : null
  if (!sql || !process.env.DB_PATH) throw Error('Unknown read-only probe or missing DB_PATH')
  const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true })
  try {
    console.log(JSON.stringify(db.prepare(sql).all()))
  } finally {
    db.close()
  }
}
