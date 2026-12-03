import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FilePenLine, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TypedFields, type FieldTemplate } from './TypedFields'
import { fieldAnswersText, validateFormFields } from '../field-schema'
import { Textarea } from '@/components/ui/textarea'
import type { ManualFormOptions } from '../manual-form'
import { Alert, api, Spinner, type Detail, uid, useOperation, useResource } from './shared'

type Props = {
  kind: 'chat' | 'ticket'
  id: string
  autoOpen?: boolean
  agentTemplate?: FieldTemplate | null
  supplement?: boolean
  agentBusy?: boolean
  onAgentSubmit?: (body: string) => void
  revisionKey?: string
  onAnswersChange?: (id: string, values: Record<string, string>) => void
  initialText?: string
  initialAnswers?: Record<string, string>
  initialTemplateId?: string
  onTextChange?: (text: string) => void
  onDone: (ticket: Detail) => void
  onOpenChange?: (open: boolean) => void
}

function Fields({
  kind,
  id,
  agentTemplate,
  supplement,
  agentBusy,
  onAgentSubmit,
  initialText,
  revisionKey,
  onAnswersChange,
  initialAnswers,
  initialTemplateId,
  onTextChange,
  onDone,
  back,
}: Props & { back: () => void }) {
  const options = useResource<ManualFormOptions | null>(
    kind + id + (revisionKey || ''),
    () => api('manualFormOptions', { kind, id }),
    null,
    0,
  )
  const op = useOperation()
  const [picked, setPicked] = useState<string>()
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({})
  const [description, setDescription] = useState<string>()
  const [requestId] = useState(uid)
  const data = options.data
  const selected = picked ?? agentTemplate?.id ?? data?.preferredTemplateId ?? ''
  const published = data?.cards.find((c) => c.id === selected)
  const active = selected === agentTemplate?.id ? agentTemplate : null
  const card = active ?? published
  const useAgent = !!active && !!onAgentSubmit
  const ownValue = (values: Record<string, string> | undefined, field: string) =>
    values && Object.hasOwn(values, field) ? values[field] : undefined
  const fieldValue = (field: string) =>
    (selected === initialTemplateId ? ownValue(initialAnswers, field) : undefined) ??
    ownValue(edits[selected], field) ??
    ownValue(active?.answers, field) ??
    (selected === data?.preferredTemplateId ? ownValue(data?.initialAnswers, field) : undefined) ??
    ''
  const answers = Object.fromEntries(
    (card?.fields || []).map((field) => [field, fieldValue(field)]),
  )
  const text = onTextChange ? initialText || '' : (description ?? initialText ?? '')
  const limit = data?.revision.startsWith('requested_info:') ? 2000 : 4000
  const checked = card ? validateFormFields(card, answers) : null
  const body = [
    card?.title,
    card && checked ? fieldAnswersText(card, checked.answers) : '',
    text.trim(),
  ].filter(Boolean).join('\n')
  const size = body.length
  const complete =
    !!data &&
    (!selected || !!card) &&
    (checked
      ? checked.missingFields.length === 0 && Object.keys(checked.errors).length === 0
      : !!text.trim()) &&
    size <= limit

  const sendDispatcher = () => {
    if (!data || !complete) return
    void op.run(async () => {
      const result = await api<Detail>('manualFormSubmit', {
        kind,
        id,
        payload: {
          requestId,
          revision: data.revision,
          templateId: published?.id ?? null,
          templateVersion: published?.version ?? null,
          answers: published ? checked?.answers || answers : {},
          text: card && !published ? body : text,
        },
      })
      onDone(result)
    })
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!complete || op.busy || (useAgent && agentBusy)) return
    if (useAgent && onAgentSubmit) {
      onAgentSubmit(body)
      back()
    } else sendDispatcher()
  }
  return (
    <form className="kx-chat-form" onSubmit={submit} aria-label="Ручная форма заявки">
      <h3>{active ? 'Форма · ' + active.title : 'Заполнение вручную'}</h3>
      {options.loading && <Spinner label="Загружаем формы…" />}
      {options.error && <Alert>{options.error}</Alert>}
      {data && (
        <>
          {data.catalogError && <p className="kx-hint">{data.catalogError}</p>}
          <label className="wb-field">
            Шаблон формы
            <select
              className="wb-select"
              value={selected}
              disabled={op.busy || supplement}
              onChange={(e) => setPicked(e.target.value)}
            >
              <option value="">Общая форма</option>
              {agentTemplate && !data.cards.some((c) => c.id === agentTemplate.id) && (
                <option value={agentTemplate.id}>{agentTemplate.title}</option>
              )}
              {!!selected && !card && (
                <option value={selected}>Шаблон снят с публикации — выберите форму</option>
              )}
              {data.cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
          {card && (
            <TypedFields
              key={card.id}
              card={card}
              values={answers}
              edited={{
                ...(selected === initialTemplateId ? initialAnswers : {}),
                ...edits[selected],
              }}
              originalErrors={
                active?.errors ?? (selected === data?.preferredTemplateId ? data.initialErrors : undefined)
              }
              showMissing={
                !!active?.missingFields?.length || (selected === data.preferredTemplateId &&
                  (Object.keys(data.initialAnswers).length > 0 ||
                    Object.keys(data.initialErrors || {}).length > 0))
              }
              disabled={op.busy}
              onChange={(field, value) => {
                const values = {
                  ...edits[selected],
                  ...(selected === initialTemplateId ? initialAnswers : {}),
                  [field]: value,
                }
                setEdits((old) => ({ ...old, [selected]: values }))
                onAnswersChange?.(selected, values)
              }}
            />
          )}
          <label className="wb-field">
            Описание или дополнение
            <Textarea
              className="wb-textarea small"
              maxLength={limit}
              value={text}
              required={!card}
              disabled={op.busy}
              onChange={(e) =>
                onTextChange ? onTextChange(e.target.value) : setDescription(e.target.value)
              }
            />
          </label>
          {size > limit && (
            <small>Сократите текст до {limit} знаков вместе с названиями полей.</small>
          )}
        </>
      )}
      {op.error && <Alert>{op.error}</Alert>}
      {(options.error || op.error || data?.catalogError) && (
        <Button
          type="button"
          className="wb-light wb-compact"
          onClick={options.refresh}
          disabled={op.busy}
        >
          Обновить список форм
        </Button>
      )}
      <div className="tf-form-actions">
        <Button type="submit" className="wb-primary wb-compact" disabled={op.busy || (useAgent && agentBusy) || !complete}>
          <Send size={14} />
          {supplement ? 'Отправить дополнение' : useAgent ? 'Отправить ответы' : 'Отправить диспетчеру'}
        </Button>
        {useAgent && !supplement && (
          <Button type="button" className="wb-light wb-compact" disabled={op.busy || !complete} onClick={sendDispatcher}>
            Отправить диспетчеру
          </Button>
        )}
        <Button type="button" className="wb-light wb-compact" disabled={op.busy} onClick={back}>
          Вернуться к переписке
        </Button>
      </div>
    </form>
  )
}

export function ManualForm(props: Props) {
  const [open, setOpen] = useState(Boolean(props.autoOpen))
  const [visited, setVisited] = useState(Boolean(props.autoOpen))
  const openedByOutage = useRef(Boolean(props.autoOpen))
  const edited = useRef(false)
  const notify = useRef(props.onOpenChange)
  notify.current = props.onOpenChange
  useEffect(() => {
    if (props.autoOpen) {
      setVisited(true)
      setOpen((wasOpen) => {
        if (!wasOpen) openedByOutage.current = true
        return true
      })
    } else if (openedByOutage.current && !edited.current) {
      openedByOutage.current = false
      setOpen(false)
    }
  }, [props.autoOpen])
  useEffect(() => {
    notify.current?.(open)
  }, [open])
  return (
    <>
      {!open && (
        <Button
          type="button"
          className="wb-light wb-compact"
          onClick={() => {
            openedByOutage.current = false
            setVisited(true)
            setOpen(true)
          }}
        >
          <FilePenLine size={15} />
          Заполнить форму вручную
        </Button>
      )}
      {visited && (
        <div
          hidden={!open}
          onChangeCapture={() => {
            edited.current = true
          }}
        >
          <Fields {...props} back={() => setOpen(false)} />
        </div>
      )}
    </>
  )
}
