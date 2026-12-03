import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  BookOpen,
  ArrowLeftRight,
  ArrowRight,
  ChevronRight,
  CircleCheck,
  SlidersHorizontal,
  ChevronDown,
  Plus,
  FilePlus2,
  GitPullRequest,
  Inbox,
  Layers3,
  LogOut,
  MessagesSquare,
  ShieldCheck,
  Menu,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  api,
  roles,
  Alert,
  Spinner,
  useOperation,
  useResource,
  type Actor,
  Status,
  Empty,
  type AgentInfo,
  type Chat,
  type InboxItem,
  type InboxPage,
  type Role,
} from './shared'
import { Intake } from '@/features/intake/ui/IntakeForm'
import { TicketDetail } from '@/features/tickets/ui/TicketDetail'
import { DispatcherDraft } from './DispatcherDraft'
import { Conversation } from './Chats'
import { Participants } from './Participants'
import './addressed-dialog.css'
import { Technical } from './Technical'
import { inboxPhase, phaseNames } from './workflow'
import { Knowledge } from './Knowledge'
import { QueueDesk, Report } from './Operations'

type Page = 'inbox' | 'queue' | 'report' | 'technical' | 'knowledge'
const sections: Record<
  Page,
  { label: string; title: string; icon: LucideIcon }
> = {
  knowledge: { label: 'База знаний', title: 'База знаний', icon: BookOpen },
  inbox: { label: 'Заявки', title: 'Заявки', icon: Inbox },
  technical: {
    label: 'Техническая',
    title: 'Техническая',
    icon: SlidersHorizontal,
  },
  queue: { label: 'Доставка', title: 'Очередь доставки', icon: ArrowLeftRight },
  report: { label: 'Отчёт', title: 'Отчёт по клиникам', icon: Layers3 },
}
type Selection = Pick<InboxItem, 'kind' | 'id'>
const roleKeys: Role[] = ['admin', 'dispatcher', 'service']

function Brand({ light = false }: { light?: boolean }) {
  return (
    <div className={'wb-brand ' + (light ? 'wb-brand-light' : '')}>
      <span className="wb-mark" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      <span>
        <b>XXI ВЕК</b>
        <small>Медицинская экосистема</small>
      </span>
    </div>
  )
}

function ConnectionLink({ agent }: { agent?: AgentInfo }) {
  if (agent?.mode !== 'pi') return null
  return (
    <a className="wb-pi-link" href="/openai-device">
      Подключение Pi <ChevronRight size={13} aria-hidden="true" />
    </a>
  )
}

function SignIn({
  accounts,
  agent,
  login,
  error,
  busy,
}: {
  accounts: Actor[]
  agent?: AgentInfo
  login: (id: string) => void
  error: string
  busy: boolean
}) {
  const [role, setRole] = useState<Role>('admin')
  const visible = accounts.filter((a) => a.role === role)
  return (
    <div className="wb-login">
      <aside className="wb-cover">
        <Brand light />
        <div className="wb-cover-main">
          <span className="wb-cover-icon">
            <GitPullRequest size={32} strokeWidth={1.6} />
          </span>
          <h2>
            Внутренние
            <br />
            заявки клиник
          </h2>
          <p>
            Единое рабочее место для администраторов, диспетчера и технических
            служб.
          </p>
          <ol className="wb-flow">
            <li>
              <span>
                <FilePlus2 />
              </span>
              <div>
                <strong>Регистрация</strong>
                <small>Администратор фиксирует обращение</small>
              </div>
            </li>
            <li>
              <span>
                <GitPullRequest />
              </span>
              <div>
                <strong>Распределение</strong>
                <small>Диспетчер подтверждает маршрут</small>
              </div>
            </li>
            <li>
              <span>
                <CircleCheck />
              </span>
              <div>
                <strong>Исполнение</strong>
                <small>Служба получает и закрывает задачу</small>
              </div>
            </li>
          </ol>
        </div>
        <div className="wb-cover-footer">
          <span className="wb-led" />
          Демонстрационная среда
        </div>
      </aside>
      <main className="wb-login-main">
        <div className="wb-login-content">
          <div className="wb-crumb">
            <ShieldCheck size={16} /> Доступ сотрудников
          </div>
          <h1>Вход в систему</h1>
          <p className="wb-intro">
            В демоверсии выбор сотрудника заменяет логин и пароль.
          </p>
          <div
            className="wb-login-roles"
            role="group"
            aria-label="Роль сотрудника"
          >
            {roleKeys.map((k) => (
              <button
                type="button"
                key={k}
                aria-pressed={role === k}
                onClick={() => setRole(k)}
                className={role === k ? 'is-active' : ''}
              >
                {roles[k].name}
              </button>
            ))}
          </div>
          {error && <Alert>{error}</Alert>}
          <h2 className="wb-label">Выберите сотрудника</h2>
          <div className="wb-accounts">
            {visible.map((a) => {
              const Icon = roles[a.role].icon
              return (
                <button
                  type="button"
                  disabled={busy}
                  className="wb-account"
                  key={a.id}
                  onClick={() => login(a.id)}
                >
                  <span className="wb-avatar">
                    <Icon size={19} />
                  </span>
                  <span>
                    <strong>{a.name}</strong>
                    <small>{a.clinic || a.department || 'Все клиники'}</small>
                  </span>
                  <ArrowRight size={17} />
                </button>
              )
            })}
            {!visible.length && (
              <p className="wb-muted">Сотрудники этой роли пока недоступны.</p>
            )}
          </div>
          <ConnectionLink agent={agent} />
        </div>
      </main>
    </div>
  )
}
function LoggedIn({
  actor,
  accounts,
  agent,
  onLogout,
}: {
  actor: Actor
  accounts: Actor[]
  agent?: AgentInfo
  onLogout: () => Promise<void>
}) {
  const [page, setPage] = useState<Page>('inbox')
  const [selected, setSelected] = useState<Selection | null>(null)
  const [expanded, setExpanded] = useState(true)
  const [mobile, setMobile] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [more, setMore] = useState(false)
  const requestedPages = useRef(1)
  const paging = useRef(false)
  const firstVisit = useRef(true)
  const logout = useOperation()
  const chatCreation = useOperation()
  const feed = useResource<InboxPage>(
    actor.id,
    async () => {
      // Refresh through the same keyset boundary so concurrent inserts, or a chat
      // becoming a ticket, do not split the loaded list or duplicate its entries.
      const all = new Map<string, InboxItem>()
      const count = requestedPages.current
      let cursor: string | null = null
      try {
        for (let i = 0; i < count; i++) {
          const result: InboxPage = await api('inbox', cursor ? { cursor } : {})
          for (const row of result.items) all.set(row.number, row)
          cursor = result.nextCursor
          if (!cursor) break
        }
        return { items: [...all.values()], nextCursor: cursor }
      } finally {
        paging.current = false
        setMore(false)
      }
    },
    { items: [], nextCursor: null },
    5000,
  )
  useEffect(() => {
    if (!firstVisit.current || feed.loading || feed.error) return
    firstVisit.current = false
    if (actor.role !== 'admin' && feed.data.items[0])
      setSelected(feed.data.items[0])
  }, [feed.loading, feed.error, feed.data.items, actor.role])
  const loadMore = () => {
    if (!feed.data.nextCursor || paging.current || feed.loading) return
    paging.current = true
    setMore(true)
    requestedPages.current++
    feed.refresh()
  }
  const go = (next: Page) => {
    setPage(next)
    setMobile(false)
  }
  const pick = (selection: Selection | null) => {
    setSelected(selection)
    go('inbox')
  }
  const goDetail = (id: string) => pick({ kind: 'ticket', id })
  const changed = feed.refresh
  const newChat = () =>
    void chatCreation.run(async () => {
      const chat = await api('newChat')
      setQuery('')
      setFilter('')
      setExpanded(true)
      pick({ kind: 'chat', id: chat.id })
      changed()
    })
  const scope = actor.clinic || actor.department || 'Все клиники'
  const Icon = roles[actor.role].icon
  const profilePages: Page[] =
    actor.role === 'dispatcher'
      ? ['knowledge', 'technical', 'queue', 'report']
      : ['technical']
  const rows = feed.data.items
  const term = query.trim().toLocaleLowerCase('ru')
  const matching = rows.filter(
    (row) =>
      (!filter || filter === inboxPhase(row)) &&
      (!term ||
        [row.title, row.number, row.clinic].some((s) =>
          s.toLocaleLowerCase('ru').includes(term),
        )),
  )
  let title = sections[page].title
  let view: ReactNode
  if (page === 'technical') view = <Technical actor={actor} />
  else if (page === 'knowledge' && actor.role === 'dispatcher') view = <Knowledge />
  else if (page === 'queue') view = <QueueDesk changed={changed} open={goDetail} clinics={accounts.flatMap(a => a.clinic ? [a.clinic] : [])} />
  else if (page === 'report') view = <Report />
  else if (selected?.kind === 'ticket') {
    title = 'Карточка заявки'
    view = (
      <TicketDetail
        key={selected.id}
        actor={actor}
        agent={agent}
        id={selected.id}
        back={() => {
          pick(null)
          setExpanded(true)
          if (window.innerWidth <= 680) setMobile(true)
        }}
        changed={changed}
      />
    )
  } else if (selected?.kind === 'chat') {
    title = 'Диалог по заявке'
    view = actor.role === 'dispatcher' ? <DispatcherDraft key={selected.id} id={selected.id} open={goDetail} changed={changed} /> : (
      <Conversation
        key={selected.id}
        actor={actor}
        id={selected.id}
        agent={agent}
        open={goDetail}
        changed={changed}
      />
    )
  } else if (actor.role === 'admin') {
    title = 'Новая заявка'
    view = (
      <div className="wb-stack">
        <div className="wb-intake-method">
          <p>Заполните форму или опишите проблему в диалоге с помощником.</p>
          <Button
            type="button"
            className="wb-light"
            variant="outline"
            disabled={chatCreation.busy}
            onClick={newChat}
          >
            <MessagesSquare size={16} />
            Начать диалог
          </Button>
        </div>
        {chatCreation.error && <Alert>{chatCreation.error}</Alert>}
        <Intake key={actor.id} actor={actor} open={goDetail} changed={changed} />
      </div>
    )
  } else
    view = (
      <section className="wb-panel wb-inbox-landing">
        <Empty
          title={rows.length ? 'Выберите заявку в меню' : 'Заявок пока нет'}
          text={
            rows.length
              ? 'Карточка покажет историю и следующий шаг.'
              : 'Доступные обращения появятся в разделе «Заявки».'
          }
        />
        {rows.length > 0 && (
          <button
            type="button"
            className="wb-mobile-only wb-link"
            onClick={() => {
              setExpanded(true)
              setMobile(true)
            }}
          >
            Выбрать заявку
          </button>
        )}
      </section>
    )
  return (
    <div className="wb-shell">
      {mobile && (
        <button
          className="wb-scrim"
          onClick={() => setMobile(false)}
          aria-label="Закрыть меню"
        />
      )}
      <aside className={'wb-sidebar ' + (mobile ? 'is-open' : '')}>
        <div className="wb-side-top">
          <Brand />
          <button
            className="wb-mobile-only wb-icon-btn"
            onClick={() => setMobile(false)}
            aria-label="Закрыть"
          >
            <X size={20} />
          </button>
        </div>
        <div className="wb-area">
          <div className="wb-work-icon">
            <Activity size={20} />
          </div>
          <div>
            <small>Рабочее пространство</small>
            <strong>Внутренние заявки</strong>
          </div>
        </div>
        <nav className="wb-nav wb-unified-nav" aria-label="Разделы">
          <button
            type="button"
            aria-controls="workspace-inbox"
            aria-expanded={expanded}
            className={page === 'inbox' ? 'is-active' : ''}
            onClick={() => {
              if (page !== 'inbox') {
                setPage('inbox')
                setExpanded(true)
              } else setExpanded(!expanded)
            }}
          >
            <Inbox size={18} />
            Заявки
            <ChevronDown
              size={16}
              className={'wb-nav-end wb-chevron ' + (expanded ? 'is-open' : '')}
            />
          </button>
          {expanded && (
            <div id="workspace-inbox" className="wb-inbox">
              {actor.role === 'admin' && (
                <button
                  type="button"
                  className="wb-inbox-create"
                  onClick={() => {
                    pick(null)
                    setQuery('')
                    setFilter('')
                  }}
                >
                  <Plus size={15} />
                  Новая заявка
                </button>
              )}
              <details className="wb-feed-filter">
                <summary>Поиск и фильтр</summary>
                <input
                  aria-label="Поиск заявок"
                  placeholder="Номер, клиника, название"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <select
                  aria-label="Фильтр по статусу"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="">Все статусы</option>
                  {[
                    ...new Set([
                      ...rows.map((r) => inboxPhase(r)),
                      ...(filter ? [filter] : []),
                    ]),
                  ].map((state) => (
                    <option key={state} value={state}>
                      {phaseNames[state] || state}
                    </option>
                  ))}
                </select>
                <small>Среди загруженных заявок</small>
              </details>
              <div
                className="wb-feed-scroll"
                aria-label="Список заявок"
                role="region"
                tabIndex={0}
                onScroll={(e) => {
                  const box = e.currentTarget
                  if (
                    box.scrollTop > 0 &&
                    box.scrollHeight - box.scrollTop - box.clientHeight < 24
                  )
                    loadMore()
                }}
              >
                {matching.map((row) => (
                  <button
                    type="button"
                    className={
                      'wb-feed-item ' +
                      (page === 'inbox' && selected?.id === row.id
                        ? 'is-selected'
                        : '')
                    }
                    key={row.number}
                    data-inbox-kind={row.kind}
                    data-number={row.number}
                    aria-current={
                      page === 'inbox' && selected?.id === row.id
                        ? 'true'
                        : undefined
                    }
                    onClick={() => pick(row)}
                  >
                    <span className="wb-feed-meta">
                      <b>{row.number}</b>
                      <small>{row.clinic}</small>
                    </span>
                    <strong>{row.title || 'Новая заявка'}</strong>
                    <Status value={inboxPhase(row)} />
                  </button>
                ))}
                {feed.loading && <Spinner />}
                {!feed.loading && !feed.error && !matching.length && (
                  <p className="wb-feed-empty">
                    {rows.length ? 'Совпадений нет' : 'Заявок пока нет'}
                  </p>
                )}
                {feed.data.nextCursor && (
                  <button
                    type="button"
                    className="wb-more"
                    disabled={more}
                    onClick={loadMore}
                  >
                    {more ? 'Загрузка…' : 'Загрузить ещё'}
                  </button>
                )}
              </div>
              {feed.error && (
                <>
                  <Alert>{feed.error}</Alert>
                  <button type="button" className="wb-more" onClick={changed}>
                    Повторить загрузку
                  </button>
                </>
              )}
            </div>
          )}
          {profilePages.map((p) => {
            const ItemIcon = sections[p].icon
            return (
              <button
                key={p}
                type="button"
                aria-current={page === p ? 'page' : undefined}
                className={page === p ? 'is-active' : ''}
                onClick={() => go(p)}
              >
                <ItemIcon size={18} />
                {sections[p].label}
              </button>
            )
          })}
        </nav>
        <div className="wb-side-footer">
          <ConnectionLink agent={agent} />
          <div className="wb-user">
            <span className="wb-avatar">
              <Icon size={18} />
            </span>
            <div>
              <strong>{actor.name}</strong>
              <small>{roles[actor.role].name}</small>
            </div>
          </div>
          <button
            type="button"
            disabled={logout.busy}
            className="wb-exit"
            onClick={() => void logout.run(onLogout)}
          >
            <LogOut size={15} />
            Сменить сотрудника
          </button>
          {logout.error && <Alert>{logout.error}</Alert>}
        </div>
      </aside>
      <div className="wb-frame">
        <header className="wb-topbar">
          <button
            type="button"
            className="wb-mobile-only wb-icon-btn"
            onClick={() => setMobile(true)}
            aria-label="Открыть меню"
          >
            <Menu size={20} />
          </button>
          <span>Рабочее пространство</span>
          <ChevronRight size={13} />
          <b>{sections[page].label}</b>
          <div className="wb-scope">
            <span className="wb-led" />
            {scope}
          </div>
        </header>
        <main className="wb-content">
          <div className="wb-page-heading">
            <div className="wb-context">
              <span className="wb-context-line" />
              {roles[actor.role].name}
            </div>
            <h1>{title}</h1>
          </div>
          {view}
        </main>
      </div>
    </div>
  )
}
export default function Workspace() {
  const boot = useResource<{
    accounts: Actor[]
    actor: Actor | null
    agent?: AgentInfo
  } | null>('boot', () => api('boot'), null, 0)
  const [actor, setActor] = useState<Actor | null>(null)
  const [ready, setReady] = useState(false)
  const action = useOperation()
  useEffect(() => {
    if (boot.data) {
      setActor(boot.data.actor)
      setReady(true)
    }
  }, [boot.data])
  if (!ready)
    return (
      <div className="wb-start">
        <Brand />
        {boot.error ? (
          <>
            <Alert>{boot.error}</Alert>
            <Button onClick={boot.refresh} className="wb-primary">
              Повторить
            </Button>
          </>
        ) : (
          <Spinner label="Подключаем рабочее пространство…" />
        )}
      </div>
    )
  if (!actor)
    return (
      <SignIn
        accounts={boot.data?.accounts || []}
        agent={boot.data?.agent}
        error={action.error}
        busy={action.busy}
        login={(id) =>
          void action.run(async () =>
            setActor(await api('login', { accountId: id })),
          )
        }
      />
    )
  return (
    <Participants.Provider value={boot.data?.accounts ?? []}>
      <LoggedIn
        key={actor.id}
        actor={actor}
        accounts={boot.data?.accounts || []}
        agent={boot.data?.agent}
        onLogout={async () => {
          await api('logout')
          setActor(null)
        }}
      />
    </Participants.Provider>
  )
}
