import { connectedDepartment, type Service } from '../../domain/ticket.ts'
import { EngineError } from '../../engine/errors.ts'
import { transaction } from '../../infrastructure/sqlite/connection.ts'
import { threadMessages } from '../../infrastructure/sqlite/repositories/thread-messages.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { needRole } from '../access/accounts.ts'

export function messageDepartment(
  actorId: string,
  {
    id,
    recipient,
    text,
    eventId,
  }: { id: string; recipient: Service; text: string; eventId: string },
) {
  const actor = needRole(actorId, 'admin')
  const key = 'author-message:' + eventId
  return transaction(() => {
    const ticket = ticketDetail(actor.id, id)
    if (ticket.author !== actor.id)
      throw new EngineError(403, 'Написать отделу может только автор заявки.')
    const old = threadMessages.prior(id, key)
    if (old) {
      if (old.recipient !== recipient || old.text !== text)
        throw new EngineError(409, 'Ключ сообщения уже использован для другого ответа.')
      return ticket
    }
    const department = connectedDepartment(ticket)
    if (!department || recipient !== department)
      throw new EngineError(409, 'Написать можно только назначенному отделу по открытой заявке.')
    threadMessages.append(
      id,
      key,
      actor.id,
      'Сообщение автора в отдел «' + recipient + '».',
      text,
      {
        speaker: 'applicant',
        recipient,
      },
    )
    return ticketDetail(actor.id, id)
  })
}
