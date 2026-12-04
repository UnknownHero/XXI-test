import type { ReactNode } from 'react'
import type { Chat } from './shared'
import type { MessageRecipient } from '../domain/conversation'

const roles = {
  agent: 'ИИ-помощник',
  dispatcher: 'Диспетчер',
  applicant: 'Автор заявки',
  thread: 'Чат заявки',
  system: 'Система',
  ИТ: 'ИТ',
  Эксплуатация: 'Эксплуатация',
  service: 'Исполнитель',
} satisfies Record<MessageRecipient | 'service', string>

export function participant(role: keyof typeof roles, name?: string, own = false) {
  return [roles[role], name, own ? 'Вы' : undefined].filter(Boolean).join(' · ')
}

export function address(
  sender: ReactNode,
  recipient?: MessageRecipient | null,
  authorName?: string,
) {
  // Older messages do not always carry an address. Show only what was recorded.
  return recipient && recipient !== 'thread' ? (
    <>
      {sender} → {participant(recipient, recipient === 'applicant' ? authorName : undefined)}
    </>
  ) : (
    sender
  )
}

export function ChatAddress({
  message,
  authorName,
  own,
}: {
  message: Chat['messages'][number]
  authorName?: string
  own: boolean
}) {
  const sender =
    message.role === 'user' ? (
      participant('applicant', authorName, own)
    ) : message.source === 'system' ? (
      participant('system')
    ) : message.source === 'fixture' ? (
      <>
        {participant('agent')} · <span>Имитатор ИИ</span>
      </>
    ) : (
      participant('agent', message.model)
    )
  return <>{address(sender, message.recipient, authorName)}</>
}
