import { useState } from 'react'
import { Calculator, ChevronDown, Cpu, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { pricing } from '../engine/pricing'
import type { diagnostics, settings, summary } from '../engine/telemetry'
import {
  Alert,
  PanelTitle,
  Spinner,
  api,
  time,
  useOperation,
  useResource,
  type Actor,
} from './shared'
import './technical.css'

type Config = ReturnType<typeof settings>
type Totals = ReturnType<typeof summary>
type Diagnostic = ReturnType<typeof diagnostics> & {
  knowledgeActivity: { at: string; note: string }[]
  manualBaselineRub: number
  history: { at: string; status: string; note: string }[]
}
const fmt = (n: number | null | undefined, digits = 2) =>
  n == null || !Number.isFinite(n)
    ? '—'
    : n.toLocaleString('ru-RU', { maximumFractionDigits: digits })
const rub = (n: number | null | undefined) => (n == null ? '—' : fmt(n, 4) + ' ₽')
const seconds = (ms: number | null | undefined) => (ms == null ? '—' : fmt(ms / 1000, 1) + ' с')
function PriceNote() {
  return (
    <p className="tc-note">
      Оценка по стандартному API-тарифу {pricing.model} на {pricing.date}, в долларах за миллион
      токенов. Вход {fmt(pricing.input, 3)}, чтение кеша {fmt(pricing.cachedInput, 3)}, запись{' '}
      {fmt(pricing.cacheWrite, 3)}, выход {fmt(pricing.output, 3)}. Курс {fmt(pricing.usdRub, 4)}{' '}
      ₽/$. Подписка ChatGPT оплачивается отдельно.{' '}
      <a href={pricing.source} target="_blank" rel="noreferrer">
        Тариф OpenAI
      </a>{' '}
      ·{' '}
      <a href={pricing.exchangeSource} target="_blank" rel="noreferrer">
        Курс ЦБ
      </a>
    </p>
  )
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="tc-metric">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}
function Parameters({ config, refresh }: { config: Config; refresh: () => void }) {
  const [minutes, setMinutes] = useState(String(config.manualMinutes))
  const [rate, setRate] = useState(String(config.hourlyRub))
  const [saved, setSaved] = useState(false)
  const op = useOperation()
  return (
    <form
      className="tc-form"
      onSubmit={(e) => {
        e.preventDefault()
        void op.run(async () => {
          await api('technicalUpdate', { manualMinutes: Number(minutes), hourlyRub: Number(rate) })
          setSaved(true)
          refresh()
        })
      }}
    >
      <label>
        Минут сотрудника на заявку
        <Input
          required
          type="number"
          step="any"
          min="0.01"
          max="1440"
          value={minutes}
          onChange={(e) => {
            setMinutes(e.target.value)
            setSaved(false)
          }}
        />
      </label>
      <label>
        Стоимость часа сотрудника, ₽
        <Input
          required
          type="number"
          step="any"
          min="0.01"
          max="1000000"
          value={rate}
          onChange={(e) => {
            setRate(e.target.value)
            setSaved(false)
          }}
        />
      </label>
      <Button className="wb-primary" disabled={op.busy} type="submit">
        Сохранить параметры
      </Button>
      {saved && <span role="status">Сохранено</span>}
      {op.error && <Alert>{op.error}</Alert>}
    </form>
  )
}
function TimedPause({
  config,
  canEdit,
  refresh,
}: {
  config: Config
  canEdit: boolean
  refresh: () => void
}) {
  const [duration, setDuration] = useState('30')
  const [notice, setNotice] = useState('')
  const op = useOperation()
  const seconds = Number(duration)
  return (
    <div className="kx-pause">
      <strong>Временная пауза агента</strong>
      <p className="kx-hint" role="status">
        {config.agentPausedUntil
          ? 'Агент на паузе до ' +
            time(new Date(config.agentPausedUntil).toISOString()) +
            ' МСК. После этого обработка возобновится автоматически.'
          : config.agentEnabled
            ? 'Агент доступен для обработки.'
            : 'Агент отключён диспетчером. Обращения ждут включения.'}
      </p>
      {canEdit && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) return
            void op.run(async () => {
              await api('technicalUpdate', { pauseSeconds: seconds })
              setNotice('Длительность паузы сохранена.')
              refresh()
            })
          }}
        >
          <label className="wb-field">
            Длительность паузы, сек.
            <Input
              type="number"
              step={1}
              min={1}
              max={86400}
              className="wb-input"
              required
              value={duration}
              onChange={(e) => {
                setDuration(e.target.value)
                setNotice('')
              }}
            />
          </label>
          <Button
            className="wb-light"
            variant="outline"
            type="submit"
            disabled={op.busy || !Number.isInteger(seconds) || seconds < 1 || seconds > 86400}
          >
            Приостановить агента
          </Button>
          {notice && <small role="status">{notice}</small>}
        </form>
      )}
      {op.error && <Alert>{op.error}</Alert>}
    </div>
  )
}
export function Technical({ actor }: { actor: Actor }) {
  const res = useResource<Totals | null>('tech-' + actor.id, () => api('technical'), null, 3500)
  const op = useOperation()
  const t = res.data
  if (!t) return res.error ? <Alert>{res.error}</Alert> : <Spinner />
  const c = t.settings,
    canEdit = actor.role === 'dispatcher'
  const balance = t.comparison
  const switches = [
    {
      key: 'agentEnabled',
      title: 'Агент Pi',
      desc: 'При выключении новые разборы ждут в очереди. Уже начатый вызов может завершиться.',
    },
    {
      key: 'autoDispatch',
      title: 'Автоматический диспетчер',
      desc: 'Отправляет однозначные заявки в службу. Если нужна проверка, решение принимает диспетчер.',
    },
  ] as const
  return (
    <div className="tc-stack">
      <section className="wb-panel">
        <PanelTitle icon={SlidersHorizontal}>Управление обработкой</PanelTitle>
        {switches.map((s) => (
          <div className="tc-setting" key={s.key}>
            <div>
              <strong>{s.title}</strong>
              <p>{s.desc}</p>
            </div>
            <button
              role="switch"
              aria-label={s.title}
              aria-checked={c[s.key]}
              className="tc-switch"
              disabled={!canEdit || op.busy}
              onClick={() =>
                void op.run(async () => {
                  await api('technicalUpdate', { [s.key]: !c[s.key] })
                  res.refresh()
                })
              }
            >
              {c[s.key] ? 'Включён' : 'Выключен'}
            </button>
          </div>
        ))}
        <TimedPause config={c} canEdit={canEdit} refresh={res.refresh} />
        {!canEdit && (
          <p className="tc-note">
            Настройки меняет диспетчер. Показатели ниже рассчитаны по доступным вам заявкам.
          </p>
        )}
        {op.error && <Alert>{op.error}</Alert>}
      </section>
      <section className="wb-panel">
        <PanelTitle icon={Calculator}>Стоимость обработки</PanelTitle>
        {canEdit ? (
          <Parameters key={c.manualMinutes + '-' + c.hourlyRub} config={c} refresh={res.refresh} />
        ) : (
          <p className="tc-note">
            Ручная обработка одной заявки — {fmt(c.manualMinutes)} мин при ставке {rub(c.hourlyRub)}{' '}
            в час.
          </p>
        )}
        <dl className="tc-metrics">
          <Metric
            label="Время агента на заявку, среднее"
            value={seconds(
              balance.measuredTimeCases ? balance.elapsedMs / balance.measuredTimeCases : 0,
            )}
          />
          <Metric label="Ручная обработка, оценка" value={rub(balance.manualRub)} />
          <Metric label="Агент по токенам" value={rub(balance.agentRub)} />
          <Metric label="Разница в стоимости" value={rub(balance.differenceRub)} />
          <Metric label="Учтено токенов" value={fmt(balance.tokens, 0)} />
        </dl>
        <p className="tc-note">
          Обращений с вызовами Pi — {balance.cases}. Одно обращение учитывается один раз, включая
          диалог до регистрации. Ручной ориентир — {rub((c.manualMinutes * c.hourlyRub) / 60)} за
          обращение. Разница рассчитана по записанному расходу токенов. Время включает
          зарегистрированные вызовы чата и разбора.
        </p>
        {(balance.missingCostCalls > 0 || !balance.cases) && (
          <p className="tc-note">
            {balance.cases
              ? `У ${balance.missingCostCalls} вызовов неполные данные о стоимости. Фактические затраты могут быть выше.`
              : 'В этом кабинете пока нет зарегистрированных вызовов Pi.'}
          </p>
        )}
        <PriceNote />
      </section>
    </div>
  )
}
function DiagnosticsBody({ id, chatId }: { id?: string; chatId?: string }) {
  const res = useResource<Diagnostic | null>(
    'diag-' + (id || chatId),
    () => api('diagnostics', id ? { id } : { chatId }),
    null,
    4000,
  )
  const d = res.data
  if (!d) return res.error ? <Alert>{res.error}</Alert> : <Spinner />
  const balance = d.comparison
  return (
    <div className="tc-diag-body">
      <dl className="tc-metrics">
        <Metric label="Время вызовов" value={seconds(balance.elapsedMs)} />
        <Metric label="Токены" value={fmt(balance.tokens, 0)} />
        <Metric label="Стоимость агента" value={rub(balance.agentRub)} />
        <Metric label="Ручная обработка, оценка" value={rub(balance.manualRub)} />
        <Metric label="Разница" value={rub(balance.differenceRub)} />
      </dl>
      {(!balance.calls || balance.missingCostCalls > 0 || d.hasUntrackedWork) && (
        <p className="tc-note">
          {!balance.calls
            ? 'Вызовы Pi пока не записаны.'
            : 'Часть расхода могла остаться незаписанной.'}{' '}
          Разница — ручной ориентир за заявку минус стоимость известных токенов. Ошибки агента могут
          влиять на оценку.
        </p>
      )}
      {d.calls.map((call) => (
        <article key={call.id} className="tc-call">
          <header>
            <strong>
              {call.kind === 'chat' ? 'Диалог' : 'Выбор маршрута'} · {call.model}
            </strong>
            <span>
              {call.status === 'success'
                ? 'Завершён'
                : call.status === 'error'
                  ? 'Ошибка'
                  : 'Выполняется'}
            </span>
          </header>
          <p>
            {time(call.startedAt)} · {seconds(call.wallMs)} ·{' '}
            {fmt(
              call.turns.reduce((sum, t) => sum + (t.usage?.totalTokens ?? 0), 0),
              0,
            )}{' '}
            токенов
          </p>
          {call.decision && <p>{call.decision}</p>}
          {call.errorCode && <p>Причина: {call.errorCode}</p>}
          {call.turns.map((turn, i) => (
            <div className="tc-turn" key={i}>
              <strong>Вызов {i + 1}</strong> · {turn.model} · {seconds(turn.durationMs)}
              <p>
                {turn.outcome === 'accepted'
                  ? 'Ответ принят'
                  : turn.outcome === 'invalid_format'
                    ? 'Ответ не прошёл проверку формата'
                    : 'Ошибка вызова'}
                . {turn.noTools === true ? 'Инструменты модели отключены.' : ''}
              </p>
              {turn.trace ? (
                <details className="tc-prompt">
                  <summary>Промпт и ответ модели</summary>
                  {turn.trace.request ? (
                    <>
                      <p>
                        Режим рассуждения · {turn.trace.request.effort ?? turn.thinking} · Доступные
                        инструменты · {turn.trace.request.tools.join(', ') || 'нет'}
                      </p>
                      {turn.trace.request.messages.map((message, index) => (
                        <div key={index}>
                          <strong>
                            {
                              {
                                system: 'Системная инструкция',
                                developer: 'Инструкция приложения',
                                user: 'Сообщение пользователя',
                                assistant: 'Предыдущий ответ',
                              }[message.role]
                            }
                          </strong>
                          <pre>{message.text}</pre>
                        </div>
                      ))}
                    </>
                  ) : (
                    <p>Передача запроса провайдеру не зафиксирована.</p>
                  )}
                  {turn.trace.reply && (
                    <>
                      <strong>Ответ модели</strong>
                      <pre>{turn.trace.reply}</pre>
                    </>
                  )}
                  {turn.trace.http && <p>HTTP {turn.trace.http}</p>}
                </details>
              ) : (
                <p>В этом вызове текст промпта не записывался.</p>
              )}
              {turn.usage ? (
                <p>
                  Вход {fmt(turn.usage.input, 0)} · кеш чтение {fmt(turn.usage.cacheRead, 0)} · кеш
                  запись {fmt(turn.usage.cacheWrite, 0)} · выход {fmt(turn.usage.output, 0)}
                </p>
              ) : (
                <p>Провайдер не сообщил расход токенов.</p>
              )}
            </div>
          ))}
        </article>
      ))}
      {!!d.knowledgeActivity?.length && (
        <section className="tc-call">
          <strong>Действия с базой знаний</strong>
          <ol className="tc-activity">
            {d.knowledgeActivity.map((item, index) => (
              <li key={index}>
                <time>{time(item.at)}</time> · {item.note}
              </li>
            ))}
          </ol>
        </section>
      )}
      {d.history.some((h) =>
        ['route_confirmed', 'delivery_started', 'delivery_retry', 'delivered'].includes(h.status),
      ) && (
        <div className="tc-call">
          <strong>Решения и передача по HTTP</strong>
          {d.history
            .filter((h) =>
              ['route_confirmed', 'delivery_started', 'delivery_retry', 'delivered'].includes(
                h.status,
              ),
            )
            .map((h, i) => (
              <p key={i}>
                {time(h.at)} · {h.note}
              </p>
            ))}
        </div>
      )}
      <PriceNote />
    </div>
  )
}
export function TicketDiagnostics({ id, chatId }: { id?: string; chatId?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="wb-panel tc-collapse" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <Cpu size={17} />
        Техническая диагностика
        <ChevronDown size={16} />
      </summary>
      {open && <DiagnosticsBody id={id} chatId={chatId} />}
    </details>
  )
}
