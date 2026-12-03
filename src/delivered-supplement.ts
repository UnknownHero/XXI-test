import { supplementSql as sql } from './infrastructure/sqlite/queries/service.ts'
import { classify } from './agent-client'
import { EngineError, requireActor, ticketDetail } from './engine/api'
import { getDb, transaction } from './engine/db'
import type { ChatTemplate, KnowledgeContext } from './knowledge-client'
import { checkedTurn, type FieldObservations } from './typed-turn'

function message(id: string, author: boolean, text: string, at: string) {
  getDb()
    .prepare(sql.message)
    .run(
      id,
      at,
      author ? 'author_replied' : 'question_sent',
      author
        ? 'Автор дополнил доставленную заявку.'
        : 'Помощник запросил сведения по доставленной заявке.',
      author ? 'applicant' : 'agent',
      text,
    )
}

function stillDelivered(status: string) {
  if (!['delivered', 'in_progress'].includes(status))
    throw new EngineError(
      409,
      'Дополнение доступно для доставленной заявки, пока она находится в работе.',
    )
}

export function beginDeliveredSupplement(id: string, template: ChatTemplate) {
  return transaction(() => {
    const db = getDb()
    const row = db.prepare(sql.ticket).get(id)
    if (!row) throw new EngineError(404, 'Заявка не найдена.')
    const author = String(row.author)
    if (db.prepare(sql.opened).get(id)) return ticketDetail(author, id)
    stillDelivered(String(row.status))
    if (row.currentQuestion) throw new EngineError(409, 'По заявке уже открыт другой вопрос.')
    const result = checkedTurn(template, String(row.text), template)
    if (!result.question) return ticketDetail(author, id)
    const at = new Date().toISOString()
    db.prepare(sql.begin).run(id)
    db.prepare(sql.ask).run(result.question, JSON.stringify(result.template), at, id)
    message(id, false, result.question, at)
    return ticketDetail(author, id)
  })
}

export async function answerDeliveredSupplement(
  actorId: string,
  id: string,
  key: string,
  revision: number,
  raw: string,
) {
  const text = raw.trim()
  if (
    !text ||
    text.length > 2000 ||
    !key ||
    key.length > 160 ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    throw new EngineError(400, 'Проверьте текст и версию уточнения.')
  const read = () => {
    const db = getDb()
    const ticket = ticketDetail(actorId, id)
    if (ticket.author !== actorId || requireActor(actorId).role !== 'admin')
      throw new EngineError(403, 'На уточнение отвечает автор заявки.')
    const previous = db.prepare(sql.previous).get(id, 'reply:' + key)
    if (previous && (previous.revision !== revision || previous.content !== text))
      throw new EngineError(409, 'Этот идентификатор ответа уже использован.')
    if (previous) return { ticket, previous: true as const }
    stillDelivered(ticket.status)
    if (
      !ticket.currentQuestion ||
      !ticket.template ||
      ticket.history.filter((h) => h.status === 'question_sent').length !== revision
    )
      throw new EngineError(409, 'Уточнение изменилось. Обновите карточку.')
    return { ticket, previous: false as const, template: ticket.template as ChatTemplate }
  }
  const first = transaction(read)
  if (first.previous) return first.ticket
  let facts: FieldObservations = {}
  // A typed form validates locally. Free text can also be interpreted by Pi.
  const local = checkedTurn(first.template, text, first.template)
  if (
    local.question &&
    !text.includes(' — ') &&
    process.env.AGENT_MODE !== 'fixture' &&
    !first.ticket.agentPaused
  ) {
    const { id: templateId, title, description, fields, fieldSpecs } = first.template
    const form = { title, description, fields, fieldSpecs }
    const verified = first.template.status === 'verified'
    const knowledge: KnowledgeContext = {
      cards: verified ? [{ id: templateId, ...form }] : [],
      selectedId: verified ? templateId : null,
      ownProposal: verified ? null : form,
      previousAnswers: first.template.answers,
      previousErrors: first.template.errors,
    }
    try {
      facts = await classify(
        first.ticket.text + '\nУточнение: ' + text,
        { ticketId: id },
        {
          knowledge,
          lastQuestion: first.ticket.currentQuestion!,
        },
      )
    } catch {
      /* Preserve useful values and let the author complete the form even during an outage. */
    }
  }
  return transaction(() => {
    const current = read()
    if (current.previous) return current.ticket
    const result = checkedTurn(current.template, text, current.template, facts)
    const body = result.question
      ? current.ticket.text
      : current.ticket.text + '\nДополнение после доставки:\n' + result.summary
    const at = new Date().toISOString(),
      db = getDb()
    db.prepare(sql.receipt).run(id, 'reply:' + key, revision, text)
    db.prepare(sql.answer).run(
      result.question || null,
      JSON.stringify(result.template),
      body,
      at,
      id,
    )
    message(id, true, text, at)
    if (result.question) message(id, false, result.question, at)
    return ticketDetail(actorId, id)
  })
}
