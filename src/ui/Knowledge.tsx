import { useState, type FormEvent } from 'react'
import { BookOpen, Check, PencilLine, Plus, Trash2 } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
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
  uid,
} from './shared'
import './operations-extra.css'

import { fieldSpecsFor, normalizeFieldSpecs, type FieldSpec } from '../field-schema'
import { fieldTypes } from './TypedFields'
import type { KnowledgeCard } from '../knowledge-client'

const origins = {
  seed: 'Стартовый материал',
  agent: 'Предложение помощника',
  human: 'Материал диспетчера',
}
function Editor({
  card,
  cancel,
  saved,
}: {
  card: KnowledgeCard | null
  cancel: () => void
  saved: () => void
}) {
  const [title, setTitle] = useState(card?.title || '')
  const [description, setDescription] = useState(card?.description || '')
  const [rows, setRows] = useState(() =>
    (card ? fieldSpecsFor(card) : [{ label: '', type: 'text' as const }]).map(
      (spec: FieldSpec) => ({ key: uid(), spec }),
    ),
  )
  const op = useOperation()
  const updateRow = (key: string, patch: Partial<FieldSpec>) =>
    setRows((old) => old.map((r) => (r.key === key ? { ...r, spec: { ...r.spec, ...patch } } : r)))
  const fieldSpecs: FieldSpec[] = rows.map(({ spec }) => ({
    label: spec.label.trim(),
    type: spec.type,
    required: spec.required !== false,
    ...(spec.type === 'select' || spec.type === 'multiselect'
      ? { options: (spec.options || []).map((o) => o.trim()).filter(Boolean) }
      : {}),
    ...(spec.type === 'number'
      ? {
          integer: !!spec.integer,
          ...(spec.min == null ? {} : { min: spec.min }),
          ...(spec.max == null ? {} : { max: spec.max }),
        }
      : {}),
  }))
  const fields = fieldSpecs.map((s) => s.label)
  let issue: string = !rows.length
    ? 'Добавьте хотя бы одно поле.'
    : fields.some((f) => !f)
      ? 'Укажите название каждого поля.'
      : new Set(fields.map((f) => f.toLocaleLowerCase('ru'))).size !== fields.length
        ? 'Названия полей должны различаться.'
        : fieldSpecs.some(
              (f) =>
                f.options && (!f.options.length || new Set(f.options).size !== f.options.length),
            )
          ? 'Для списка задайте разные варианты ответа.'
          : fieldSpecs.some((f) => f.min != null && f.max != null && f.min > f.max)
            ? 'Минимум должен быть не больше максимума.'
            : ''
  if (!issue) {
    try {
      normalizeFieldSpecs(fields, fieldSpecs)
    } catch (e) {
      issue = e instanceof Error ? e.message : 'Проверьте параметры полей.'
    }
  }
  const valid = title.trim() && description.trim() && !issue
  const save = (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    void op.run(async () => {
      await api('knowledgeSave', {
        ...(card ? { id: card.id, version: card.version } : {}),
        title: title.trim(),
        description: description.trim(),
        fields,
        fieldSpecs,
      })
      saved()
    })
  }
  return (
    <section className="wb-panel">
      <PanelTitle icon={PencilLine}>
        {card ? 'Редактирование материала' : 'Новый материал'}
      </PanelTitle>
      <form className="wb-form" onSubmit={save}>
        <label className="wb-field">
          Название
          <Input
            required
            className="wb-input"
            maxLength={100}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="wb-field">
          Когда использовать
          <Input
            required
            className="wb-input"
            maxLength={600}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <fieldset className="tf-builder">
          <legend>Поля формы</legend>
          {rows.map(({ key, spec }, i) => (
            <fieldset className="tf-builder-row" key={key} aria-label={'Поле ' + (i + 1)}>
              <legend>Поле {i + 1}</legend>
              <div className="tf-builder-head">
                <label className="wb-field">
                  Название поля
                  <Input
                    className="wb-input"
                    maxLength={100}
                    required
                    value={spec.label}
                    onChange={(e) => updateRow(key, { label: e.target.value })}
                  />
                </label>
                <label className="wb-field">
                  Тип поля
                  <select
                    className="wb-select"
                    aria-label="Тип поля"
                    value={spec.type}
                    onChange={(e) => updateRow(key, { type: e.target.value as FieldSpec['type'] })}
                  >
                    {Object.entries(fieldTypes).map(([v, name]) => (
                      <option key={v} value={v}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {(spec.type === 'select' || spec.type === 'multiselect') && (
                <label className="wb-field">
                  Варианты ответа
                  <Textarea
                    className="wb-textarea small"
                    aria-label="Варианты ответа"
                    placeholder="По одному варианту в строке"
                    value={(spec.options || []).join('\n')}
                    onChange={(e) => updateRow(key, { options: e.target.value.split('\n') })}
                  />
                </label>
              )}
              {spec.type === 'number' && (
                <div className="tf-limits">
                  <label className="wb-field">
                    Минимум
                    <Input
                      className="wb-input"
                      type="number"
                      step="any"
                      value={spec.min ?? ''}
                      onChange={(e) =>
                        updateRow(key, {
                          min: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="wb-field">
                    Максимум
                    <Input
                      className="wb-input"
                      type="number"
                      step="any"
                      value={spec.max ?? ''}
                      onChange={(e) =>
                        updateRow(key, {
                          max: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="tf-toggle">
                    <input
                      type="checkbox"
                      checked={!!spec.integer}
                      onChange={(e) => updateRow(key, { integer: e.target.checked })}
                    />
                    Только целые числа
                  </label>
                </div>
              )}
              <div className="tf-row-actions">
                <label className="tf-toggle">
                  <input
                    type="checkbox"
                    checked={spec.required !== false}
                    onChange={(e) => updateRow(key, { required: e.target.checked })}
                  />
                  Обязательное поле
                </label>
                <Button
                  type="button"
                  className="wb-light wb-compact"
                  variant="outline"
                  aria-label="Удалить поле"
                  onClick={() => setRows((prev) => prev.filter((r) => r.key !== key))}
                >
                  <Trash2 size={14} />
                  Удалить поле
                </Button>
              </div>
            </fieldset>
          ))}
          <div>
            <Button
              type="button"
              className="wb-light wb-compact"
              variant="outline"
              disabled={rows.length >= 12}
              onClick={() =>
                setRows((prev) => [...prev, { key: uid(), spec: { label: '', type: 'text' } }])
              }
            >
              <Plus size={14} />
              Добавить поле
            </Button>
          </div>
          {issue && <small className="tf-help">{issue}</small>}
        </fieldset>
        {card?.status === 'verified' && (
          <p className="kx-hint">
            Действующая версия останется доступна помощнику до публикации изменений.
          </p>
        )}
        {op.error && <Alert>{op.error}</Alert>}
        <div className="kx-actions">
          <Button className="wb-primary" type="submit" disabled={!valid || op.busy}>
            Сохранить материал
          </Button>
          <Button
            className="wb-light"
            variant="outline"
            type="button"
            disabled={op.busy}
            onClick={cancel}
          >
            Отмена
          </Button>
        </div>
      </form>
    </section>
  )
}
export function Knowledge() {
  const res = useResource<KnowledgeCard[]>('knowledge', () => api('knowledgeList'), [], 5000)
  const [editor, setEditor] = useState<KnowledgeCard | null | undefined>(undefined)
  const [deleting, setDeleting] = useState<KnowledgeCard | null>(null)
  const [filter, setFilter] = useState('')
  const [note, setNote] = useState('')
  const op = useOperation()
  const edit = (card: KnowledgeCard | null) => {
    setEditor(card)
    setDeleting(null)
    setNote('')
  }
  const action = (name: 'knowledgeVerify' | 'knowledgeDelete', card: KnowledgeCard) =>
    void op.run(async () => {
      try {
        await api(name, { id: card.id, version: card.version })
        setNote(name === 'knowledgeVerify' ? 'Материал опубликован.' : 'Материал удалён.')
        setDeleting(null)
      } finally {
        res.refresh()
      }
    })
  const cards = res.data.filter((card) => !filter || card.status === filter)
  return (
    <div className="wb-stack">
      <div className="kx-toolbar">
        <p>Проверенные материалы помогают Pi выбирать форму и уточнять недостающие сведения.</p>
        <Button className="wb-primary" disabled={editor !== undefined} onClick={() => edit(null)}>
          <Plus size={16} />
          Добавить материал
        </Button>
      </div>
      {editor !== undefined && (
        <Editor
          key={editor?.id || 'new'}
          card={editor}
          cancel={() => setEditor(undefined)}
          saved={() => {
            setEditor(undefined)
            setNote('Материал сохранён для проверки.')
            res.refresh()
          }}
        />
      )}
      {note && (
        <div className="wb-success" role="status">
          <Check size={16} />
          {note}
        </div>
      )}
      {op.error && <Alert>{op.error}</Alert>}
      <section className="wb-panel">
        <PanelTitle icon={BookOpen} extra={<Reload onClick={res.refresh} />}>
          Материалы
        </PanelTitle>
        <div className="kx-filter">
          <label className="wb-field">
            Статус материала
            <select
              className="wb-select"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">Все материалы</option>
              <option value="proposed">На проверке</option>
              <option value="verified">Опубликованы</option>
            </select>
          </label>
        </div>
        {res.error && <Alert>{res.error}</Alert>}
        {res.loading ? (
          <Spinner />
        ) : cards.length ? (
          cards.map((card) => (
            <article className="kx-card" key={card.id}>
              <div className="kx-card-head">
                <h3>{card.title}</h3>
                <span
                  className={
                    'wb-status ' +
                    (card.status === 'verified' ? 'state-done' : 'state-analysis_wait')
                  }
                >
                  <i />
                  {card.status === 'verified' ? 'Опубликован' : 'На проверке'}
                </span>
              </div>
              <small className="kx-hint">
                {origins[card.source]} · Версия {card.version} · {time(card.updatedAt)} МСК
              </small>
              {card.status === 'proposed' && card.publishedVersion != null && (
                <small className="kx-hint">
                  В чатах действует опубликованная версия {card.publishedVersion}. Правки ожидают
                  проверки.
                </small>
              )}
              <p>{card.description}</p>
              <div className="kx-field-chips" aria-label="Поля формы">
                {fieldSpecsFor(card).map((f) => (
                  <span key={f.label}>
                    {f.label} · {fieldTypes[f.type]}
                  </span>
                ))}
              </div>
              {deleting?.id === card.id ? (
                <div className="kx-delete">
                  <strong>Удалить материал «{deleting.title}»?</strong>
                  <div className="kx-actions">
                    <Button
                      className="wb-light kx-danger"
                      variant="outline"
                      disabled={op.busy}
                      onClick={() => action('knowledgeDelete', deleting)}
                    >
                      Подтвердить удаление
                    </Button>
                    <Button variant="ghost" disabled={op.busy} onClick={() => setDeleting(null)}>
                      Отмена
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="kx-actions">
                  {card.status === 'proposed' && (
                    <Button
                      className="wb-light wb-compact"
                      variant="outline"
                      disabled={op.busy || editor !== undefined}
                      onClick={() => action('knowledgeVerify', card)}
                    >
                      <Check size={14} />
                      Проверить и опубликовать
                    </Button>
                  )}
                  <Button
                    className="wb-light wb-compact"
                    variant="outline"
                    disabled={op.busy || editor !== undefined}
                    onClick={() => {
                      edit(card)
                      window.scrollTo({ top: 0, behavior: 'smooth' })
                    }}
                  >
                    <PencilLine size={14} />
                    Редактировать
                  </Button>
                  <Button
                    className="wb-compact kx-danger"
                    variant="ghost"
                    disabled={op.busy || editor !== undefined}
                    onClick={() => setDeleting(card)}
                  >
                    <Trash2 size={14} />
                    Удалить
                  </Button>
                </div>
              )}
            </article>
          ))
        ) : (
          !res.error && <Empty title="Материалов с таким статусом пока нет" />
        )}
      </section>
    </div>
  )
}
