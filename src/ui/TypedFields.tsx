import { useId, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { fieldSpecsFor, validateFormFields, type FieldSpec } from '../field-schema'

export type FieldTemplate = {
  id: string
  title: string
  fields: string[]
  fieldSpecs?: FieldSpec[]
  answers?: Record<string, string>
  errors?: Record<string, string>
  missingFields?: string[]
  status?: string
}
export const fieldTypes: Record<FieldSpec['type'], string> = {
  text: 'Короткий текст',
  textarea: 'Длинный текст',
  date: 'Дата',
  number: 'Число',
  select: 'Один из списка',
  multiselect: 'Несколько из списка',
}
const missingHints: Record<FieldSpec['type'], string> = {
  date: 'Укажите дату.',
  number: 'Введите число.',
  select: 'Выберите вариант.',
  multiselect: 'Выберите хотя бы один вариант.',
  text: 'Заполните это поле.',
  textarea: 'Заполните это поле.',
}
const decoded = (value: string) => {
  try {
    const arr: unknown = JSON.parse(value || '[]')
    return Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}
export function TypedFields({
  card,
  values,
  originalErrors,
  edited,
  disabled,
  onChange,
  showMissing = false,
}: {
  card: Pick<FieldTemplate, 'fields' | 'fieldSpecs'>
  values: Record<string, string>
  originalErrors?: Record<string, string>
  edited?: Record<string, string>
  disabled: boolean
  onChange: (field: string, value: string) => void
  showMissing?: boolean
}) {
  const base = useId()
  const check = validateFormFields(card, values)
  const [touched, setTouched] = useState<Set<string>>(() => new Set())
  return (
    <div className="tf-fields">
      {fieldSpecsFor(card).map((field, index) => {
        const label = field.label,
          val = Object.hasOwn(values, label) ? values[label] : ''
        const wasEdited = !!edited && Object.hasOwn(edited, label)
        const error =
          (val && check.errors[label]) ||
          (!wasEdited && originalErrors && Object.hasOwn(originalErrors,label) && originalErrors[label]) ||
          ((touched.has(label) || showMissing) && check.missingFields.includes(label)
            ? missingHints[field.type]
            : '')
        const id = base + '-' + index
        const saved = !!val && !error && !wasEdited
        const common = {
          id,
          'aria-label': label,
          'aria-invalid': !!error,
          'aria-describedby': error ? id + '-error' : undefined,
          disabled,
          required: field.required !== false,
          value: val,
          onBlur: () => setTouched((old) => new Set(old).add(label)),
        }
        return (
          <div className="wb-field tf-field" key={label}>
            <label htmlFor={field.type === 'multiselect' ? undefined : id}>
              {label}
              {field.required === false && <small className="tf-optional">необязательно</small>}
            </label>
            {field.type === 'multiselect' ? (
              <div
                className="tf-options"
                role="group"
                aria-label={label}
                aria-invalid={!!error}
                aria-describedby={common['aria-describedby']}
              >
                {(field.options || []).map((option) => (
                  <label key={option}>
                    <input
                      type="checkbox"
                      checked={decoded(val).includes(option)}
                      disabled={disabled}
                      onBlur={common.onBlur}
                      onChange={(event) => {
                        const selected = new Set(decoded(val))
                        if (event.target.checked) selected.add(option)
                        else selected.delete(option)
                        onChange(
                          label,
                          JSON.stringify(field.options?.filter((o) => selected.has(o)) || []),
                        )
                      }}
                    />
                    {option}
                  </label>
                ))}
              </div>
            ) : field.type === 'select' ? (
              <select
                {...common}
                className="wb-select"
                onChange={(e) => onChange(label, e.target.value)}
              >
                <option value="">Выберите вариант</option>
                {field.options?.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : field.type === 'textarea' ? (
              <Textarea
                {...common}
                className="wb-textarea small"
                maxLength={2000}
                onChange={(e) => onChange(label, e.target.value)}
              />
            ) : (
              <Input
                {...common}
                className="wb-input"
                type={field.type}
                min={field.type === 'number' ? field.min : undefined}
                max={field.type === 'number' ? field.max : undefined}
                step={field.type === 'number' ? (field.integer ? '1' : 'any') : undefined}
                maxLength={field.type === 'text' ? 2000 : undefined}
                onChange={(e) => onChange(label, e.target.value)}
              />
            )}
            {error ? (
              <small id={id + '-error'} className="tf-error">
                {error}
              </small>
            ) : saved ? (
              <small className="tf-saved">Из переписки</small>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
