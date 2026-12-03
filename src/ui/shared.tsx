import type { Account as Actor, Role } from '../domain/access'
import type { Route } from '../domain/ticket'
export type { Actor, Role, Route }
export { routes } from '../domain/ticket'
import type { Ticket as TicketModel } from '../domain/ticket-card'
import type { ticketDetail } from '../infrastructure/sqlite/tickets'
import type { CommandResult } from '../server/actions'
import type { agentInfo } from '../agent-client'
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
export { api } from '../server/actions'
import { phaseNames } from './workflow'

export type AgentInfo = ReturnType<typeof agentInfo>
export function agentName(agent?: AgentInfo) {
  if (!agent) return 'Помощник'
  const name = agent.label || (agent.mode === 'pi' ? 'Pi' : 'Имитатор ИИ')
  return agent.mode === 'pi' && agent.model && !name.includes(agent.model)
    ? name + ' · ' + agent.model
    : name
}
export const roles: Record<Role, { name: string; icon: LucideIcon }> = {
  admin: { name: 'Администратор', icon: ShieldCheck },
  dispatcher: { name: 'Диспетчер', icon: Headset },
  service: { name: 'Исполнитель', icon: Wrench },
}
export type Ticket = TicketModel & { duplicate?: boolean }
export type InboxPage = CommandResult<'inbox'>
export type InboxItem = InboxPage['items'][number]
export type Detail = ReturnType<typeof ticketDetail>
export type Chat = CommandResult<'chat'>
export type Queue = CommandResult<'queue'>
export type QueueMode = NonNullable<Queue['mode']>
export type Task = Queue['tasks'][number]

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
// Separate idempotency key for a message/action inside an existing ticket.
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
