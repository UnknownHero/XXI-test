import { agentInfo, agentTimeout } from '../../agent-client.ts'
function milliseconds(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] || fallback)
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback
}
export const modelDelay = milliseconds('MODEL_DELAY_MS', 450, 0, 10000)
export const httpTimeout = milliseconds('QUEUE_TIMEOUT_MS', 3000, 100, 15000)
export const fixture = agentInfo().mode === 'fixture'
export const retryBase = milliseconds('RETRY_BASE_MS', 1000, 100, 10000)
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const leaseTime = milliseconds('LEASE_MS', 10000, Math.max(modelDelay, httpTimeout) + 500, 60000)
export const leaseDuration = (analysis: boolean) =>
  analysis && !fixture ? Math.max(leaseTime, agentTimeout + 5000) : leaseTime
