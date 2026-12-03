// The health endpoint belongs to the local Pi container. Reading it does not
// start a model call or require the employee to test a message first.
let cache: { url: string; expires: number; ready: Promise<boolean> } | undefined
export function piReady(): Promise<boolean> {
  if (process.env.AGENT_MODE === 'fixture') return Promise.resolve(true)
  const url = new URL('/health', process.env.AGENT_URL || 'http://127.0.0.1:8787').href
  const now = Date.now()
  if (cache?.url === url && cache.expires > now) return cache.ready
  const ready = fetch(url, { signal: AbortSignal.timeout(1000), redirect: 'error' })
    .then(async (r) => r.ok && (await r.json()).ready === true)
    .catch(() => false)
  cache = { url, expires: now + 2500, ready }
  return ready
}

export async function visibleAvailability<T extends { agentPaused?: boolean }>(
  record: T,
): Promise<T> {
  if (record.agentPaused || (await piReady())) return record
  return { ...record, agentPaused: true }
}
