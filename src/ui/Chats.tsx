import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Bot, Check, CheckCircle2, FileText, RefreshCw, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { agentUnavailable, unavailableHelp } from './workflow'
import { TicketDiagnostics } from './Technical'
import { ManualForm } from './ManualForm'
import {
  Alert,
  PanelTitle,
  Spinner,
  Status,
  agentName,
  api,
  uid,
  time,
  type Detail,
  useOperation,
  useResource,
  type AgentInfo,
  type Chat,
} from './shared'

export function speaker(m: Chat['messages'][number]) {
  if (m.role === 'user') return 'Автор'
  if (m.source === 'system') return 'Сервис заявок'
  if (m.source === 'fixture') return 'Имитатор ИИ'
  if (m.source === 'agent') return m.model || 'Pi'
  return 'Помощник'
}
export function Conversation({
  id,
  agent,
  open,
  changed,
}: {
  id: string
  agent?: AgentInfo
  open: (id: string) => void
  changed: () => void
}) {
  const res = useResource<Chat | null>(id, () => api('chat', { id }), null)
  const [chat, setChat] = useState<Chat | null>(null)
  const [text, setText] = useState('')
  const [messageId, setMessageId] = useState(uid)
  const op = useOperation()
  const manual = useOperation()
  const [formRevision, setFormRevision] = useState(0)
  const [manualFormOpen, setManualFormOpen] = useState(false)
  const [typedFields, setTypedFields] = useState<{ id: string; values: Record<string, string> }>({
    id: '',
    values: {},
  })
  const [sending, setSending] = useState(false)
  const submitted = useRef<{
    key: string
    text: string
    offset: number
    form: boolean
  } | null>(null)
  const sentForm = useRef<{ id: string; body: string; offset: number } | null>(null)
  const thread = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const current = res.data
    if (!current) return
    setChat(current)
    const attempt = submitted.current
    if (
      attempt &&
      (current.pending?.messageId === attempt.key ||
        current.messages
          .slice(attempt.offset)
          .some((m) => m.role === 'user' && m.text === attempt.text))
    ) {
      if (attempt.form) setFormRevision((old) => old + 1)
      setText('')
      setMessageId(uid())
      submitted.current = null
    }
  }, [res.data])
  useEffect(() => {
    const sent = sentForm.current
    if (
      !sent ||
      !chat ||
      chat.pending ||
      !chat.messages.slice(sent.offset).some((m) => m.role === 'user' && m.text === sent.body)
    )
      return
    if (chat.template?.answers) {
      setTypedFields((old) => (old.id === sent.id ? { id: '', values: {} } : old))
      sentForm.current = null
    }
  }, [chat])
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }, [chat?.messages.length])
  const say = (body: string, key: string) => {
    void op.run(async () => {
      setSending(true)
      try {
        const next = await api('say', { id, text: body, messageId: key })
        setChat(next)
        if (submitted.current?.form) setFormRevision((old) => old + 1)
        if (submitted.current) setText('')
        setMessageId(uid())
        submitted.current = null
      } finally {
        setSending(false)
        res.refresh()
        changed()
      }
    })
  }
  const sendText = (body: string, form: boolean) => {
    if (!body || chat?.pending || op.busy || manual.busy) return
    if (form && chat?.template)
      sentForm.current = { id: chat.template.id, body, offset: chat.messages.length }
    submitted.current = { key: messageId, text: body, offset: chat?.messages.length ?? 0, form }
    say(body, messageId)
  }
  const send = (ev: FormEvent) => {
    ev.preventDefault()
    sendText(text.trim(), false)
  }
  const unavailable =
    !!chat && !chat.closed && agentUnavailable(chat.agentPaused, chat.pending?.error)
  const formAvailable = !!chat && !chat.closed && !chat.draft && !sending && (!chat.pending || unavailable)
  const handOver = () =>
    void manual.run(async () => {
      const ticket = await api('manual', { chatId: id })
      changed()
      open(ticket.id)
    })
  const confirm = () =>
    void op.run(async () => {
      try {
        if (!chat?.draftVersion) return
        const result = await api('confirmChat', {
          id,
          draftVersion: chat.draftVersion,
        })
        setChat(result)
        if (result.ticketId) open(result.ticketId)
      } finally {
        res.refresh()
        changed()
      }
    })
  return (
    <div className="wb-stack">
      <section className="wb-panel wb-thread">
        <PanelTitle
          icon={Bot}
          extra={
            chat?.closed ? (
              <span className="wb-status state-done">
                <i />
                Закрыта
              </span>
            ) : unavailable ? (
              <Status value="agent_unavailable" />
            ) : undefined
          }
        >
          {chat && <span className="wb-id-tag">{chat.number}</span>}
          {chat?.title || 'Помощник по заявке'}
        </PanelTitle>
        {res.error && <Alert>{res.error}</Alert>}
        {res.loading && !chat ? (
          <Spinner />
        ) : (
          chat && (
            <>
              {unavailable && (
                <div className="wb-turn-state" role="status">
                  <p>
                    {chat.messages.some((m) => m.role === 'user')
                      ? unavailableHelp
                      : 'Заполните ручную форму и передайте обращение диспетчеру. Можно также оставить сообщение помощнику для обработки после включения.'}
                  </p>
                </div>
              )}
              <div className="wb-agent-meta">
                <Bot size={15} />
                <span>
                  Текущий помощник · <strong>{agentName(agent)}</strong>
                </span>
                {agent?.mode === 'pi' &&
                  agent.thinking &&
                  !agentName(agent).includes(agent.thinking) && (
                    <span>Рассуждение · {agent.thinking}</span>
                  )}
              </div>
              <div className="wb-messages" ref={thread} role="log" aria-live="polite">
                {!chat.messages.length && (
                  <div className="wb-greeting">
                    <span className="wb-guide-icon">
                      <Bot size={24} />
                    </span>
                    <h3>Чем помочь?</h3>
                    <p>
                      Опишите проблему своими словами. До подтверждения можно дополнить или
                      исправить заявку.
                    </p>
                  </div>
                )}
                {chat.messages.map((m, i) => (
                  <div
                    className={'wb-message ' + (m.role === 'user' ? 'from-user' : 'from-bot')}
                    key={i}
                  >
                    <small>{m.role === 'user' ? 'Вы' : speaker(m)}</small>
                    <p>{m.text}</p>
                  </div>
                ))}
              </div>
              {!chat.closed && (chat.pending || sending) && (
                <div className="wb-turn-state" role="status">
                  {sending || chat.pending?.busy ? (
                    <Spinner
                      label={
                        chat.pending
                          ? 'Сообщение сохранено. Помощник готовит ответ…'
                          : 'Передаём сообщение помощнику…'
                      }
                    />
                  ) : (
                    <>
                      <strong>Ответ пока не получен</strong>
                      <p>
                        Сообщение сохранено. Обработчик автоматически повторит запрос, когда
                        помощник будет доступен.
                      </p>
                      {chat.pending?.attempts != null && (
                        <small>Попыток обработки · {chat.pending.attempts}</small>
                      )}
                      {chat.pending?.nextAttemptAt && (
                        <p>Следующая попытка · {time(chat.pending.nextAttemptAt)} МСК</p>
                      )}
                      {chat.pending?.error && <p>{chat.pending.error}</p>}
                      <Button
                        type="button"
                        className="wb-light wb-compact"
                        disabled={op.busy}
                        onClick={() => {
                          if (chat.pending) say(chat.pending.text, chat.pending.messageId)
                        }}
                      >
                        <RefreshCw size={14} />
                        Повторить запрос
                      </Button>
                    </>
                  )}
                </div>
              )}
              {formAvailable && (
                <ManualForm
                  key={id + formRevision}
                  kind="chat"
                  id={id}
                  autoOpen={!!chat.agentPaused}
                  agentTemplate={chat.template}
                  onAgentSubmit={unavailable ? undefined : (body) => sendText(body, true)}
                  agentBusy={op.busy || !!chat.pending || manual.busy}
                  initialText={text}
                  initialAnswers={typedFields.values}
                  initialTemplateId={typedFields.id}
                  onAnswersChange={(id, values) => setTypedFields({ id, values })}
                  onTextChange={(next) => {
                    submitted.current = null
                    setText(next)
                    setMessageId(uid())
                  }}
                  onOpenChange={setManualFormOpen}
                  onDone={(ticket) => {
                    changed()
                    open(ticket.id)
                  }}
                />
              )}
              <div hidden={formAvailable && manualFormOpen}>
                {!chat.closed && chat.draft && (
                  <div className="wb-draft">
                    <div>
                      <FileText size={16} />
                      <b>Черновик заявки</b>
                    </div>
                    <p>{chat.draft}</p>
                    <Button
                      type="button"
                      className="wb-primary wb-compact"
                      onClick={confirm}
                      disabled={op.busy || manual.busy || !!chat.pending || !chat.draftVersion}
                    >
                      <Check size={15} />
                      Подтвердить заявку
                    </Button>
                  </div>
                )}
                {chat.ticketId && (
                  <div className="wb-chat-ticket">
                    <CheckCircle2 size={17} />
                    <button type="button" className="wb-link" onClick={() => open(chat.ticketId!)}>
                      Открыть заявку <ArrowRight size={14} />
                    </button>
                  </div>
                )}
                {!chat.closed && (
                  <form className="wb-composer" onSubmit={send}>
                    <Textarea
                      aria-label="Сообщение помощнику"
                      className="wb-textarea small"
                      placeholder="Написать помощнику…"
                      value={text}
                      onChange={(e) => {
                        submitted.current = null
                        setText(e.target.value)
                        setMessageId(uid())
                      }}
                      disabled={op.busy || manual.busy || !!chat.pending}
                      maxLength={4000}
                    />
                    <Button
                      type="submit"
                      className="wb-primary"
                      disabled={op.busy || manual.busy || !!chat.pending || !text.trim()}
                    >
                      <Send size={15} />
                      Отправить
                    </Button>
                  </form>
                )}
              </div>
              {!chat.closed && (chat.pending || chat.messages.some((m) => m.role === 'user')) && (
                <div className="kx-manual">
                  <small>Передать диалог вместе с уже сохранёнными сообщениями.</small>
                  <Button
                    type="button"
                    variant="outline"
                    className="wb-light"
                    disabled={manual.busy}
                    onClick={handOver}
                  >
                    Передать диспетчеру
                  </Button>
                </div>
              )}
              {manual.error && <Alert>{manual.error}</Alert>}
              {chat.closed && (
                <p className="wb-chat-closed">
                  Беседа закрыта. Статус и история доступны в карточке заявки.
                </p>
              )}
              {op.error && op.error !== chat.pending?.error && <Alert>{op.error}</Alert>}
            </>
          )
        )}
      </section>
      {chat && !chat.closed && <TicketDiagnostics chatId={id} />}
    </div>
  )
}
