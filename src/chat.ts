import { randomUUID } from 'node:crypto'
import { accounts, createTicket, EngineError, transcript } from './engine/api'
import { getDb, transaction, displayNumber, nextInboxSequence } from './engine/db'
import { AgentError, composeChat } from './agent-client'
import { checkedTurn, matchingCard, type FieldObservations } from './typed-turn'
import { settings } from './engine/telemetry'
import { recordKnowledgeActivity } from './engine/knowledge-activity'
import { chatKnowledge, proposeKnowledge, type ChatTemplate, type KnowledgeContext, type KnowledgeInput } from './knowledge-client'

const initialized = new WeakSet<ReturnType<typeof getDb>>()
function chatDb() {
  const db = getDb()
  if (!initialized.has(db)) {
    transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS chat_knowledge(
      chat_id TEXT PRIMARY KEY REFERENCES chats(id), template TEXT
    ); CREATE TABLE IF NOT EXISTS knowledge_outbox(
      id TEXT PRIMARY KEY, proposal TEXT NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0,
      chat_id TEXT REFERENCES chats(id)
    );`)
      if (!db.prepare('PRAGMA table_info(knowledge_outbox)').all().some(c => c.name === 'chat_id')) {
        db.exec('ALTER TABLE knowledge_outbox ADD COLUMN chat_id TEXT REFERENCES chats(id)')
      }
    })
    if (!db.isTransaction) initialized.add(db)
  }
  return db
}


type Source = 'agent' | 'fixture' | 'system'
type Message = {
  role: 'user' | 'assistant'
  text: string
  source?: Source
  model?: string
}
type Pending = {
  messageId: string
  text: string
  busy: boolean
  attempts: number
  nextAttemptAt: string | null
  error: string | null
}
export type Chat = {
  agentPaused: boolean
  number: string
  clinic: string
  id: string
  title: string
  closed: boolean
  ticketId: string | null
  draft: string | null
  draftVersion: string | null
  pending: Pending | null
  messages: Message[]
  template: ChatTemplate | null
}

function administrator(actorId: string) {
  const actor = accounts().find((account) => account.id === actorId)
  if (actor?.role !== 'admin' || !actor.clinic) {
    throw new EngineError(403, 'Создавать и читать диалоги могут администраторы клиник')
  }
  return { id: actor.id, clinic: actor.clinic }
}

function append(
  id: string,
  role: Message['role'],
  text: string,
  eventKey: string | null = null,
  source: Source = 'system',
  model?: string,
) {
  const db = getDb()
  const row = db
    .prepare('INSERT INTO chat_messages(chat_id, role, text, event_key) VALUES (?, ?, ?, ?)')
    .run(id, role, text, eventKey)
  if (role === 'assistant') {
    db.prepare('INSERT INTO chat_message_sources(seq,source,model) VALUES (?,?,?)').run(
      row.lastInsertRowid,
      source,
      model ?? null,
    )
  }
}

function readChat(actor: ReturnType<typeof administrator>, id: string): Chat {
  const db = chatDb()
  const row = db
    .prepare(
      'SELECT c.*,i.seq AS inboxSeq,k.template FROM chats c JOIN inbox_entries i ON i.chat_id=c.id LEFT JOIN chat_knowledge k ON k.chat_id=c.id WHERE c.id=? AND c.owner=? AND c.clinic=?',
    )
    .get(id, actor.id, actor.clinic)
  if (!row) throw new EngineError(404, 'Диалог не найден')
  const ticketId = row.ticket_id === null ? null : String(row.ticket_id)
  const number = displayNumber(Number(row.inboxSeq))
  const messages = transcript(id, ticketId, number)
  const waiting = db
    .prepare(
      `SELECT p.event_key,p.lease_until,p.error,p.retry_at,p.retries,m.text FROM chat_pending p
    JOIN chat_messages m ON m.chat_id=p.chat_id AND m.event_key=p.event_key WHERE p.chat_id=?`,
    )
    .get(id)
  const pending = waiting
    ? {
        messageId: String(waiting.event_key),
        text: String(waiting.text),
        busy: Number(waiting.lease_until) > Date.now(),
        attempts: Number(waiting.retries),
        nextAttemptAt: Number(waiting.retry_at)>0 ? new Date(Number(waiting.retry_at)).toISOString() : null,
        error: waiting.error === null ? null : String(waiting.error),
      }
    : null
  const draft = pending || row.draft === null ? null : String(row.draft)
  const revision = draft
    ? db
        .prepare(
          "SELECT event_key FROM chat_messages WHERE chat_id=? AND role='user' ORDER BY seq DESC LIMIT 1",
        )
        .get(id)?.event_key
    : null
  return {
    id: String(row.id),
    agentPaused: !settings().agentEnabled,
    number,
    clinic: String(row.clinic),
    title: String(row.title),
    closed: ticketId !== null,
    ticketId,
    template: row.template ? JSON.parse(String(row.template)) as ChatTemplate : null,
    draft,
    draftVersion: draft && revision ? String(revision) : null,
    pending,
    messages,
  }
}

export function listChats(actorId: string): Chat[] {
  const actor = administrator(actorId)
  const db = getDb()
  return transaction(() =>
    db
      .prepare('SELECT id FROM chats WHERE owner = ? AND clinic = ? ORDER BY rowid DESC')
      .all(actor.id, actor.clinic)
      .map((row) => readChat(actor, String(row.id))),
  )
}

export function getChat(actorId: string, id: string): Chat {
  const actor = administrator(actorId)
  return transaction(() => readChat(actor, id))
}

export function newChat(actorId: string): Chat {
  const actor = administrator(actorId)
  const db = getDb()
  return transaction(() => {
    const id = randomUUID()
    db.prepare('INSERT INTO chats(id, owner, clinic, title) VALUES (?, ?, ?, ?)').run(
      id,
      actor.id,
      actor.clinic,
      'Новая заявка',
    )
    db.prepare('INSERT INTO inbox_entries(seq,chat_id) VALUES (?,?)').run(nextInboxSequence(db), id)
    append(
      id,
      'assistant',
      `Помогу оформить заявку для клиники «${actor.clinic}». Что случилось и где именно? Опишите своими словами, без данных пациентов.`,
    )
    return readChat(actor, id)
  })
}

// Локальный имитатор диалога. Ответы сотрудника сохраняются дословно.
// Администратор может передать неполное описание диспетчеру для уточнения.
const greeting =
  /^(?:(?:здравствуйте|привет|доброе утро|добрый (?:день|вечер)|спасибо|ок(?:ей)?|да|нет|понятно)[!.,\s]*)+$/iu
const handoff =
  /подробностей нет|нет (?:больше )?(?:подробностей|деталей)|без (?:подробностей|уточнений)|не (?:знаю|могу (?:уточнить|сказать))|переда(?:й|йте|ть) диспетчеру/iu
const symptom =
  /не\s+(?:работа|печата|включа|открыва|запуска|загружа|доступ|вход|заход|вид|подключ|хвата|горит|пуска|ид[её]т)|ошибк|сбо[йи]|завис|отказ|отключ|нет (?:связи|доступа|интернета|сети|воды|света|бумаги|тонера)|слом|протеч|протека|теч[её]т|капает|тресну|мерца|заклини|погас|перегор|закончил|закончила|закончились|переста/iu
const place =
  /регистратур|ресепш|стойк|кабинет|каб\.?\s*\d|подсобк|склад|коридор|этаж|филиал|сануз|туалет|гардероб|при[её]мн|операционн|процедурн|холл|зал[аеу]?(?:$|[\s,.])|рабоч(?:ем|ее|его) мест/iu

function draftReply(messages: Message[], latest: string, currentDraft: string | null) {
  const details = messages
    .filter((m) => m.role === 'user' && !greeting.test(m.text))
    .map((m) => m.text)
  const combined = details.join('\n')
  // Синтетический ответ тестового провайдера при переполнении предлагает
  // сотруднику проверить последнюю формулировку в черновике.
  const description = combined.length <= 4000 ? combined : details.at(-1)!
  if (greeting.test(latest) && currentDraft) {
    return {
      title:
        details
          .filter((text) => !handoff.test(text))
          .join(' · ')
          .slice(0, 72) || 'Новая заявка',
      draft: currentDraft,
      reply: 'Текст заявки готов. Подтвердите его кнопкой или добавьте подробности.',
    }
  }
  let question: string | null = null
  if (
    !description ||
    (details.length === 1 &&
      handoff.test(description) &&
      !symptom.test(description) &&
      !place.test(description))
  ) {
    question =
      'Кратко опишите, с чем нужна помощь. Даже неполное описание можно передать диспетчеру.'
  } else if (!handoff.test(description) && !currentDraft) {
    if (!symptom.test(description) && details.length === 1) {
      question =
        'Что именно произошло? Укажите оборудование или систему и что вы наблюдаете. Если подробностей нет, так и напишите.'
    } else if (!place.test(description) && details.length === 1) {
      question =
        'Где это произошло? Укажите кабинет, зону клиники или рабочее место. Если место неизвестно, так и напишите.'
    }
  }
  return {
    title:
      details
        .filter((text) => !handoff.test(text))
        .join(' · ')
        .slice(0, 72) || 'Новая заявка',
    draft: question ? null : description,
    reply:
      question ??
      'Я собрал ваше описание. Проверьте текст заявки. Можно дополнить его сообщением или подтвердить создание.',
  }
}

// Только содержимое диалога и название клиники уходят агенту. Длинный диалог
// сохраняется целиком в SQLite; для модели оставляем начало, последнюю редакцию
// черновика и столько недавних реплик, сколько войдёт в лимит.
function modelContext(messages: Message[], previousDraft: string | null) {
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

type ChatReply = FieldObservations & { title: string; reply: string; draft: string | null; model?: string; template?: ChatTemplate | null; proposal?: KnowledgeInput | null }

// Only the explicit fixture uses this deterministic matcher. Production Pi selects
// from the live verified catalogue and can change or drop the previous selection.
function fixtureForm(knowledge: KnowledgeContext, messages: Message[], latest: string, previous: string | null): ChatReply {
  const normal = (x:string)=>x.toLocaleLowerCase('ru').replace(/ё/gu,'е')
  const last = normal(latest)
  const named = matchingCard(knowledge.cards, latest)
  let card = named ?? knowledge.cards.find(card=>card.id===knowledge.selectedId)
  if (!named && /не (?:шприц|это)|другая заявка|ошибочн|вместо|на самом деле/iu.test(latest)) card=undefined
  if (!card) return draftReply(messages,latest,previous)
  const parts=messages.filter(m=>m.role==='user').map(m=>m.text)
  const text=normal(parts.join('\n'))
  const missingFields = card.fields.filter(f=>{
    if (text.split('\n').some(line=>line.startsWith(normal(f)) && /^\s*[:—–-]\s*\S/u.test(line.slice(normal(f).length)))) return false
    if (card.id!=='syringes') return true
    if (f==='К какой дате нужны') return !/(сегодня|завтра|послезавтра|\d{1,2}[./]\d{1,2}|к (?:понедельнику|вторнику|среде|четвергу|пятнице|субботе|воскресенью)|\d{1,2}\s+(?:январ|феврал|март|апрел|мая|июн|июл|август|сентябр|октябр|ноябр|декабр))/u.test(text)
    if (f==='Вид шприцев') return !/(\d+(?:[,.]\d+)?\s*мл|инсулинов|трехкомпонент|двухкомпонент)/u.test(text)
    if (f==='Количество') return !/\d+\s*(?:шт|шприц|упаков)/u.test(text)
    return true
  })
  return {title:card.title,reply:missingFields.length?'Уточните необходимые сведения: '+missingFields.join(', ')+'.':'Все сведения получены. Проверьте текст заявки.',
    draft:missingFields.length?null:parts.join('\n').slice(-4000),template:{id:card.id,title:card.title,description:card.description,status:'verified',fields:card.fields,fieldSpecs:card.fieldSpecs,missingFields}}
}

export function enqueueTicketProposal(ticketId: string, proposal: KnowledgeInput) {
  chatDb().prepare('INSERT OR IGNORE INTO knowledge_outbox(id,proposal) VALUES(?,?)')
    .run('ticket:' + ticketId + ':' + proposal.title, JSON.stringify(proposal))
}

export async function flushProposal() {
  const db=chatDb()
  const now=Date.now()
  const item=transaction(()=>{
    const row=db.prepare('SELECT id,proposal,chat_id FROM knowledge_outbox WHERE retry_at<=? ORDER BY rowid LIMIT 1').get(now)
    if(row) db.prepare('UPDATE knowledge_outbox SET retry_at=? WHERE id=?').run(now+30_000,row.id)
    return row
  })
  if (!item) return false
  const proposal = JSON.parse(String(item.proposal)) as KnowledgeInput
  try {
    await proposeKnowledge(proposal)
  } catch {
    if (item.chat_id) recordKnowledgeActivity(String(item.chat_id), 'proposal_failed',
      'База знаний не подтвердила приём предложения «' + proposal.title + '». Запланирована повторная отправка.')
    return true
  }
  transaction(() => {
    const removed = db.prepare('DELETE FROM knowledge_outbox WHERE id=?').run(item.id)
    if (removed.changes && item.chat_id) recordKnowledgeActivity(String(item.chat_id), 'proposal_delivered',
      'База знаний подтвердила приём предложения «' + proposal.title + '».')
  })
  return true
}

export async function say(
  actorId: string,
  id: string,
  text: string,
  messageId: string,
  background = false,
): Promise<Chat> {
  const actor = administrator(actorId)
  const db = getDb()
  if (typeof text !== 'string' || !text.trim() || text.trim().length > 4000) {
    throw new EngineError(400, 'Введите сообщение длиной от 1 до 4000 символов')
  }
  if (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 256) {
    throw new EngineError(400, 'Нужен идентификатор сообщения')
  }
  const clean = text.trim()
  const token = randomUUID()
  const claim = transaction(() => {
    const chat = readChat(actor, id)
    const previous = db
      .prepare('SELECT text FROM chat_messages WHERE chat_id=? AND event_key=?')
      .get(id, messageId)
    if (previous && previous.text !== clean)
      throw new EngineError(409, 'С этим идентификатором уже принято другое сообщение')
    if (previous && (chat.pending?.messageId !== messageId || chat.pending.busy)) return null
    if (background && (!previous || !settings().agentEnabled ||
        (chat.pending?.nextAttemptAt && Date.parse(chat.pending.nextAttemptAt)>Date.now()))) return null
    if (chat.closed) throw new EngineError(409, 'Заявка уже создана. Откройте новый диалог.')
    if (chat.pending && !previous)
      throw new EngineError(409, 'Сначала получите ответ на предыдущее сообщение.')

    if (!previous) {
      append(id, 'user', clean, messageId)
      if (!chat.messages.some((message) => message.role === 'user')) {
        db.prepare('UPDATE chats SET title=? WHERE id=?').run(clean.slice(0, 72), id)
      }
    }
    const row = db.prepare('SELECT draft FROM chats WHERE id=?').get(id)!
    db.prepare(
      `INSERT INTO chat_pending(chat_id,event_key,token,lease_until,error)
      VALUES (?,?,?,?,NULL) ON CONFLICT(chat_id) DO UPDATE SET
      token=excluded.token,lease_until=excluded.lease_until,error=NULL,retry_at=0`,
    ).run(id, messageId, token, Date.now() + 110_000)
    const now=Date.now()
    const active=db.prepare(`SELECT (SELECT count(*) FROM chat_pending WHERE chat_id<>? AND lease_until>?) +
      (SELECT count(*) FROM tickets WHERE leaseUntil>?) AS n`).get(id,now,now)
    const flags=settings()
    if (!flags.agentEnabled || Number(active?.n)>=2) {
      db.prepare('UPDATE chat_pending SET lease_until=0,retry_at=?,error=? WHERE chat_id=? AND token=?').run(
        flags.agentEnabled ? now+1500 : flags.agentPausedUntil ?? 0, flags.agentEnabled ? 'Предыдущие запросы в работе. Сообщение ожидает обработки.' : 'Агент выключен. Сообщение сохранено и будет обработано после включения.', id, token)
      return null
    }
    return {
      previousTemplate: chat.template,
      selectedId: chat.template?.status==='verified' ? chat.template.id : null,
      ownProposal: chat.template?.status==='proposed' ? {title:chat.template.title,description:chat.template.description,fields:chat.template.fields,fieldSpecs:chat.template.fieldSpecs} : null,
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
        knowledge = await chatKnowledge(claim.messages.filter(m=>m.role==='user').slice(-8).map(m=>m.text).join(' '),
          claim.selectedId, claim.ownProposal, claim.previousTemplate?.answers, claim.previousTemplate?.errors)
      } catch (error) {
        recordKnowledgeActivity(id, 'index_error', 'Не удалось получить каталог проверенных шаблонов из INDEX.md.')
        throw error
      }
      recordKnowledgeActivity(id, 'index_read',
        'Прочитан INDEX.md. Для этого сообщения отобрано проверенных шаблонов: ' + knowledge.cards.length + '.')
    }
    result =
      source === 'fixture'
        ? fixtureForm(knowledge,claim.messages,clean,claim.previousDraft)
        : await composeChat(
            actor.clinic,
            modelContext(claim.messages, claim.previousDraft),
            AbortSignal.timeout(90_000),
            { chatId: id },
            knowledge,
          )
    if (result.template?.fieldSpecs?.length) {
      const current = result.template
      let prior=claim.previousTemplate
      if (!prior?.answers) {
        const earlier=claim.messages.filter(m=>m.role==='user').slice(0,-1).map(m=>m.text).join('\n')
        if (earlier) prior=checkedTurn(current,earlier,prior).template
      }
      const checked=checkedTurn(current, clean, prior, result)
      result.template={...checked.template,status:current.status}
      result.reply=checked.question || 'Все обязательные сведения получены. Проверьте текст заявки.'
      result.draft=checked.question ? null : checked.summary.length<=4000 ? checked.summary : checked.summary.slice(0,3940)+'\nПолные значения сохранены в полях заявки.'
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
    db.prepare(`UPDATE chat_pending SET lease_until=0,retries=retries+1,
      retry_at=?+min(300000,5000*(1<<min(retries,6))),error=? WHERE chat_id=? AND token=?`).run(
      Date.now(),error instanceof AgentError || error instanceof EngineError
        ? error.message
        : 'Ответ получить не удалось. Сообщение сохранено. Повторите запрос.',
      id,
      token,
    )
    return getChat(actor.id, id)
  }
  const completed = transaction(() => {
    const owned = db.prepare('DELETE FROM chat_pending WHERE chat_id=? AND token=?').run(id, token)
    if (owned.changes) {
      db.prepare('INSERT INTO chat_knowledge(chat_id,template) VALUES(?,?) ON CONFLICT(chat_id) DO UPDATE SET template=excluded.template')
        .run(id,result.template ? JSON.stringify(result.template) : null)
      const before = claim.previousTemplate
      const after = result.template
      if (before && !after) {
        recordKnowledgeActivity(id, 'template_reset', 'Снят ранее выбранный шаблон «' + before.title + '».')
      } else if (after && (before?.id !== after.id || before?.status !== after.status)) {
        const label = after.status === 'verified' ? 'проверенный шаблон' : 'предложенный шаблон'
        if (before) recordKnowledgeActivity(id, 'template_changed',
          'Вместо «' + before.title + '» выбран ' + label + ' «' + after.title + '».')
        else recordKnowledgeActivity(id, 'template_selected', 'Выбран ' + label + ' «' + after.title + '».')
      }
      const sameProposal = result.proposal && claim.ownProposal &&
        result.proposal.title === claim.ownProposal.title && result.proposal.description === claim.ownProposal.description &&
        JSON.stringify(result.proposal.fields) === JSON.stringify(claim.ownProposal.fields)
      if (result.proposal && !sameProposal) {
        const added = db.prepare('INSERT OR IGNORE INTO knowledge_outbox(id,proposal,chat_id) VALUES(?,?,?)')
          .run(token, JSON.stringify(result.proposal), id)
        if (added.changes) recordKnowledgeActivity(id, 'proposal_queued',
          'Предложение «' + result.proposal.title + '» поставлено в очередь отправки в базу знаний.')
      }
      append(id, 'assistant', result.reply.trim(), null, source, result.model)
      db.prepare('UPDATE chats SET title=?,draft=? WHERE id=?').run(
        result.title.trim().replace(/\s+/gu, ' ').slice(0, 72),
        result.draft?.trim() ?? null,
        id,
      )
    }
    return readChat(actor, id)
  })
  if(result.proposal) await flushProposal()
  return completed
}

export async function resumePendingChat(): Promise<boolean> {
  const db=chatDb()
  if(await flushProposal()) return true
  if(!settings().agentEnabled) return false
  const now=Date.now()
  const row=db.prepare(`SELECT c.id,c.owner,p.event_key,m.text FROM chat_pending p
    JOIN chats c ON c.id=p.chat_id JOIN chat_messages m ON m.chat_id=p.chat_id AND m.event_key=p.event_key
    WHERE c.ticket_id IS NULL AND p.lease_until<=? AND p.retry_at<=? ORDER BY p.retry_at,m.seq LIMIT 1`).get(now,now)
  if(!row) return false
  await say(String(row.owner),String(row.id),String(row.text),String(row.event_key),true)
  return true
}

export function confirmChat(actorId: string, id: string, draftVersion: string): Chat {
  const actor = administrator(actorId)
  const db = getDb()
  return transaction(() => {
    const chat = readChat(actor, id)
    if (chat.closed) return chat
    if (!chat.draftVersion || chat.draftVersion !== draftVersion)
      throw new EngineError(409, 'Черновик изменился. Откройте актуальный текст и подтвердите его.')
    if (!chat.draft) throw new EngineError(409, 'Сначала подготовьте описание заявки')
    const ticket = createTicket(actor.id, `chat:${id}`, actor.clinic, chat.draft, id)
    append(
      id,
      'assistant',
      `Заявка ${ticket.number} зарегистрирована. Её статус доступен в списке заявок.`,
    )
    return readChat(actor, id)
  })
}
