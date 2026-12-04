import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  BookOpen,
  ArrowLeftRight,
  ArrowRight,
  ChevronRight,
  CircleCheck,
  SlidersHorizontal,
  Plus,
  FilePlus2,
  GitPullRequest,
  Inbox,
  Layers3,
  LogOut,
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
  type AgentInfo,
  type InboxItem,
  type InboxPage,
  type Role,
} from './shared'
import { AllRequests, RequestRow } from './RequestList'
import './request-list.css'
import { TicketDetail } from '@/features/tickets/ui/TicketDetail'
import { DispatcherDraft } from './DispatcherDraft'
import { Conversation } from './Chats'
import { Participants } from './Participants'
import './addressed-dialog.css'
import { Technical } from './Technical'
import { Knowledge } from './Knowledge'
import { QueueDesk, Report } from './Operations'

type Page = 'inbox' | 'queue' | 'report' | 'technical' | 'knowledge'
const sections: Record<Page, { label: string; title: string; icon: LucideIcon }> = {
  knowledge: { label: 'База знаний', title: 'База знаний', icon: BookOpen },
  inbox: { label: 'Заявки', title: 'Все заявки', icon: Inbox },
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
          <p>Единое рабочее место для администраторов, диспетчера и технических служб.</p>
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
          <p className="wb-intro">В демоверсии выбор сотрудника заменяет логин и пароль.</p>
          <div className="wb-login-roles" role="group" aria-label="Роль сотрудника">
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
            {!visible.length && <p className="wb-muted">Сотрудники этой роли пока недоступны.</p>}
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
  const [mobile, setMobile] = useState(false)
  const menuToggle = useRef<HTMLButtonElement>(null)
  const menuClose = useRef<HTMLButtonElement>(null)
  const restoreMenuFocus = useRef(false)
  const closeMenu = () => setMobile(false)
  useLayoutEffect(() => {
    const narrow = window.matchMedia('(max-width: 680px)')
    if (!mobile) {
      if (restoreMenuFocus.current && narrow.matches) menuToggle.current?.focus()
      restoreMenuFocus.current = false
      return
    }
    restoreMenuFocus.current = true
    menuClose.current?.focus()
    const onResize = () => {
      if (!narrow.matches) closeMenu()
    }
    narrow.addEventListener('change', onResize)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      narrow.removeEventListener('change', onResize)
      window.removeEventListener('keydown', onKey)
    }
  }, [mobile])
  const logout = useOperation()
  const chatCreation = useOperation()
  const feed = useResource<InboxPage>(
    actor.id,
    () => api('inbox', {}),
    { items: [], nextCursor: null },
    5000,
  )
  const go = (next: Page) => {
    setPage(next)
    if (mobile) closeMenu()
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
      pick({ kind: 'chat', id: chat.id })
      changed()
    })
  const scope = actor.clinic || actor.department || 'Все клиники'
  const Icon = roles[actor.role].icon
  const profilePages: Page[] =
    actor.role === 'dispatcher' ? ['knowledge', 'technical', 'queue', 'report'] : ['technical']
  const rows = feed.data.items
  const conversation = page === 'inbox' && selected !== null
  let view: ReactNode = null
  if (page === 'technical') view = <Technical actor={actor} />
  else if (page === 'knowledge' && actor.role === 'dispatcher') view = <Knowledge />
  else if (page === 'queue')
    view = (
      <QueueDesk
        changed={changed}
        open={goDetail}
        clinics={accounts.flatMap((a) => (a.clinic ? [a.clinic] : []))}
      />
    )
  else if (page === 'report') view = <Report />
  else if (selected?.kind === 'ticket') {
    view = (
      <TicketDetail
        key={selected.id}
        actor={actor}
        agent={agent}
        id={selected.id}
        changed={changed}
      />
    )
  } else if (selected?.kind === 'chat') {
    view =
      actor.role === 'dispatcher' ? (
        <DispatcherDraft key={selected.id} id={selected.id} open={goDetail} changed={changed} />
      ) : (
        <Conversation
          key={selected.id}
          actor={actor}
          id={selected.id}
          open={goDetail}
          changed={changed}
        />
      )
  }
  return (
    <div className="wb-shell">
      {mobile && <div className="wb-scrim" onClick={closeMenu} aria-hidden="true" />}
      <aside id="workspace-menu" className={'wb-sidebar ' + (mobile ? 'is-open' : '')}>
        <div className="wb-side-top">
          <Brand />
          <button
            className="wb-mobile-only wb-icon-btn"
            ref={menuClose}
            onClick={closeMenu}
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
          {actor.role === 'admin' && (
            <button
              type="button"
              className="wb-new-request"
              disabled={chatCreation.busy}
              onClick={newChat}
            >
              <Plus size={18} /> Новая заявка
            </button>
          )}
          {chatCreation.error && <Alert>{chatCreation.error}</Alert>}
          <button
            type="button"
            className={page === 'inbox' && !selected ? 'is-active' : ''}
            aria-current={page === 'inbox' && !selected ? 'page' : undefined}
            onClick={() => pick(null)}
          >
            <Inbox size={18} /> Все заявки
          </button>
          <div className="wb-recent-requests" role="group" aria-label="Последние заявки">
            {rows.slice(0, 5).map((row) => (
              <RequestRow
                key={row.number}
                row={row}
                role={actor.role}
                current={page === 'inbox' && selected?.id === row.id}
                pick={pick}
                compact
              />
            ))}
            {feed.loading && <Spinner />}
            {feed.error && <Alert>{feed.error}</Alert>}
            <button
              type="button"
              className="wb-all-shortcut"
              aria-label="Показать все заявки"
              onClick={() => pick(null)}
            >
              …
            </button>
          </div>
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
      <div className="wb-frame" inert={mobile}>
        <header className="wb-topbar">
          <button
            type="button"
            className="wb-mobile-only wb-icon-btn"
            ref={menuToggle}
            aria-controls="workspace-menu"
            aria-expanded={mobile}
            onClick={() => setMobile(true)}
            aria-label="Открыть меню"
          >
            <Menu size={20} />
          </button>
          <span>Рабочее пространство</span>
          <ChevronRight size={13} />
          <b>{sections[page].label}</b>
          {!(actor.role === 'admin' && page === 'inbox') && (
            <div className="wb-scope">
              <span className="wb-led" />
              {scope}
            </div>
          )}
        </header>
        <main className="wb-content">
          {!conversation && (
            <div className="wb-page-heading">
              <h1>{sections[page].title}</h1>
            </div>
          )}
          <AllRequests
            active={page === 'inbox' && !selected}
            role={actor.role}
            first={feed}
            pick={pick}
          />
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
        login={(id) => void action.run(async () => setActor(await api('login', { accountId: id })))}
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
