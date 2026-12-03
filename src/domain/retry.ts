/** Only transport failures can heal with time. A bad key or payload needs an operator. */
export function deliveryFailure(status: number): 'conflict' | 'blocked' | 'retry' {
  if (status === 409) return 'conflict'
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'retry'
  return 'blocked'
}

export function retryDelay(attempt: number, baseMs: number, ceilingMs: number): number {
  return Math.min(ceilingMs, baseMs * 2 ** Math.min(20, Math.max(0, attempt - 1)))
}
