import type { FieldTemplate } from './TypedFields'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  Inbox,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Wrench,
  Headset,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { command } from '../server/actions'
import { phaseNames } from './workflow'

export type AgentInfo = {
  mode: 'pi' | 'fixture'
  label: string
  model: string
  thinking: string
}
export function agentName(agent?: AgentInfo) {
  if (!agent) return 'Помощник'
  const name = agent.label || (agent.mode === 'pi' ? 'Pi' : 'Имитатор ИИ')
  return agent.mode === 'pi' && agent.model && !name.includes(agent.model)
    ? name + ' · ' + agent.model
    : name
}
export type Role = 'admin' | 'dispatcher' | 'service'
export type Actor = {
  id: string
  name: string
  role: Role
  clinic: string | null
  department: string | null
}
export const roles: Record<Role, { name: string; icon: LucideIcon }> = {
  admin: { name: 'Администратор', icon: ShieldCheck },
  dispatcher: { name: 'Диспетчер', icon: Headset },
  service: { name: 'Исполнитель', icon: Wrench },
}
export const routes = ['ИТ', 'Эксплуатация', 'Уточнение'] as const
export type Route = (typeof routes)[number]
export type Ticket = {
  template?: FieldTemplate | null
  number: string
  title: string
  agentPaused?: boolean
  dispatcherClaimed?: boolean
  suggestedResponder?: 'applicant' | 'dispatcher' | 'service' | null
  manual?: boolean
  duplicate?: boolean
  id: string
  eventId: string
  clinic: string
  author: string
  text: string
  status: string
  phase?: string
  nextAttemptAt?: string | null
  currentQuestion?: string | null
  suggestionSource?: string | null
  suggestion: Route | null
  route: Route | null
  reply?: string | null
  createdAt: string
  attempts?: number
  lastError?: string
}
export type InboxItem = {
  agentPaused?: boolean
  lastError?: string | null
  kind: 'ticket' | 'chat'
  id: string
  number: string
  title: string
  status: string
  phase?: string
  clinic: string
}
export type InboxPage = { items: InboxItem[]; nextCursor: string | null }
export type Detail = Ticket & {
  originalText?: string
  chatId: string | null
  chatMessages: Chat['messages']
  history: {
    at: string
    status: string
    note: string
    speaker?: 'agent' | 'dispatcher' | 'applicant' | 'service' | null
    text?: string | null
    attempt?: number | null
    nextAttemptAt?: string | null
  }[]
}
export type Chat = {
  clinic: string
  agentPaused?: boolean
  number: string
  id: string
  title: string
  closed: boolean
  ticketId: string | null
  messages: {
    role: 'user' | 'assistant'
    at?: string | null
    text: string
    source?: 'agent' | 'fixture' | 'system'
    model?: string
  }[]
  template?: FieldTemplate | null
  draftVersion: string | null
  pending: {
    messageId: string
    text: string
    busy: boolean
    attempts?: number
    nextAttemptAt?: string | null
    error: string | null
  } | null
  draft: string | null
}
export type Task = {
  number?: string | null
  ticket_id: string
  clinic: string
  text: string
  route: string
  created_at: string
}
export type QueueMode = 'up' | 'down' | 'drop_ack'
export type Queue = {
  mode: QueueMode | null
  tasks: Task[]
  pending: Ticket[]
  receiverError: string | null
}
export async function api<T>(op: string, fields: Record<string, unknown> = {}) {
  return (await command({ data: { ...fields, op } })) as T
}

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
export const eventCode = () => 'REQ-' + uid()
export function time(value?: string) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date)
}
export function message(e: unknown) {
  const result = e instanceof Error ? e.message : 'Не удалось получить ответ сервера'
  return result.includes('<!DOCTYPE') ? 'Сервис временно недоступен. Повторите попытку.' : result
}
export function Status({ value }: { value: string }) {
  return (
    <span data-phase={value} className={'wb-status state-' + value}>
      <i />
      {phaseNames[value] || value}
    </span>
  )
}
export function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="wb-alert">
      <AlertCircle size={16} />
      <span>{children}</span>
    </div>
  )
}
export function Empty({
  title,
  text,
  icon: Icon = Inbox,
}: {
  title: string
  text?: string
  icon?: LucideIcon
}) {
  return (
    <div className="wb-empty">
      <Icon size={28} />
      <strong>{title}</strong>
      {text && <p>{text}</p>}
    </div>
  )
}
export function Spinner({ label = 'Загрузка…' }: { label?: string }) {
  return (
    <div className="wb-loading" role="status">
      <LoaderCircle className="wb-spin" size={16} />
      {label}
    </div>
  )
}
export function Reload({ onClick }: { onClick: () => void }) {
  return (
    <Button className="wb-light wb-compact" variant="outline" type="button" onClick={onClick}>
      <RefreshCw size={14} />
      Обновить
    </Button>
  )
}
export function PanelTitle({
  icon: Icon,
  children,
  extra,
}: {
  icon?: LucideIcon
  children: ReactNode
  extra?: ReactNode
}) {
  return (
    <div className="wb-panel-heading">
      <h2>
        {Icon && <Icon size={18} />} {children}
      </h2>
      {extra}
    </div>
  )
}

export function useResource<T>(key: string, fetcher: () => Promise<T>, initial: T, poll = 3500) {
  const fn = useRef(fetcher)
  fn.current = fetcher
  const serial = useRef(0)
  const [stamp, setStamp] = useState(0)
  const [state, setState] = useState<{
    key: string
    value: T
    error: string
    loaded: boolean
  } | null>(null)
  const refresh = useCallback(() => {
    serial.current++
    setStamp((x) => x + 1)
  }, [])
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const load = async () => {
      const current = ++serial.current
      try {
        const value = await fn.current()
        if (active && current === serial.current) setState({ key, value, error: '', loaded: true })
      } catch (e) {
        if (active && current === serial.current)
          setState((old) => ({
            key,
            value: old?.key === key ? old.value : initial,
            error: message(e),
            loaded: true,
          }))
      } finally {
        if (active && poll > 0) timer = setTimeout(load, poll)
      }
    }
    void load()
    return () => {
      active = false
      if (timer) clearTimeout(timer)
    }
    // A changed key defines a new source. The ref supplies its latest reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, stamp, poll])
  const same = state?.key === key
  return {
    data: same ? state.value : initial,
    error: same ? state.error : '',
    loading: !same || !state.loaded,
    refresh,
  }
}
export function useOperation() {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return { busy, error, run }
}
