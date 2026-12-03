import { useState } from 'react'
import {
  BarChart3,
  Building2,
  CheckCircle2,
  CircleOff,
  Inbox,
  RefreshCw,
  Server,
  ListFilter,
  ListChecks,
  Unplug,
  Wifi,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Alert,
  Empty,
  PanelTitle,
  Reload,
  Spinner,
  api,
  time,
  useOperation,
  useResource,
  type Queue,
  type QueueMode,
  Status,
} from './shared'
import { phaseOf } from './workflow'
const modes = [
  {
    id: 'up',
    label: 'Доступен',
    help: 'Принимает задачу и подтверждает доставку.',
    icon: Wifi,
  },
  {
    id: 'down',
    label: 'Недоступен',
    help: 'Отклоняет доставку до восстановления.',
    icon: CircleOff,
  },
  {
    id: 'drop_ack',
    label: 'Потеря ответа',
    help: 'Принимает задачу, но подтверждение теряется.',
    icon: Unplug,
  },
] as const
export function QueueDesk({
  changed,
  clinics,
  open,
}: {
  changed: () => void
  clinics: string[]
  open: (id: string) => void
}) {
  const [clinic, setClinic] = useState('')
  const [service, setService] = useState('')
  const res = useResource<Queue | null>('queue', () => api('queue'), null, 2500)
  const op = useOperation()
  const [note, setNote] = useState('')
  const matches = (item: { clinic: string; route: string | null }) =>
    (!clinic || item.clinic === clinic) && (!service || item.route === service)
  const pending = (res.data?.pending || []).filter(matches)
  const received = (res.data?.tasks || []).filter(matches)
  const clinicOptions = [
    ...new Set([
      ...clinics,
      ...(res.data?.pending || []).map((t) => t.clinic),
      ...(res.data?.tasks || []).map((t) => t.clinic),
    ]),
  ]
  const change = (mode: QueueMode) =>
    void op.run(async () => {
      await api('queueMode', { mode })
      setNote('Режим приёмника изменён.')
      res.refresh()
      changed()
    })
  const retry = () =>
    void op.run(async () => {
      const result = await api<unknown>('retry')
      const count =
        typeof result === 'number'
          ? result
          : typeof result === 'object' && result !== null && 'count' in result
            ? Number(result.count)
            : undefined
      setNote(
        count === undefined
          ? 'Запрошена повторная доставка.'
          : 'Назначено повторных попыток: ' + count,
      )
      res.refresh()
      changed()
    })
  return (
    <div className="wb-stack">
      <section className="wb-panel">
        <PanelTitle icon={Server} extra={<Reload onClick={res.refresh} />}>
          Режимы приёмника · симуляция доставки
        </PanelTitle>
        <div className="wb-form">
          {res.error && <Alert>{res.error}</Alert>}
          <p className="kx-hint">
            Выберите поведение тестового HTTP-приёмника для всех клиник. Фильтры списков находятся
            ниже.
          </p>
          {res.data?.receiverError && (
            <Alert>
              Связь с приёмником потеряна. Локальная очередь сохранена. {res.data.receiverError}
            </Alert>
          )}
          <div className="wb-mode-grid" role="group" aria-label="Режим симуляции приёмника">
            {modes.map((m) => {
              const Icon = m.icon
              return (
                <button
                  key={m.id}
                  disabled={op.busy}
                  type="button"
                  className={'wb-mode ' + (res.data?.mode === m.id ? 'is-active' : '')}
                  aria-pressed={res.data?.mode === m.id}
                  onClick={() => change(m.id)}
                >
                  <Icon size={20} />
                  <strong>{m.label}</strong>
                  <small>{m.help}</small>
                </button>
              )
            })}
          </div>
          <div className="wb-inline-actions">
            <Button
              type="button"
              variant="outline"
              className="wb-light"
              onClick={retry}
              disabled={op.busy}
            >
              <RefreshCw size={15} />
              Повторить доставку сейчас
            </Button>
            <span>
              Действует для всех ожидающих задач. Автоматические попытки продолжаются в фоне.
            </span>
          </div>
          {note && (
            <div role="status" className="wb-success">
              <CheckCircle2 size={16} />
              {note}
            </div>
          )}
          {op.error && <Alert>{op.error}</Alert>}
        </div>
      </section>
      <section className="wb-panel">
        <PanelTitle icon={ListFilter}>Фильтры доставки</PanelTitle>
        <div className="kx-filter">
          <label className="wb-field">
            Клиника
            <select
              className="wb-select"
              aria-label="Клиника"
              value={clinic}
              onChange={(e) => setClinic(e.target.value)}
            >
              <option value="">Все клиники</option>
              {clinicOptions.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="wb-field">
            Служба
            <select
              className="wb-select"
              aria-label="Служба"
              value={service}
              onChange={(e) => setService(e.target.value)}
            >
              <option value="">Все службы</option>
              <option>ИТ</option>
              <option>Эксплуатация</option>
            </select>
          </label>
          {(clinic || service) && (
            <Button
              variant="outline"
              className="wb-light"
              onClick={() => {
                setClinic('')
                setService('')
              }}
            >
              Сбросить фильтры
            </Button>
          )}
        </div>
      </section>
      <section className="wb-panel">
        <PanelTitle icon={ListChecks}>
          Ожидают подтверждения доставки <span className="wb-count">{pending.length}</span>
        </PanelTitle>
        <p className="kx-hint kx-explain">
          Служба уже назначена. Заявки остаются в локальной очереди, пока приёмник не подтвердит
          доставку.
        </p>
        {res.loading ? (
          <Spinner />
        ) : pending.length ? (
          <div className="wb-table-scroll">
            <table className="wb-table" aria-label="Ожидают подтверждения доставки">
              <thead>
                <tr>
                  <th>Заявка</th>
                  <th>Клиника</th>
                  <th>Служба</th>
                  <th>Состояние</th>
                </tr>
              </thead>
              <tbody>
                {pending.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <button className="wb-link" onClick={() => open(t.id)}>
                        {t.number}
                      </button>
                      <small>{t.title || t.text}</small>
                    </td>
                    <td>{t.clinic}</td>
                    <td>{t.route}</td>
                    <td>
                      <Status value={phaseOf(t)} />
                      {t.lastError && <small>{t.lastError}</small>}
                      {t.nextAttemptAt && <small>Повтор · {time(t.nextAttemptAt)} МСК</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !res.error && (
            <Empty
              title={
                clinic || service
                  ? 'По выбранным фильтрам ожидающих заявок нет'
                  : 'Заявок в очереди доставки пока нет'
              }
            />
          )
        )}
      </section>
      <section className="wb-panel">
        <PanelTitle icon={Inbox}>
          Получено в очереди{' '}
          <span className="wb-count">{res.data?.receiverError ? '—' : received.length}</span>
        </PanelTitle>
        <p className="kx-hint kx-explain">
          Приёмник сохранил эти задачи. При потере HTTP-ответа задача также видна среди ожидающих
          подтверждения.
        </p>
        {res.loading ? (
          <Spinner />
        ) : res.data?.receiverError ? (
          <Alert>Список полученных задач временно недоступен.</Alert>
        ) : received.length ? (
          <div className="wb-table-scroll">
            <table className="wb-table" aria-label="Получено в очереди">
              <thead>
                <tr>
                  <th>Заявка</th>
                  <th>Клиника</th>
                  <th>Служба</th>
                  <th>Принята</th>
                </tr>
              </thead>
              <tbody>
                {received.map((t) => (
                  <tr key={t.ticket_id}>
                    <td>
                      {t.number ? (
                        <button className="wb-link" onClick={() => open(t.ticket_id)}>
                          {t.number}
                        </button>
                      ) : (
                        <strong>Номер не присвоен</strong>
                      )}
                      <small>{t.text}</small>
                    </td>
                    <td>{t.clinic}</td>
                    <td>{t.route}</td>
                    <td>{time(t.created_at)} МСК</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !res.error && (
            <Empty
              title={
                clinic || service
                  ? 'По выбранным фильтрам полученных задач нет'
                  : 'Полученных задач пока нет'
              }
            />
          )
        )}
      </section>
    </div>
  )
}
export function Report() {
  const rep = useResource<{ clinic: string; pending: number }[]>('report', () => api('report'), [])
  const total = rep.data.reduce((s, r) => s + r.pending, 0)
  return (
    <div className="wb-stack">
      <div className="wb-summary">
        <span className="wb-guide-icon">
          <BarChart3 size={22} />
        </span>
        <div>
          <small>Всего ожидают доставки</small>
          <strong>{rep.loading || rep.error ? '—' : total}</strong>
        </div>
      </div>
      <section className="wb-panel">
        <PanelTitle icon={Building2} extra={<Reload onClick={rep.refresh} />}>
          По клиникам
        </PanelTitle>
        {rep.error && <Alert>{rep.error}</Alert>}
        {rep.loading ? (
          <Spinner />
        ) : (
          <div className="wb-table-scroll">
            <table className="wb-table">
              <thead>
                <tr>
                  <th>Клиника</th>
                  <th>Ожидают доставки</th>
                </tr>
              </thead>
              <tbody>
                {rep.data.map((row) => (
                  <tr key={row.clinic}>
                    <td>{row.clinic}</td>
                    <td>
                      <span className="wb-number">{row.pending}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="wb-report-foot">
          Учитываются зарегистрированные заявки, заявки на проверке, на уточнении и в очереди
          доставки.
        </div>
      </section>
    </div>
  )
}
