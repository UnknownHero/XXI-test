export const emptyChatTitle = 'Новая заявка'

// A typed form starts with its subject; the following lines contain field values.
export function subjectTitle(text?: string | null): string | null {
  for (const line of text?.split(/\r?\n/u) ?? []) {
    const subject = line.replace(/\s+/gu, ' ').trim()
    if (!/[\p{L}\p{N}]/u.test(subject)) continue
    if (
      /^(?:(?:новая заявка|заявка|здравствуйте|привет|доброе утро|добрый (?:день|вечер)|спасибо|ок(?:ей)?|да|нет|понятно)[!.,\s]*)+$/iu.test(
        subject,
      )
    )
      continue
    return subject.slice(0, 72)
  }
  return null
}
