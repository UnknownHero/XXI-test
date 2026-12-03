export interface Settings {
  agentEnabled: boolean
  agentPausedUntil: number | null
  autoDispatch: boolean
  manualMinutes: number
  hourlyRub: number
}
export interface Usage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}
type TraceMessage = { role: 'system' | 'developer' | 'user' | 'assistant'; text: string }
export interface TurnTrace {
  request: { messages: TraceMessage[]; tools: string[]; effort: string | null } | null
  reply: string | null
  http: number | null
}
export interface Turn {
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
export interface Call {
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
export interface Economy {
  manualMinutes: number
  agentMinutes: number
  savedMinutes: number
  grossRub: number
  costUsd: number | null
}
export type Scope = { role: string; clinic?: string | null; department?: string | null }
