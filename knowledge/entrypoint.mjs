import { mkdir, stat, chown } from 'node:fs/promises'

// The bind mount can be created by Compose as root on a fresh Linux server.
// Write documents as its regular owner, including after recreating the service.
const dir = process.env.KNOWLEDGE_DIR || '/data/knowledge'
await mkdir(dir, { recursive: true })
if (process.getuid?.() === 0) {
  const owner = await stat(dir)
  const uid = owner.uid || 1000
  const gid = owner.gid || 1000
  if (!owner.uid) await chown(dir, uid, gid)
  process.setgroups([])
  process.setgid(gid)
  process.setuid(uid)
}
const { createKnowledgeServer } = await import('./server.mjs')
createKnowledgeServer({ dir, key: process.env.KNOWLEDGE_KEY }).listen(
  Number(process.env.KNOWLEDGE_PORT || 4191),
  '0.0.0.0',
)
