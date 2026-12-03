import type { Message } from '../../domain/conversation.ts'

// Только содержимое диалога и название клиники уходят агенту. Длинный диалог
// сохраняется целиком в SQLite; для модели оставляем начало, последнюю редакцию
// черновика и столько недавних реплик, сколько войдёт в лимит.
export function modelContext(messages: Message[], previousDraft: string | null) {
  const dialogue = messages.filter((message) => message.source !== 'system')
  const last = dialogue.at(-1)!
  const tail: Message[] = previousDraft
    ? [
        {
          role: 'assistant',
          text: previousDraft,
        },
        last,
      ]
    : [last]
  const first = dialogue[0]
  let chars = tail.reduce((sum, m) => sum + m.text.length, 0)
  if (first !== last) chars += first.text.length
  for (let i = dialogue.length - 2; i > 0 && tail.length < 23; i--) {
    const message = dialogue[i]
    if (chars + message.text.length > 24000) break
    tail.unshift(message)
    chars += message.text.length
  }
  if (first !== last) tail.unshift(first)
  return tail.map(({ role, text }) => ({ role, text }))
}
