import { useEffect, useState } from 'react'
import {
  Alert,
  api,
  Empty,
  Spinner,
  Status,
  useResource,
  type InboxItem,
  type InboxPage,
  type Role,
} from './shared'
import { inboxPhase, phaseNames } from './workflow'

type PickRow = (item: InboxItem) => void
type Feed = ReturnType<typeof useResource<InboxPage>>
type ListProps = { role: Role; pick: PickRow }

export function RequestRow({
  row,
  role,
  pick,
  current,
  compact,
}: ListProps & {
  row: InboxItem
  current?: boolean
  compact?: boolean
}) {
  return (
    <button
      type="button"
      className={compact ? `wb-feed-item${current ? ' is-selected' : ''}` : 'wb-request-row'}
      data-inbox-kind={row.kind}
      data-number={row.number}
      aria-current={current || undefined}
      onClick={() => pick(row)}
    >
      <span className="wb-id-tag">{row.number}</span>
      <strong>{row.title || 'Новая заявка'}</strong>
      <span className="wb-request-state">
        <Status value={inboxPhase(row)} />
        {role !== 'admin' && <small>{row.clinic}</small>}
      </span>
    </button>
  )
}

function Results({
  feed,
  role,
  pick,
  previous,
  next,
}: ListProps & {
  feed: Feed
  previous?: () => void
  next: (cursor: string) => void
}) {
  return (
    <>
      {feed.loading && <Spinner />}
      {feed.error && (
        <>
          <Alert>{feed.error}</Alert>
          <button type="button" onClick={feed.refresh}>
            Повторить загрузку
          </button>
        </>
      )}
      {!feed.loading && !feed.error && !feed.data.items.length && (
        <Empty
          title="Заявки не найдены"
          text="Здесь отображаются доступные вам заявки. Попробуйте изменить условия поиска."
        />
      )}
      <div className="wb-request-results" role="region" aria-label="Список заявок">
        {feed.data.items.map((row) => (
          <RequestRow key={row.number} row={row} role={role} pick={pick} />
        ))}
      </div>
      {(previous || feed.data.nextCursor) && (
        <nav className="wb-request-pages" aria-label="Страницы заявок">
          <button type="button" disabled={!previous} onClick={previous}>
            Предыдущая
          </button>
          <button
            type="button"
            disabled={!feed.data.nextCursor}
            onClick={() => feed.data.nextCursor && next(feed.data.nextCursor)}
          >
            Следующая
          </button>
        </nav>
      )}
    </>
  )
}

type ResultsProps = Omit<Parameters<typeof Results>[0], 'feed'>
function QueryResults({
  fields,
  ...props
}: ResultsProps & { fields: { query: string; status: string; cursor?: string } }) {
  const feed = useResource<InboxPage>(
    JSON.stringify(fields),
    () => api('inbox', fields),
    { items: [], nextCursor: null },
    5000,
  )
  return <Results {...props} feed={feed} />
}

export function AllRequests({
  active,
  role,
  pick,
  first,
}: ListProps & { active: boolean; first: Feed }) {
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [cursors, setCursors] = useState<string[]>([])
  useEffect(() => {
    if (text.trim() === query) return
    const timer = setTimeout(() => {
      setCursors([])
      setQuery(text.trim())
    }, 250)
    return () => clearTimeout(timer)
  }, [text, query])
  // Keep the employee's controls, but unmount the paged resource while away.
  if (!active) return null
  const cursor = cursors.at(-1)
  const props: ResultsProps = {
    role,
    pick,
    previous: cursor ? () => setCursors((c) => c.slice(0, -1)) : undefined,
    next: (value) => setCursors((c) => [...c, value]),
  }
  return (
    <section className="wb-panel wb-request-list" aria-label="Все заявки">
      <div className="wb-request-filters">
        <label>
          Поиск заявок
          <input
            type="search"
            value={text}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
            placeholder={role === 'admin' ? 'Номер или название' : 'Номер, название или клиника'}
          />
        </label>
        <label>
          Фильтр по статусу
          <select
            value={status}
            onChange={(e) => {
              setCursors([])
              setStatus(e.target.value)
            }}
          >
            <option value="">Все статусы</option>
            {Object.entries(phaseNames).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {query || status || cursor ? (
        <QueryResults {...props} fields={{ query, status, cursor }} />
      ) : (
        <Results {...props} feed={first} />
      )}
    </section>
  )
}
