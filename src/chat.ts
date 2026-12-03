import { randomUUID } from 'node:crypto'
import { requireText, EngineError } from './engine/errors.ts'
import { registerChatTicket } from './features/intake/requests.ts'
import { getDb, transaction } from './infrastructure/sqlite/connection.ts'
import { AgentError, composeChat } from './agent-client.ts'
import { checkedTurn } from './typed-turn.ts'
import { settings } from './engine/telemetry.ts'
import { recordKnowledgeActivity } from './engine/knowledge-activity.ts'
import { chatKnowledge, type KnowledgeContext } from './knowledge-client.ts'
import { hasFreeSlot } from './infrastructure/sqlite/capacity.ts'
import { conversationSql as sql } from './infrastructure/sqlite/queries/conversation.ts'
import { flushProposal } from './features/knowledge/proposal-outbox.ts'
import { administrator, append, getChat, readChat } from './infrastructure/sqlite/conversations.ts'
import { fixtureForm } from './features/conversation/fixture.ts'
import { modelContext } from './features/conversation/model-context.ts'
import type { Chat, ChatReply } from './domain/conversation.ts'

export type { Chat } from './domain/conversation.ts'
export { newChat, getChat, listChats } from './infrastructure/sqlite/conversations.ts'

export async function say(
  actorId: string,
  id: string,
  text: string,
  messageId: string,
  background = false,
): Promise<Chat> {
  const actor = administrator(actorId)
  const db = getDb()
  const clean = requireText(text, 'Сообщение', 4000)
  if (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 256) {
    throw new EngineError(400, 'Нужен идентификатор сообщения')
  }
  requireText(messageId, 'Идентификатор сообщения', 256)
  const token = randomUUID()
  const claim = transaction(() => {
    const chat = readChat(actor, id)
    const previous = db.prepare(sql.priorMessage).get(id, messageId)
    if (previous && previous.text !== clean)
      throw new EngineError(409, 'С этим идентификатором уже принято другое сообщение')
    if (previous && (chat.pending?.messageId !== messageId || chat.pending.busy)) return null
    if (
      background &&
      (!previous ||
        !settings().agentEnabled ||
        (chat.pending?.nextAttemptAt && Date.parse(chat.pending.nextAttemptAt) > Date.now()))
    )
      return null
    if (chat.closed) throw new EngineError(409, 'Заявка уже создана. Откройте новый диалог.')
    if (chat.pending && !previous)
      throw new EngineError(409, 'Сначала получите ответ на предыдущее сообщение.')

    if (!previous) {
      append(id, 'user', clean, messageId)
      if (!chat.messages.some((message) => message.role === 'user')) {
        db.prepare(sql.rename).run(clean.slice(0, 72), id)
      }
    }
    const row = db.prepare(sql.draft).get(id)!
    const now = Date.now()
    const flags = settings()
    const canClaim = flags.agentEnabled && hasFreeSlot(now)
    const retryAt = flags.agentEnabled ? now + 1500 : (flags.agentPausedUntil ?? 0)
    const waiting = flags.agentEnabled
      ? 'Предыдущие запросы в работе. Сообщение ожидает обработки.'
      : 'Агент выключен. Сообщение сохранено и будет обработано после включения.'
    db.prepare(sql.pend).run(
      id,
      messageId,
      token,
      canClaim ? now + 110_000 : 0,
      canClaim ? 0 : retryAt,
      canClaim ? null : waiting,
    )
    if (!canClaim) return null
    return {
      previousTemplate: chat.template,
      selectedId: chat.template?.status === 'verified' ? chat.template.id : null,
      ownProposal:
        chat.template?.status === 'proposed'
          ? {
              title: chat.template.title,
              description: chat.template.description,
              fields: chat.template.fields,
              fieldSpecs: chat.template.fieldSpecs,
            }
          : null,
      messages: previous
        ? chat.messages
        : [...chat.messages, { role: 'user' as const, text: clean }],
      previousDraft: row.draft === null ? null : String(row.draft),
    }
  })
  if (!claim) return getChat(actor.id, id)

  // Работа с провайдером выполняется после фиксации реплики, вне транзакции.
  // После сбоя процесса истекшая аренда позволяет другому запросу продолжить ход.
  const source = process.env.AGENT_MODE === 'fixture' ? 'fixture' : 'agent'
  let result: ChatReply
  try {
    if (!settings().agentEnabled)
      throw new AgentError('Агент выключен. Сообщение сохранено. После включения повторите запрос.')
    let knowledge: KnowledgeContext = { cards: [], selectedId: null }
    if (source !== 'fixture' || process.env.KNOWLEDGE_URL) {
      try {
        knowledge = await chatKnowledge(
          claim.messages
            .filter((m) => m.role === 'user')
            .slice(-8)
            .map((m) => m.text)
            .join(' '),
          claim.selectedId,
          claim.ownProposal,
          claim.previousTemplate?.answers,
          claim.previousTemplate?.errors,
        )
      } catch (error) {
        recordKnowledgeActivity(
          id,
          'index_error',
          'Не удалось получить каталог проверенных шаблонов из INDEX.md.',
        )
        throw error
      }
      recordKnowledgeActivity(
        id,
        'index_read',
        'Прочитан INDEX.md. Для этого сообщения отобрано проверенных шаблонов: ' +
          knowledge.cards.length +
          '.',
      )
    }
    result =
      source === 'fixture'
        ? fixtureForm(knowledge, claim.messages, clean, claim.previousDraft)
        : await composeChat(
            actor.clinic,
            modelContext(claim.messages, claim.previousDraft),
            AbortSignal.timeout(90_000),
            { chatId: id },
            knowledge,
          )
    if (result.template?.fieldSpecs?.length) {
      const current = result.template
      let prior = claim.previousTemplate
      if (!prior?.answers) {
        const earlier = claim.messages
          .filter((m) => m.role === 'user')
          .slice(0, -1)
          .map((m) => m.text)
          .join('\n')
        if (earlier) prior = checkedTurn(current, earlier, prior).template
      }
      const checked = checkedTurn(current, clean, prior, result)
      result.template = { ...checked.template, status: current.status }
      result.reply =
        checked.question || 'Все обязательные сведения получены. Проверьте текст заявки.'
      result.draft = checked.question
        ? null
        : checked.summary.length <= 4000
          ? checked.summary
          : checked.summary.slice(0, 3940) + '\nПолные значения сохранены в полях заявки.'
    }
    if (
      typeof result.title !== 'string' ||
      !result.title.trim() ||
      typeof result.reply !== 'string' ||
      !result.reply.trim() ||
      result.reply.length > 4000 ||
      (result.draft !== null &&
        (typeof result.draft !== 'string' || !result.draft.trim() || result.draft.length > 4000))
    ) {
      throw new Error('Invalid chat response')
    }
  } catch (error) {
    // Без сырых исключений внешнего API в пользовательской истории.
    db.prepare(sql.retry).run(
      Date.now(),
      error instanceof AgentError || error instanceof EngineError
        ? error.message
        : 'Ответ получить не удалось. Сообщение сохранено. Повторите запрос.',
      id,
      token,
    )
    return getChat(actor.id, id)
  }
  const completed = transaction(() => {
    const owned = db.prepare(sql.finish).run(id, token)
    if (owned.changes) {
      db.prepare(sql.saveTemplate).run(id, result.template ? JSON.stringify(result.template) : null)
      const before = claim.previousTemplate
      const after = result.template
      if (before && !after) {
        recordKnowledgeActivity(
          id,
          'template_reset',
          'Снят ранее выбранный шаблон «' + before.title + '».',
        )
      } else if (after && (before?.id !== after.id || before?.status !== after.status)) {
        const label = after.status === 'verified' ? 'проверенный шаблон' : 'предложенный шаблон'
        if (before)
          recordKnowledgeActivity(
            id,
            'template_changed',
            'Вместо «' + before.title + '» выбран ' + label + ' «' + after.title + '».',
          )
        else
          recordKnowledgeActivity(
            id,
            'template_selected',
            'Выбран ' + label + ' «' + after.title + '».',
          )
      }
      const sameProposal =
        result.proposal &&
        claim.ownProposal &&
        result.proposal.title === claim.ownProposal.title &&
        result.proposal.description === claim.ownProposal.description &&
        JSON.stringify(result.proposal.fields) === JSON.stringify(claim.ownProposal.fields)
      if (result.proposal && !sameProposal) {
        const added = db.prepare(sql.propose).run(token, JSON.stringify(result.proposal), id)
        if (added.changes)
          recordKnowledgeActivity(
            id,
            'proposal_queued',
            'Предложение «' +
              result.proposal.title +
              '» поставлено в очередь отправки в базу знаний.',
          )
      }
      append(id, 'assistant', result.reply.trim(), null, source, result.model)
      db.prepare(sql.saveDraft).run(
        result.title.trim().replace(/\s+/gu, ' ').slice(0, 72),
        result.draft?.trim() ?? null,
        id,
      )
    }
    return readChat(actor, id)
  })
  if (result.proposal) await flushProposal()
  return completed
}

export async function resumePendingChat(): Promise<boolean> {
  const db = getDb()
  if (await flushProposal()) return true
  if (!settings().agentEnabled) return false
  const now = Date.now()
  const row = db.prepare(sql.next).get(now, now)
  if (!row) return false
  await say(String(row.owner), String(row.id), String(row.text), String(row.event_key), true)
  return true
}

export function confirmChat(actorId: string, id: string, draftVersion: string): Chat {
  const actor = administrator(actorId)
  return transaction(() => {
    const chat = readChat(actor, id)
    if (chat.closed) return chat
    if (!chat.draftVersion || chat.draftVersion !== draftVersion)
      throw new EngineError(409, 'Черновик изменился. Откройте актуальный текст и подтвердите его.')
    if (!chat.draft) throw new EngineError(409, 'Сначала подготовьте описание заявки')
    const ticket = registerChatTicket(actor.id, {
      chatId: id,
      clinic: actor.clinic,
      text: chat.draft,
    })
    append(
      id,
      'assistant',
      `Заявка ${ticket.number} зарегистрирована. Её статус доступен в списке заявок.`,
    )
    return readChat(actor, id)
  })
}
