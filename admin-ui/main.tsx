import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ClipboardCopy,
  KeyRound,
  LoaderCircle,
  Plug,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import './styles.css'

const apiBase = '/openai-device/api/'
const states = {
  disconnected: {
    title: 'Не подключён',
    description:
      'Получите одноразовый код и подтвердите вход на странице OpenAI.',
  },
  pending: {
    title: 'Ожидает подтверждения',
    description:
      'Откройте страницу авторизации OpenAI (openai.com), войдите в аккаунт и введите код устройства.',
  },
  pending_elsewhere: {
    title: 'Подключение в другом браузере',
    description:
      'Код виден в браузере, в котором начато подключение. Статус обновится автоматически.',
  },
  connected: {
    title: 'Подключён',
    description:
      'Аккаунт ChatGPT подключён к Pi. Агент может выполнять запросы.',
  },
  expired: {
    title: 'Срок кода истёк',
    description: 'Получите новый код и завершите вход на странице OpenAI.',
  },
  denied: {
    title: 'Доступ отклонён',
    description: 'Чтобы снова начать подключение, запросите новый код.',
  },
  error: {
    title: 'Ошибка авторизации',
    description:
      'Авторизация не завершена. Проверьте статус или запросите новый код.',
  },
} as const
type DeviceStatus = {
  state: keyof typeof states
  userCode?: string
  verificationUrl?: string
  expiresAt?: string
}
function parseStatus(data: unknown): DeviceStatus {
  if (
    !data ||
    typeof data !== 'object' ||
    !('state' in data) ||
    typeof data.state !== 'string' ||
    !Object.hasOwn(states, data.state)
  )
    throw Error('Некорректный ответ сервиса')
  const result: DeviceStatus = { state: data.state as DeviceStatus['state'] }
  if (
    result.state === 'pending' &&
    'userCode' in data &&
    typeof data.userCode === 'string'
  )
    result.userCode = data.userCode
  if (
    result.state === 'pending' &&
    'verificationUrl' in data &&
    typeof data.verificationUrl === 'string'
  )
    result.verificationUrl = data.verificationUrl
  if ('expiresAt' in data && typeof data.expiresAt === 'string')
    result.expiresAt = data.expiresAt
  return result
}
function verificationLink(raw?: string) {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443')
    )
      return null
    if (
      !['openai.com', 'chatgpt.com'].some(
        (domain) =>
          url.hostname === domain || url.hostname.endsWith('.' + domain),
      )
    )
      return null
    return url.href
  } catch {
    return null
  }
}
function expiryText(value?: string) {
  if (!value) return null
  const expires = new Date(value)
  if (Number.isNaN(expires.getTime())) return null
  return (
    new Intl.DateTimeFormat('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(expires) + ' МСК'
  )
}
function useDeviceStatus() {
  const [status, setStatus] = useState<DeviceStatus | null>(null)
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState<'read' | 'start' | null>('read')
  const [revision, setRevision] = useState(0)
  const active = useRef<AbortController | null>(null)
  const starting = useRef(false)
  const request = useCallback(async (start = false, quiet = false) => {
    if (starting.current) return
    active.current?.abort()
    const own = new AbortController()
    active.current = own
    starting.current = start
    if (!quiet) setBusy(start ? 'start' : 'read')
    const timeout = setTimeout(() => own.abort(), 30000)
    try {
      const response = await fetch(apiBase + (start ? 'device' : 'status'), {
        method: start ? 'POST' : 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: own.signal,
        headers: start
          ? { 'Content-Type': 'application/json', Accept: 'application/json' }
          : { Accept: 'application/json' },
        ...(start ? { body: '{}' } : {}),
      })
      if (!response.ok) throw Error('HTTP ' + response.status)
      const next = parseStatus(await response.json())
      if (active.current === own) {
        setStatus(next)
        setIssue('')
      }
    } catch {
      if (active.current === own)
        setIssue(
          start
            ? 'Ответ на запрос кода не получен. Обновляем статус подключения.'
            : 'Не удалось получить статус. Проверьте соединение с сервисом подключения.',
        )
    } finally {
      clearTimeout(timeout)
      if (active.current === own) {
        starting.current = false
        active.current = null
        setBusy(null)
        setRevision((n) => n + 1)
      }
    }
  }, [])
  useEffect(() => {
    void request()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void request(false, true)
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void request(false, true)
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', onPageShow)
      const pending = active.current
      active.current = null
      starting.current = false
      pending?.abort()
    }
  }, [request])
  useEffect(() => {
    if (
      busy ||
      (!issue && !isPending(status?.state) && status?.state !== 'error')
    )
      return
    const timer = setTimeout(
      () => void request(false, true),
      issue ? 5000 : 3000,
    )
    return () => clearTimeout(timer)
  }, [status?.state, issue, busy, revision, request])
  return { status, issue, busy, request }
}
function DeviceCode({ status }: { status: DeviceStatus }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle')
  const code = status.userCode
  const link = verificationLink(status.verificationUrl)
  const expires = expiryText(status.expiresAt)
  const copyCode = async () => {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }
  return (
    <section className="pi-device">
      <div className="pi-code-heading">
        <h3>Код устройства</h3>
        {expires && <small>Действует до {expires}</small>}
      </div>
      {code ? (
        <div className="pi-code">
          <code data-device-code>{code}</code>
          <Button
            type="button"
            className="pi-secondary"
            variant="outline"
            onClick={() => void copyCode()}
            aria-label="Скопировать код"
          >
            {copy === 'copied' ? (
              <Check size={16} />
            ) : (
              <ClipboardCopy size={16} />
            )}
            <span>{copy === 'copied' ? 'Скопировано' : 'Скопировать код'}</span>
          </Button>
        </div>
      ) : (
        <p>Ожидаем код от сервиса авторизации.</p>
      )}
      {copy === 'manual' && (
        <small role="status">Выделите код и скопируйте его вручную.</small>
      )}
      {link ? (
        <div className="pi-link-panel">
          <span className="pi-url">{link}</span>
          <a
            className="pi-primary"
            href={link}
            target="_blank"
            rel="noopener noreferrer"
          >
            Открыть OpenAI <ArrowUpRight size={16} />
          </a>
        </div>
      ) : (
        status.verificationUrl && (
          <p role="alert" className="pi-warning">
            Сервис вернул неожиданный адрес подтверждения. Проверьте настройку
            подключения.
          </p>
        )
      )}
    </section>
  )
}
function isPending(state?: DeviceStatus['state']) {
  return state === 'pending' || state === 'pending_elsewhere'
}
function useDisplayedState(status: DeviceStatus | null) {
  const expiry = Date.parse(status?.expiresAt || '')
  const [expiredAt, setExpiredAt] = useState<number | null>(null)
  useEffect(() => {
    if (!isPending(status?.state) || !Number.isFinite(expiry)) return
    const delay = expiry - Date.now()
    if (delay <= 0) return
    const timer = setTimeout(() => setExpiredAt(expiry), delay)
    return () => clearTimeout(timer)
  }, [expiry, status?.state])
  return isPending(status?.state) &&
    (expiry <= Date.now() || expiredAt === expiry)
    ? 'expired'
    : status?.state
}
function App() {
  const { status, busy, issue, request } = useDeviceStatus()
  const state = useDisplayedState(status)
  const info = state ? states[state] : null
  const canStart = state && !isPending(state) && state !== 'connected'
  return (
    <div className="pi-shell">
      <header className="pi-header">
        <div className="pi-header-inner">
          <div className="pi-brand">
            <span className="pi-mark" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            <strong>XXI ВЕК</strong>
          </div>
          <div className="pi-divider" />
          <a className="pi-back-link" href="/">
            <ArrowLeft size={15} />К заявкам
          </a>
        </div>
      </header>
      <main className="pi-main">
        <div className="pi-title-icon">
          <Plug size={23} />
        </div>
        <h1>Подключение Pi</h1>
        <p className="pi-intro">Авторизация агента через аккаунт OpenAI.</p>
        <section className="pi-card" aria-label="Авторизация Pi">
          <div className="pi-card-head">
            <h2>
              <ShieldCheck size={19} />
              Авторизация
            </h2>
            {info && (
              <span
                className={'pi-state state-' + state}
                data-auth-state={state}
              >
                <i />
                {info.title}
              </span>
            )}
          </div>
          <div className="pi-card-content">
            {info && (
              <p>
                {issue
                  ? 'Последний подтверждённый статус — ' +
                    info.title.toLocaleLowerCase('ru') +
                    '.'
                  : info.description}
              </p>
            )}
            {!info && !issue && (
              <div role="status" className="pi-progress">
                <LoaderCircle size={16} className="pi-spin" />
                Получаем статус…
              </div>
            )}
            {issue && (
              <p role="alert" className="pi-warning">
                {issue}
              </p>
            )}
            {status && state === 'pending' && !issue && (
              <DeviceCode key={status.userCode} status={status} />
            )}
          </div>
          <div className="pi-actions">
            {canStart && (
              <Button
                type="button"
                className="pi-primary"
                disabled={!!busy || !!issue}
                onClick={() => void request(true)}
              >
                {busy === 'start' ? (
                  <LoaderCircle className="pi-spin" size={16} />
                ) : (
                  <KeyRound size={16} />
                )}{' '}
                {state === 'disconnected'
                  ? 'Получить код'
                  : state === 'expired'
                    ? 'Обновить код'
                    : 'Получить новый код'}
              </Button>
            )}
            <Button
              type="button"
              className="pi-secondary"
              variant="outline"
              disabled={!!busy}
              onClick={() => void request()}
            >
              <RefreshCw size={15} />
              Обновить статус
            </Button>
          </div>
        </section>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
