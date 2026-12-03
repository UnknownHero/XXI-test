import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { requireActor } from '../../features/access/accounts.ts'
import { getDb } from './connection.ts'

const keyFormat = /^xxi_[A-Za-z0-9_-]{43}$/

function digest(apiKey: string) {
  return createHash('sha256').update(apiKey).digest('hex')
}

// Issuance and revocation run only from the operator CLI.
export function issueKey(actorId: string) {
  const actor = requireActor(actorId)
  const id = randomUUID()
  const apiKey = 'xxi_' + randomBytes(32).toString('base64url')
  getDb()
    .prepare(
      'INSERT INTO integration_api_keys (id, actor_id, secret_hash, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(id, actor.id, digest(apiKey), new Date().toISOString())
  return { id, actorId: actor.id, apiKey }
}

export function revokeKey(id: string) {
  const updated = getDb()
    .prepare('UPDATE integration_api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .run(new Date().toISOString(), id)
  return updated.changes === 1
}

export function authenticateKey(apiKey: string | null) {
  if (!apiKey || !keyFormat.test(apiKey)) return null
  const record = getDb()
    .prepare(
      'SELECT actor_id FROM integration_api_keys WHERE secret_hash = ? AND revoked_at IS NULL',
    )
    .get(digest(apiKey))
  return record ? requireActor(String(record.actor_id)) : null
}
