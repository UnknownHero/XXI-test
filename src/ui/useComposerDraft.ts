import { useRef, useState } from 'react'
import type { ManualFormOptions } from '../domain/forms'
import type { ChatTemplate } from '../domain/knowledge'
import { fieldAnswersText, fieldSpecsFor, validateFormFields } from '../field-schema'
import type { FieldTemplate } from './TypedFields'

type Selection = {
  schema: FieldTemplate
  publishedVersion: number | null
  initial: Record<string, string>
  errors?: Record<string, string>
}

// Snapshot the schema and prefilled values the author actually saw. A poll or
// a change of recipient must never replace fields in an in-progress answer.
export function useComposerDraft(
  suggested?: ChatTemplate | null,
  options?: ManualFormOptions | null,
) {
  const [picked, setPicked] = useState<Selection | null>(null)
  const [text, setText] = useState('')
  const [allEdits, setEdits] = useState<Record<string, Record<string, string>>>({})
  const generation = useRef(0)
  const selected = picked?.schema.id ?? ''
  const card = picked?.schema
  const edits = allEdits[selected]
  const current = { ...picked?.initial, ...edits }
  const values = Object.fromEntries(
    (card?.fields ?? [])
      .filter((key) => Object.hasOwn(current, key))
      .map((key) => [key, current[key]]),
  )
  const checked = card ? validateFormFields(card, values) : null
  const body = [
    card?.title,
    card && checked && fieldAnswersText(card, checked.answers),
    text.trim(),
  ]
    .filter(Boolean)
    .join('\n')

  function select(id: string) {
    generation.current++
    const active = suggested?.id === id ? suggested : null
    const published = options?.cards.find((c) => c.id === id)
    const schema = active ?? published
    if (!schema) return setPicked(null)
    const samePublication =
      published &&
      published.title === schema.title &&
      JSON.stringify(fieldSpecsFor(published)) === JSON.stringify(fieldSpecsFor(schema))
    const preferred = options?.preferredTemplateId === id ? options : null
    const inherited = { ...preferred?.initialAnswers, ...active?.answers }
    setPicked({
      schema,
      publishedVersion: samePublication ? published.version : null,
      initial: Object.fromEntries(
        schema.fields
          .filter((key) => Object.hasOwn(inherited, key))
          .map((key) => [key, inherited[key]]),
      ),
      errors: { ...preferred?.initialErrors, ...active?.errors },
    })
  }
  function clearIfCurrent(sentGeneration: number) {
    if (generation.current !== sentGeneration) return
    generation.current++
    setPicked(null)
    setText('')
    setEdits({})
  }
  return {
    selected,
    card,
    text,
    body,
    edits,
    values,
    generation,
    checked,
    select,
    publishedVersion: picked?.publishedVersion ?? null,
    errors: picked?.errors,
    empty: !picked && !text.trim(),
    complete: !checked || (!checked.missingFields.length && !Object.keys(checked.errors).length),
    write(value: string) {
      generation.current++
      setText(value)
    },
    change(field: string, value: string) {
      generation.current++
      setEdits((old) => ({ ...old, [selected]: { ...old[selected], [field]: value } }))
    },
    clearIfCurrent,
  }
}
