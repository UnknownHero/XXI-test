import { useRef, useState } from 'react'
import type { FormCard, ManualFormOptions } from '../domain/forms'
import { fieldAnswersText, fieldSpecsFor, validateFormFields } from '../field-schema'

type FormDraft = {
  card: FormCard
  initial: Record<string, string>
  errors: Record<string, string>
  edits: Record<string, string>
}

export function useComposerDraft(
  turn: string,
  options: ManualFormOptions | null,
  preferForm: boolean,
) {
  const [text, setText] = useState('')
  // null means untouched, not an explicit choice of prose. A choice belongs to a turn.
  const [choice, setChoice] = useState<{ turn: string; key: string | null } | null>(null)
  const [forms, setForms] = useState<Record<string, FormDraft>>({})
  const generation = useRef(0)
  const assigned = options?.form
  const key = assigned
    ? JSON.stringify([
        turn,
        options.revision,
        assigned.id,
        assigned.version,
        assigned.title,
        assigned.fields,
        fieldSpecsFor(assigned),
      ])
    : null
  const initial =
    assigned && options
      ? {
          card: assigned,
          initial: options.initialAnswers,
          errors: options.initialErrors,
          edits: {},
        }
      : undefined
  const hasEdits = Object.values(forms).some((f) => Object.keys(f.edits).length > 0)
  const autoForm = preferForm && choice?.turn !== turn && !choice?.key && !text && !hasEdits
  const selectedKey = choice?.key ?? (autoForm ? key : null)
  const picked = key && selectedKey === key ? (forms[key] ?? initial) : undefined
  const card = picked?.card
  // Loading, replacing or withdrawing the offer must not activate a hidden text draft.
  const needsModeChoice = selectedKey !== null && !picked
  const current = { ...picked?.initial, ...picked?.edits }
  const values = Object.fromEntries(
    (card?.fields ?? []).filter((k) => Object.hasOwn(current, k)).map((k) => [k, current[k]]),
  )
  const checked = card ? validateFormFields(card, values) : null
  const body =
    card && checked
      ? [card.title, fieldAnswersText(card, checked.answers)].filter(Boolean).join('\n')
      : needsModeChoice
        ? ''
        : text.trim()
  // Retired answers stay available to copy, never as input to the next schema.
  const retired = Object.entries(forms).filter(([k, f]) => k !== key && Object.keys(f.edits).length)
  const empty = selectedKey === null && !text.trim()
  const inactiveDraft =
    !!(card && text.trim()) ||
    Object.entries(forms).some(([k, f]) => (!card || k !== key) && Object.keys(f.edits).length > 0)
  const hasDraft = Boolean(choice?.key || text.trim() || hasEdits)

  function select(mode: 'text' | 'form') {
    generation.current++
    if (mode === 'text') return setChoice({ turn, key: null })
    if (!key || !initial) return
    setForms((old) => (old[key] ? old : { ...old, [key]: initial }))
    setChoice({ turn, key })
  }
  function clearIfCurrent(sentGeneration: number) {
    if (generation.current !== sentGeneration) return false
    generation.current++
    if (card && key) {
      setForms((old) => {
        const next = { ...old }
        delete next[key]
        return next
      })
    } else setText('')
    setChoice(null)
    return true
  }
  return {
    key,
    card,
    text,
    body,
    retired,
    editedForms: Object.entries(forms).filter(([, form]) => Object.keys(form.edits).length),
    hasDraft,
    inactiveDraft,
    needsModeChoice,
    edits: picked?.edits,
    values,
    generation,
    checked,
    select,
    errors: picked?.errors,
    empty,
    complete:
      !checked ||
      (!checked.missingFields.length &&
        !Object.keys(checked.errors).length &&
        !Object.keys(picked!.errors).some(
          (k) => card!.fields.includes(k) && !Object.hasOwn(picked!.edits, k),
        )),
    write(value: string) {
      generation.current++
      // A late options refresh must not switch away from newly typed text.
      setChoice({ turn, key: null })
      setText(value)
    },
    change(field: string, value: string) {
      if (!key || !picked) return
      generation.current++
      setChoice({ turn, key })
      setForms((old) => ({
        ...old,
        [key]: { ...picked, edits: { ...old[key]?.edits, [field]: value } },
      }))
    },
    clearIfCurrent,
  }
}
