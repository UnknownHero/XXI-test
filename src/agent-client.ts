import { normalizeFieldSpecs } from './field-schema'
import type { KnowledgeContext, KnowledgeInput } from './knowledge-client'
import type { SubmittedTemplate } from './engine/routing'
import { readRecipient } from './domain/dispatch.ts'
import { beginCall, finishCall, settings, type Context } from './engine/telemetry'

export const agentTimeout = 90_000
export function agentInfo() {
  const mode = process.env.AGENT_MODE === 'fixture' ? 'fixture' : 'pi'
  const model = process.env.PI_MODEL || 'gpt-6-luna'
  const thinking = process.env.PI_THINKING || 'medium'
  return {
    mode,
    model,
    thinking,
    label: mode === 'fixture' ? 'Локальный имитатор' : 'Pi · ' + model + ' · ' + thinking,
  } as const
}

export class AgentError extends Error {}
const faultMessages: Record<string, string> = {
  OVERLOADED: 'Оба сеанса Pi заняты. Повторите запрос немного позже.',
  AUTH_UNAVAILABLE:
    'Pi требуется вход в ChatGPT. Владелец стенда может подключить подписку на странице «Подключение Pi».',
  INVALID_MODEL_OUTPUT: 'Pi не смог подготовить ответ в нужном формате. Повторите запрос.',
  PI_MODEL_MISMATCH: 'Модель не соответствует настройкам агента.',
  MODEL_TIMEOUT: 'Превышено время ожидания модели.',
  PROVIDER_RATE_LIMIT: 'OpenAI сообщил о лимите запросов или подписки. Повторите позже.',
  PROVIDER_UNAVAILABLE: 'На стороне OpenAI произошёл временный сбой. Повторите запрос.',
  PROVIDER_CONNECTION_LOST: 'Соединение с моделью прервалось. Повторите запрос.',
  PROVIDER_REJECTED_REQUEST: 'OpenAI отклонил запрос агента. Проверьте конфигурацию модели.',
  MODEL_OUTPUT_LIMIT: 'Провайдер остановил ответ по ограничению длины.',
  MODEL_RESPONSE_FILTERED: 'Провайдер остановил обработку сообщения по правилам фильтрации.',
  PI_UPSTREAM: 'Провайдер не завершил ответ Pi. Повторите запрос.',
  MODEL_ACCESS_DENIED:
    'OpenAI ограничил доступ к выбранной модели. Владелец может проверить разрешения аккаунта.',
  INVALID_INPUT: 'Pi не принял формат сообщения.',
}
async function ask<T>(
  kind: 'route' | 'chat',
  payload: object,
  context: Context,
  signal: AbortSignal | undefined,
  read: (value: Record<string, unknown>) => { result: T; decision: string },
): Promise<T> {
  const config = agentInfo()
  if (!settings().agentEnabled) throw new AgentError('Агент выключен в настройках.')
  const id = beginCall(kind, context, config.model, config.thinking)
  const start = performance.now()
  let turns: unknown
  let code = 'AGENT_UNAVAILABLE'
  try {
    const key = process.env.AGENT_KEY
    if (!key) throw new AgentError('Для связи с Pi требуется ключ внутреннего сервиса.')
    const timeout = AbortSignal.timeout(agentTimeout)
    const response = await fetch(
      new URL('/' + kind, process.env.AGENT_URL || 'http://127.0.0.1:8787'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Agent-Key': key },
        redirect: 'error',
        body: JSON.stringify(payload),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      },
    ).catch(() => {
      throw new AgentError('Нет ответа от Pi. Запрос можно повторить.')
    })
    const value = await response.json().catch(() => ({}))
    turns = value?.turns
    if (!response.ok) {
      code =
        typeof value?.code === 'string' && Object.hasOwn(faultMessages, value.code)
          ? value.code
          : 'HTTP_' + response.status
      throw new AgentError(
        'Pi вернул HTTP ' +
          response.status +
          '. ' +
          (faultMessages[code] || 'Проверьте доступность агентного сервиса.'),
      )
    }
    code = 'PI_MODEL_MISMATCH'
    if (
      value?.provider !== 'openai-codex' ||
      value.model !== config.model ||
      value.thinking !== config.thinking
    )
      throw new AgentError('Получен ответ другой модели или уровня рассуждения.')
    code = 'INVALID_MODEL_OUTPUT'
    if (typeof value.reply !== 'string' || !value.reply.trim())
      throw new AgentError('Pi вернул пустой ответ.')
    const { result, decision } = read(value)
    finishCall(id, 'success', turns, performance.now() - start, decision, null)
    return result
  } catch (error) {
    finishCall(id, 'error', turns, performance.now() - start, null, code)
    throw error
  }
}
function modelObservations(v: Record<string,unknown>, form?: KnowledgeInput | null) {
  const values = v.fieldAnswers, errors = v.fieldErrors
  const absentOrEmpty = (x:unknown) => x===undefined || (x!==null && typeof x==='object' && !Array.isArray(x) && Object.keys(x).length===0)
  if (!form && absentOrEmpty(values) && absentOrEmpty(errors)) return {}
  if (values === undefined && errors === undefined && !form?.fieldSpecs?.length) return {}
  const map = (x:unknown): x is Record<string,unknown> => !!x && typeof x==='object' && !Array.isArray(x) &&
    Object.keys(x).length<=12 && Object.keys(x).every(k=>form?.fields.includes(k))
  if (!map(values) || !map(errors) || !Object.values(errors).every(m=>typeof m==='string' && m.length<=400) ||
      !Object.values(values).every(v=>typeof v==='string' || typeof v==='number' && Number.isFinite(v) ||
        Array.isArray(v) && v.every(x=>typeof x==='string'))) throw new AgentError('Pi вернул неподходящие значения полей заявки.')
  return {fieldAnswers:values, fieldErrors:errors as Record<string,string>}
}
function readProposal(value: unknown): KnowledgeInput | null {
  if (value == null) return null
  const p = value as Partial<KnowledgeInput>
  if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 100 ||
      typeof p.description !== 'string' || !p.description.trim() || p.description.length > 600 ||
      !Array.isArray(p.fields) || !p.fields.length || p.fields.length > 12 ||
      !p.fields.every(f => typeof f === 'string' && f.trim() && f.length <= 100) ||
      new Set(p.fields).size !== p.fields.length) throw new AgentError('Pi вернул неподходящее предложение для базы знаний.')
  return { title:p.title, description:p.description, fields:p.fields,
    ...(p.fieldSpecs ? {fieldSpecs:normalizeFieldSpecs(p.fields,p.fieldSpecs)} : {}) }
}

export async function classify(
  text: string,
  context: Context = {},
  options: {
    template?: SubmittedTemplate
    knowledge?: KnowledgeContext
    lastQuestion?: string
    dispatcherInstruction?: string
  } = {},
) {
  return ask('route', { text, ...options }, context, undefined, (value) => {
    const recipient = readRecipient(value.route, value.responder)
    if (
      !recipient ||
      value.needsReview !== (recipient.responder !== 'service') ||
      typeof value.reason !== 'string' ||
      !value.reason.trim() ||
      value.reason.length > 400 ||
      typeof value.reply !== 'string' ||
      !value.reply.trim() ||
      value.reply.length > 2000
    )
      throw new AgentError('Pi вернул неполную или противоречивую рекомендацию.')
    const selected = options.knowledge?.cards.find((c) => c.id === value.templateId)
    const proposal = readProposal(value.proposal)
    if (proposal && (selected || !proposal.fieldSpecs?.length))
      throw new AgentError('Pi предложил неподходящую форму заявки.')
    if (
      (value.templateId != null && !selected) ||
      ((options.knowledge?.selectedId || options.template) &&
        !options.knowledge?.ownProposal &&
        value.templateId === undefined)
    )
      throw new AgentError('Pi не указал корректный выбранный шаблон.')
    const own =
      value.fieldAnswers !== undefined || value.fieldErrors !== undefined
        ? options.knowledge?.ownProposal
        : null
    const audience = {
      applicant: 'вопрос автору',
      dispatcher: 'решение диспетчера',
      service: 'назначение службе',
    }
    return {
      result: {
        ...modelObservations(value, selected ?? proposal ?? own),
        proposal,
        templateId: selected?.id,
        ...recipient,
        reply: value.reply.trim(),
        source: agentInfo().label,
        needsReview: recipient.responder !== 'service',
        reason: value.reason.trim(),
      },
      decision: 'Предложено: ' + recipient.route + ' · ' + audience[recipient.responder],
    }
  })
}
export async function composeChat(
  clinic: string,
  messages: { role: 'assistant' | 'user'; text: string }[],
  signal?: AbortSignal,
  context: Context = {},
  knowledge?: KnowledgeContext,
) {
  return ask('chat', { clinic, messages, knowledge }, context, signal, (value) => {
    if (
      (value.draft !== null &&
        (typeof value.draft !== 'string' || !value.draft.trim() || value.draft.length > 4000)) ||
      typeof value.title !== 'string' ||
      !value.title.trim() ||
      value.title.length > 100
    )
      throw new AgentError('Pi вернул неподходящий черновик или заголовок.')
    const chosen = knowledge?.cards.find(c=>c.id===value.templateId)
    const missing = value.missingFields
    const proposal = readProposal(value.proposal)
    const form = chosen ?? proposal
    if (knowledge && ((value.templateId!==null && !chosen) || (chosen && proposal) ||
        !Array.isArray(missing) || !missing.every(f=>typeof f==='string' && form?.fields.includes(f)))) {
      throw new AgentError('Pi вернул неизвестный шаблон или поле.')
    }
    return {
      result: {
        ...modelObservations(value,form),
        template: form ? {
          id:chosen?.id ?? 'proposal:'+form.title,
          title:form.title, description:form.description, fields:form.fields, fieldSpecs:form.fieldSpecs, missingFields:missing as string[],
          status:chosen ? 'verified' as const : 'proposed' as const,
        } : null,
        proposal,
        reply: String(value.reply),
        draft: value.draft as string | null,
        model: agentInfo().label,
        title: value.title.trim(),
      },
      decision: value.draft ? 'Черновик готов к подтверждению' : 'Запрошено уточнение',
    }
  })
}
