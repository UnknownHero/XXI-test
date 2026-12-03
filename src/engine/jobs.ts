import { randomUUID } from 'node:crypto'
import { getDb, remember, transaction } from './db.ts'
import { agentInfo, agentTimeout, classify } from '../agent-client.ts'
import { checkedTurn,matchingCard,type FieldObservations } from '../typed-turn.ts'
import { chatKnowledge, type ChatTemplate, type KnowledgeContext, type KnowledgeInput } from '../knowledge-client.ts'
import { enqueueTicketProposal, flushProposal } from '../chat.ts'
import { completeSupplyDestination } from '../supply-intake.ts'
import { prepareTicketProposal, priorTicketProposal, proposalInput } from './ticket-proposal.ts'
import { requireActor } from './api.ts'
import { continuesSupplyOrder, suggest, type SubmittedTemplate } from './routing.ts'
import { templateDestination } from './template-destination.ts'
import { pausedMessage, settings } from './telemetry.ts'

function milliseconds(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] || fallback)
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback
}
const modelDelay = milliseconds('MODEL_DELAY_MS', 450, 0, 10000)
const httpTimeout = milliseconds('QUEUE_TIMEOUT_MS', 3000, 100, 15000)
// Срок аренды покрывает типичный запрос. Токен защищает фиксацию после смены владельца.
const leaseTime = milliseconds('LEASE_MS', 10000, Math.max(modelDelay, httpTimeout) + 500, 60000)
const fixture = agentInfo().mode === 'fixture'
const retryBase = milliseconds('RETRY_BASE_MS', 1000, 100, 10000)
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface Job {
  id: string
  clinic: string
  text: string
  route: string | null
  status: 'registered' | 'queued'
  attempts: number
  analysisAttempts: number
  analysisNumber: number
  leaseToken: string
}
export function claim(): Job | null {
  return transaction(() => {
    const db = getDb()
    const now = Date.now()
    const active = Number(
      db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM tickets WHERE leaseUntil>?) +
        (SELECT COUNT(*) FROM chat_pending WHERE lease_until>?) AS n`,
        )
        .get(now, now)!.n,
    )
    if (active >= 2) return null
    const config = settings()
    const row = db
      .prepare(
        `SELECT id,clinic,text,route,status,reply,attempts,analysisAttempts,leaseToken FROM tickets
      WHERE (status='queued' OR (?=1 AND (status='registered' OR (?=1 AND status='review'
        AND manual=0 AND suggestedResponder IS NULL AND suggestion='Уточнение'
        AND (phase IS NULL OR phase='dispatcher_question_wait'))))) AND dueAt<=? AND leaseUntil<=?
      ORDER BY dueAt,createdAt,rowid LIMIT 1`,
      )
      .get(config.agentEnabled ? 1 : 0, config.autoDispatch ? 1 : 0, now, now)
    if (!row) return null
    if (row.status === 'review') {
      db.prepare(
        "UPDATE tickets SET status='registered',currentQuestion=NULL,suggestion=NULL,reply=NULL,suggestionSource=NULL WHERE id=?",
      ).run(row.id)
      remember(
        String(row.id),
        'reanalysis_wait',
        'Старая рекомендация не указывала адресата. Заявка принята на повторный разбор.' +
          (row.reply ? ' Прежний текст: ' + row.reply : ''),
      )
      row.status = 'registered'
    }
    const token = process.pid + ':' + randomUUID()
    const attempts = Number(row.attempts) + (row.status === 'queued' ? 1 : 0)
    const analysisAttempts = Number(row.analysisAttempts) + (row.status === 'registered' ? 1 : 0)
    const analysis = row.status === 'registered'
    const id = String(row.id)
    // analysisAttempts controls backoff for the current text version. The history
    // number also spans a clarification cycle and remains meaningful after recovery.
    const previousAnalysis = analysis
      ? Math.max(
          Number(row.analysisAttempts),
          Number(
            db
              .prepare(
                "SELECT MAX(attempt) AS n FROM ticket_history WHERE ticketId=? AND status='analysis_started'",
              )
              .get(id)!.n ?? 0,
          ),
        )
      : 0
    const analysisNumber = previousAnalysis + (analysis ? 1 : 0)
    if (row.leaseToken) {
      const previous = analysis ? previousAnalysis : Number(row.attempts)
      remember(
        id,
        analysis ? 'analysis_retry' : 'delivery_retry',
        'Срок предыдущей аренды истёк. Результат попытки не зафиксирован. Обработка возобновлена.',
        previous || null,
        new Date(now).toISOString(),
      )
    }
    const ttl =
      row.status === 'registered' && !fixture ? Math.max(leaseTime, agentTimeout + 5000) : leaseTime
    db.prepare(
      `UPDATE tickets SET leaseToken=?,leaseUntil=?,attempts=?,analysisAttempts=?,dueAt=0,
        lastError=CASE WHEN lastError=? THEN NULL ELSE lastError END WHERE id=?`,
    ).run(token, now + ttl, attempts, analysisAttempts, pausedMessage, row.id)
    const number = analysis ? analysisNumber : attempts
    remember(
      id,
      analysis ? 'analysis_started' : 'delivery_started',
      (analysis
        ? 'Обработчик начал разбор.'
        : 'Обработчик начал отправку в очередь «' + row.route + '».') +
        ' Попытка №' +
        number +
        '.',
      number,
    )
    return {
      ...row,
      leaseToken: token,
      attempts,
      analysisAttempts,
      analysisNumber,
    } as unknown as Job
  })
}
function withLease(job: Job, action: () => void) {
  transaction(() => {
    const current = getDb()
      .prepare('SELECT id FROM tickets WHERE id=? AND leaseToken=? AND status=?')
      .get(job.id, job.leaseToken, job.status)
    if (current) action()
  })
}
export async function execute(job: Job) {
  try {
    if (job.status === 'registered') {
      // A dispatcher can take over between a successful claim and execution.
      if (
        !getDb()
          .prepare("SELECT 1 FROM tickets WHERE id=? AND leaseToken=? AND status='registered'")
          .get(job.id, job.leaseToken)
      )
        return

      if (fixture) await sleep(modelDelay)
      const snapshot = getDb().prepare(`SELECT coalesce(t.fieldState,k.template) AS data FROM tickets t
        LEFT JOIN inbox_entries i ON i.ticket_id=t.id LEFT JOIN chat_knowledge k ON k.chat_id=i.chat_id WHERE t.id=?`).get(job.id)?.data
      const prior:ChatTemplate|null = snapshot ? JSON.parse(String(snapshot)) : null
      const template:SubmittedTemplate|undefined = prior ? {title:prior.title,fields:prior.fields,missingFields:prior.missingFields}:undefined
      const selectedId=prior?.status==='verified'?prior.id:null
      const latest = job.text.split('\nУточнение: ').at(-1)!
      const own = priorTicketProposal(prior, latest)
      let knowledge: KnowledgeContext | undefined
      if (process.env.KNOWLEDGE_URL) {
        try {
          knowledge = await chatKnowledge(job.text, selectedId, proposalInput(own), prior?.answers, prior?.errors)
        } catch (error) {
          if (!own) throw error
          knowledge = { cards: [], selectedId: null, ownProposal: proposalInput(own), previousAnswers: own.answers, previousErrors: own.errors }
        }
      }
      const previous = getDb()
        .prepare("SELECT text FROM ticket_history WHERE ticketId=? AND status='question_sent' AND text IS NOT NULL ORDER BY sequence DESC LIMIT 1")
        .get(job.id)?.text
      const previousCard = knowledge?.cards.find(c => c.id === selectedId)
      // Acknowledging a previous message does not replace a completed order with a new topic.
      const neutralReply = /^(?:а|да|ага|хорошо|ок(?:ей)?|понятно|принято|подтверждаю|можно отправлять|да,? можно отправлять)?[.!?…]*$/iu.test(latest.trim())
      const sameOrder = (card: Pick<ChatTemplate,'id'|'fieldSpecs'|'fields'>) =>
        continuesSupplyOrder(latest, card) || (card.id === prior?.id && neutralReply && !!templateDestination(prior))
      const continuingOrder = previousCard && sameOrder(previousCard) ? previousCard : undefined
      // An unambiguously complete form can be revalidated locally even if Pi omits its optional ID.
      const selfContained = continuingOrder && templateDestination(checkedTurn(continuingOrder, latest, prior).template)
      const options = {
        ...(template && !selfContained ? {template} : {}),
        ...(knowledge ? {knowledge: selfContained ? {...knowledge, selectedId:null} : knowledge} : {}),
        ...(previous ? {lastQuestion:String(previous)} : {}),
      }
      const predicted = fixture ? {...suggest(job.text,template,knowledge?.cards),source:'Локальный имитатор'} :
        await classify(job.text,{ticketId:job.id},options)
      const model = predicted as typeof predicted & FieldObservations & {templateId?:string; proposal?:KnowledgeInput | null}
      const selectedCard = knowledge?.cards.find(c => c.id === model.templateId)
      const promoted = own && knowledge?.cards.find(c => c.title === own.title)
      const candidate = fixture ? matchingCard(knowledge?.cards ?? [], latest, selectedId === 'syringes' ? continuingOrder?.id : selectedId) :
        selectedCard ?? (continuingOrder || matchingCard(knowledge?.cards ?? [], latest))
      const superseded = candidate?.id === 'syringes' && prior?.id === candidate.id && !sameOrder(candidate)
      const card = superseded ? undefined : (candidate ?? promoted ?? undefined)
      // The persisted schema also supports deployments without a catalogue service.
      const legacy = !knowledge && prior?.status === 'verified' && (prior.id !== 'syringes' || sameOrder(prior)) ? prior : null
      // Only a published catalogue entry may be shared with another ticket.
      const original = job.text.split('\nУточнение: ')[0]
      // In an offline installation the bundled syringe intake is handled by suggest().
      const offlineSeed = !knowledge && /шприц/iu.test(original)
      const proposed = card || legacy || own || offlineSeed ? null : prepareTicketProposal(latest === job.text || prior ? latest : original, model.proposal)
      const local = own ?? (proposed ? { ...proposed, id: 'proposal:' + proposed.title, status: 'proposed' as const } : null)
      const schema = card ?? legacy ?? local
      let state:ChatTemplate|null=null
      let result=predicted
      if (superseded && model.responder === 'service' && model.route === 'Эксплуатация') result={
        ...model, route:'Уточнение', responder:'dispatcher', needsReview:true,
        reply:'Уточните службу для изменённого обращения.', reason:'Последняя реплика не соответствует выбранной карточке заказа шприцев.',
      }
      if (schema && (schema.fieldSpecs?.length || schema.id === 'syringes' || local)) {
        // A pre-upgrade record has no saved values yet; reconstruct earlier facts before applying the latest answer.
        // Publishing the local proposal assigns a catalogue ID; keep already confirmed answers.
        let base = promoted && schema.id === promoted.id && own ? { ...own, id: schema.id } : prior
        if (!base?.answers && latest!==job.text) {
          const earlier=job.text.slice(0,job.text.lastIndexOf('\nУточнение: '))
          base=checkedTurn(schema,earlier,base).template
        }
        const checked=checkedTurn(schema,latest,base,model)
        state = { ...checked.template, status: card ? 'verified' : (legacy?.status ?? 'proposed') }
        const destination = (sameOrder(schema) ? templateDestination(state) : null) ?? completeSupplyDestination(state)
        if (checked.question) result={...model,route:'Уточнение',responder:'applicant',needsReview:true,reply:checked.question,
          reason:'Есть недостающие или недопустимые значения полей заявки.'}
        else if (destination) result={
          ...model, route:destination, responder:'service', needsReview:false,
          reply:'Заявка на снабжение готова к передаче в службу эксплуатации.',
          reason:'Характеристики, количество и срок заполнены. Снабжением клиники занимается служба эксплуатации.',
        }
        else if (model.responder==='applicant') result={...model,route:'Уточнение',responder:'dispatcher',needsReview:true,
          reply:'Обязательные сведения получены. Назначьте ответственную службу.',reason:'Поля проверены; осталось определить ответственного.'}
      }
      withLease(job, () => {
        if (proposed) enqueueTicketProposal(job.id, proposed)
        getDb()
          .prepare(
            `UPDATE tickets SET status='review',suggestion=?,reply=?,suggestionSource=?,suggestedResponder=?,fieldState=?,leaseUntil=0,leaseToken=NULL,
                        dueAt=0,lastError=NULL,updatedAt=? WHERE id=?`,
          )
          .run(
            result.route,
            result.reply,
            result.source,
            result.responder,
            state ? JSON.stringify(state) : null,
            new Date().toISOString(),
            job.id,
          )
        remember(
          job.id,
          'recommendation_ready',
          (model.route !== result.route || model.responder !== result.responder
            ? result.source + ' предложил «' + model.route + '». После проверки полей выбран маршрут «' + result.route + '». '
            : result.source + ' предложил маршрут «' + result.route + '». ') + result.reply,
          job.analysisNumber,
        )
        const auto = settings().autoDispatch
        if (auto && result.responder === 'applicant') {
          const db = getDb()
          const target = db
            .prepare(
              "UPDATE tickets SET status='requested_info',currentQuestion=?,route=NULL WHERE id=? RETURNING author,clinic",
            )
            .get(result.reply, job.id)!
          const recipient = requireActor(String(target.author)).name + ' (' + target.clinic + ')'
          remember(
            job.id,
            'question_sent',
            result.source + ' направил вопрос автору ' + recipient + ': ' + result.reply,
            null,
            null,
            { speaker: 'agent', text: result.reply },
          )
          remember(job.id, 'author_wait', 'Ожидается ответ автора: ' + recipient + '.')
          return
        }
        if (auto && result.responder === 'service') {
          getDb()
            .prepare("UPDATE tickets SET status='queued',route=?,currentQuestion=NULL WHERE id=?")
            .run(result.route, job.id)
          remember(
            job.id,
            'route_confirmed',
            'Автодиспетчер назначил службу «' + result.route + '». ' + result.reason,
          )
          remember(
            job.id,
            'delivery_wait',
            'Заявка ожидает отправки в очередь службы «' + result.route + '».',
          )
          return
        }
        if (result.responder === 'applicant') {
          remember(
            job.id,
            'dispatcher_question_wait',
            'Автодиспетчер выключен. Диспетчеру предстоит проверить вопрос автору. ' +
              result.reason,
          )
        } else {
          remember(
            job.id,
            'dispatcher_route_wait',
            (auto
              ? 'Агент запросил ручную проверку. '
              : 'Автодиспетчер выключен. Требуется решение диспетчера. ') + result.reason,
            null, null, auto && result.responder === 'dispatcher'
              ? {speaker:'agent', text:'Передаю заявку диспетчеру. ' + result.reason}
              : undefined,
          )
        }
      })
      if (proposed && process.env.KNOWLEDGE_URL) await flushProposal()
      return
    }
    const url = new URL('/tasks', process.env.QUEUE_URL || 'http://127.0.0.1:8765')
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(httpTimeout),
      headers: {
        'Content-Type': 'application/json',
        'X-Queue-Key': process.env.QUEUE_KEY || 'demo-queue-key',
      },
      body: JSON.stringify({
        ticket_id: job.id,
        clinic: job.clinic,
        text: job.text,
        route: job.route,
      }),
    })
    if (response.status !== 200 && response.status !== 201) {
      await response.body?.cancel()
      throw new Error('Очередь вернула HTTP ' + response.status)
    }
    const receipt = (await response.json()) as { ticket_id?: string }
    if (receipt.ticket_id !== job.id) throw new Error('Получена квитанция с другим номером заявки')
    withLease(job, () => {
      getDb()
        .prepare(
          `UPDATE tickets SET status='delivered',leaseUntil=0,leaseToken=NULL,dueAt=0,
                      lastError=NULL,updatedAt=? WHERE id=?`,
        )
        .run(new Date().toISOString(), job.id)
      remember(
        job.id,
        'delivered',
        'Очередь подтвердила приём. Попытка №' + job.attempts + '.',
        job.attempts,
      )
      remember(
        job.id,
        'service_wait',
        'Заявка доступна сотрудникам службы «' + job.route + '» и ожидает принятия в работу.',
      )
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Ошибка обработки'
    const message = reason === 'fetch failed' ? 'Нет подтверждения от очереди' : reason
    withLease(job, () => {
      const db = getDb()
      const analysis = job.status === 'registered'
      const base = analysis && !fixture ? 5000 : retryBase
      const tries = analysis ? job.analysisAttempts : job.attempts
      const delay = Math.min(
        analysis ? 300000 : 60000,
        base * 2 ** Math.min(10, Math.max(0, tries - 1)),
      )
      const dueAt = Date.now() + delay
      const nextAttemptAt = new Date(dueAt).toISOString()
      db.prepare(
        `UPDATE tickets SET leaseUntil=0,leaseToken=NULL,dueAt=?,lastError=?,updatedAt=? WHERE id=?`,
      ).run(dueAt, message, new Date().toISOString(), job.id)
      const number = analysis ? job.analysisNumber : job.attempts
      remember(
        job.id,
        analysis ? 'analysis_retry' : 'delivery_retry',
        'Попытка №' + number + ': ' + message + '. Повтор запланирован.',
        number,
        nextAttemptAt,
      )
    })
  }
}
