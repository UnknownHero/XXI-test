export class ServiceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code }
}
export const credentialError = () => new ServiceError(503, 'AUTH_UNAVAILABLE', 'Откройте страницу подключения Pi и войдите в ChatGPT.')
// Pi can expose the upstream error as an HTTP status, Responses event code,
// or SDK error message. Only static categories leave this process.
export function providerFailure({http, code, message, stopReason} = {}) {
  const hint = [code, message].filter(x => typeof x === 'string').join(' ').slice(0,1600)
  if (http === 401 || (!http && /\b401\b/i.test(hint)) ||
      /unauthori[sz]ed|invalid[_ ]token|token[_ ](expired|invalidated)|session_invalidated/i.test(hint)) return credentialError()
  if (http === 403 || /permission_denied|access_denied|forbidden|not allowed to use this model/i.test(hint))
    return new ServiceError(403,'MODEL_ACCESS_DENIED','Провайдер ограничил доступ к модели для этого подключения.')
  if (http === 429 || /rate[_ -]?limit|usage[_ -]limit|insufficient_quota|too many requests/i.test(hint))
    return new ServiceError(429,'PROVIDER_RATE_LIMIT','OpenAI сообщил о лимите запросов или подписки. Повторите позже.')
  if (http === 408 || http === 504 || /timed? out|timeout/i.test(hint))
    return new ServiceError(504,'MODEL_TIMEOUT','Истекло время ожидания модели.')
  if (http >= 500 || /server[_ -]error|service[_ -]unavailable|overloaded|high demand|bad gateway/i.test(hint))
    return new ServiceError(503,'PROVIDER_UNAVAILABLE','На стороне OpenAI произошёл временный сбой. Повторите запрос.')
  if (stopReason === 'length' || /max_output_tokens|context_length_exceeded/i.test(hint))
    return new ServiceError(502,'MODEL_OUTPUT_LIMIT','Провайдер остановил ответ по ограничению длины.')
  if (/content_filter|safety_identifier_blocked/i.test(hint))
    return new ServiceError(422,'MODEL_RESPONSE_FILTERED','Провайдер остановил обработку сообщения по правилам фильтрации.')
  if (/fetch failed|stream (ended|closed)|stream disconnected|econn(reset|refused)|socket|connection reset|network error|terminated/i.test(hint))
    return new ServiceError(502,'PROVIDER_CONNECTION_LOST','Соединение с моделью прервалось. Повторите запрос.')
  if (http === 400 || http === 404 || http === 422 || /invalid_request_error|unsupported_parameter|model_not_found/i.test(hint))
    return new ServiceError(502,'PROVIDER_REJECTED_REQUEST','Провайдер отклонил запрос агента. Проверьте конфигурацию модели.')
  return new ServiceError(502,'PI_UPSTREAM','Pi не получил завершённый ответ модели.')
}
const badInput = () => new ServiceError(400, 'INVALID_INPUT', 'Неверный формат или размер входных данных.')
const badOutput = () => new ServiceError(502, 'INVALID_MODEL_OUTPUT', 'Модель вернула ответ вне ожидаемой схемы.')
const unsafeControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u
function isText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !unsafeControl.test(value)
}
function object(value) { return value && typeof value === 'object' && !Array.isArray(value) }
const only = (obj, keys) => object(obj) && Object.keys(obj).every(k => keys.includes(k))

const cardFields = (fields) => Array.isArray(fields) && fields.length > 0 && fields.length <= 12 &&
  fields.every(s=>isText(s,100) && !/[\r\n\t]/u.test(s)) && new Set(fields).size===fields.length
const specTypes = ['text','textarea','number','date','select','multiselect']
const validSpecs = (specs,fields) => specs === undefined || (Array.isArray(specs) && specs.length===fields.length &&
  specs.every((s,i)=>only(s,['label','type','options','min','max','required','integer']) && s.label===fields[i] &&
    specTypes.includes(s.type) && (s.required===undefined||typeof s.required==='boolean') &&
    (s.integer===undefined||typeof s.integer==='boolean') && [s.min,s.max].every(n=>n===undefined||Number.isFinite(n)) &&
    (s.options===undefined || (Array.isArray(s.options) && s.options.length<=40 && s.options.every(x=>isText(x,100))))))
function fieldMap(v,fields,errors=false) {
  return object(v) && Object.keys(v).length<=12 && Object.entries(v).every(([k,x])=>
    !['__proto__','prototype','constructor'].includes(k) && (!fields || fields.includes(k)) &&
    (errors ? isText(x,400) : isText(x,1500)||Number.isFinite(x)||(Array.isArray(x)&&x.length<=40&&x.every(a=>isText(a,100)))))
}
function modelFields(answer,card) {
  const absentOrEmpty = v => v === undefined || (object(v) && Object.keys(v).length === 0)
  if (!card && absentOrEmpty(answer.fieldAnswers) && absentOrEmpty(answer.fieldErrors)) return {}
  if (!card?.fieldSpecs?.length && answer.fieldAnswers===undefined && answer.fieldErrors===undefined) return {}
  if (!fieldMap(answer.fieldAnswers,card?.fields??[]) || !fieldMap(answer.fieldErrors,card?.fields??[],true)) throw badOutput()
  return {fieldAnswers:answer.fieldAnswers,fieldErrors:answer.fieldErrors}
}
const cardData = c => object(c) && isText(c.title,100) && isText(c.description,600) &&
  !/[\r\n\t]/u.test(c.title + c.description) && cardFields(c.fields) && validSpecs(c.fieldSpecs,c.fields)
const validProposal = proposal => only(proposal,['title','description','fields','fieldSpecs']) && cardData(proposal)
const validKnowledge = k => only(k,['cards','selectedId','ownProposal','previousAnswers','previousErrors']) &&
  (k.previousAnswers===undefined||fieldMap(k.previousAnswers,null)) && (k.previousErrors===undefined||fieldMap(k.previousErrors,null,true)) && (k.ownProposal==null || (only(k.ownProposal,['title','description','fields','fieldSpecs']) && cardData(k.ownProposal))) && Array.isArray(k.cards) && k.cards.length<=20 &&
  k.cards.every(c=>only(c,['id','title','description','fields','fieldSpecs']) && isText(c.id,81) && cardData(c)) &&
  (k.selectedId===null || k.cards.some(c=>c.id===k.selectedId))

export function checkInput(kind, value) {
  if (kind === 'route') {
    const template = value?.template
    if (!only(value, ['text','template','knowledge','lastQuestion','dispatcherInstruction']) || !isText(value.text, 8000) ||
        (value.knowledge !== undefined && !validKnowledge(value.knowledge)) ||
        (value.dispatcherInstruction !== undefined && !isText(value.dispatcherInstruction,4000)) ||
        (value.lastQuestion !== undefined && !isText(value.lastQuestion,2000)) ||
        (template !== undefined && (!only(template,['title','fields','missingFields']) || !isText(template.title,100) ||
          !cardFields(template.fields) || !Array.isArray(template.missingFields) ||
          template.missingFields.length>template.fields.length || !template.missingFields.every(f=>template.fields.includes(f))))) throw badInput()
    return { text: value.text.trim(), ...(value.dispatcherInstruction ? {dispatcherInstruction:value.dispatcherInstruction.trim()}: {}), ...(template ? {template}: {}), ...(value.knowledge ? {knowledge:value.knowledge}: {}), ...(value.lastQuestion ? {lastQuestion:value.lastQuestion}: {}) }
  }
  if (!only(value, ['clinic','messages','previousDraft','knowledge']) || (value.knowledge!==undefined && !validKnowledge(value.knowledge)) || !isText(value.clinic, 100) ||
      !Array.isArray(value.messages) || !value.messages.length || value.messages.length > 24 ||
      (value.previousDraft != null && !isText(value.previousDraft, 4000))) throw badInput()
  let total = 0
  for (const msg of value.messages) {
    if (!only(msg, ['role','text']) || !['assistant','user'].includes(msg.role) || !isText(msg.text, 4000)) throw badInput()
    total += msg.text.length
  }
  if (total > 24000 || value.messages.at(-1).role !== 'user') throw badInput()
  return { clinic: value.clinic.trim(), messages: value.messages, previousDraft: value.previousDraft ?? null,...(value.knowledge ? {knowledge:value.knowledge}: {}) }
}
export function checkOutput(kind, text, knowledge, previousTemplate) {
  if (!isText(text, 10000)) throw badOutput()
  let answer
  const trimmed = text.trim()
  const fenced = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\x60{3}$/iu.exec(trimmed)
  try { answer = JSON.parse(fenced ? fenced[1] : trimmed) } catch { throw badOutput() }
  if (kind === 'route') {
    if (!only(answer,['route','responder','reply','needsReview','reason','templateId','proposal','fieldAnswers','fieldErrors']) || !['ИТ','Эксплуатация','Уточнение'].includes(answer.route) ||
        !isText(answer.reply,2000) || !isText(answer.reason,400) ||
        !['applicant','dispatcher','service'].includes(answer.responder) ||
        answer.needsReview !== (answer.responder !== 'service') ||
        (answer.responder === 'applicant' && answer.route !== 'Уточнение') ||
        (answer.responder === 'service' && answer.route === 'Уточнение')) throw badOutput()
    const card = knowledge?.cards.find(c=>c.id===answer.templateId)
    const proposal = answer.proposal
    if (proposal != null && (!validProposal(proposal) || !proposal.fieldSpecs?.length || answer.templateId != null)) throw badOutput()
    if (((knowledge?.selectedId || previousTemplate) && !knowledge?.ownProposal && answer.templateId===undefined) ||
        (answer.templateId!=null&&!card)) throw badOutput()
    const own = knowledge?.ownProposal && (answer.fieldAnswers !== undefined || answer.fieldErrors !== undefined)
      ? knowledge.ownProposal : null
    return {...modelFields(answer,card ?? proposal ?? own),...(proposal ? {proposal} : {}),...(answer.templateId!==undefined?{templateId:answer.templateId}:{}),route:answer.route,responder:answer.responder,reply:answer.reply.trim(),needsReview:answer.needsReview,reason:answer.reason.trim()}
  }
  if (!only(answer,['reply','draft','title','templateId','missingFields','proposal','fieldAnswers','fieldErrors']) || !isText(answer.reply,2000) || !isText(answer.title,100) ||
      (answer.draft !== null && !isText(answer.draft,4000))) throw badOutput()
  const result = {reply:answer.reply.trim(),draft:answer.draft?.trim() ?? null,title:answer.title.trim()}
  if (knowledge || answer.templateId!==undefined || answer.proposal!==undefined || answer.missingFields!==undefined) {
    const card = knowledge?.cards.find(c=>c.id===answer.templateId)
    if (answer.proposal!==null && !validProposal(answer.proposal)) throw badOutput()
    const fields = card?.fields ?? answer.proposal?.fields ?? []
    if ((answer.templateId!==null && !card) || (card && answer.proposal) || !Array.isArray(answer.missingFields) ||
        answer.missingFields.length>12 || new Set(answer.missingFields).size!==answer.missingFields.length ||
        !answer.missingFields.every(f=>fields.includes(f))) throw badOutput()
    Object.assign(result,modelFields(answer,card??answer.proposal))
    result.templateId = answer.templateId
    result.missingFields = answer.missingFields
    result.proposal = answer.proposal
    if (answer.missingFields.length) result.draft = null
  }
  return result
}

export function measuredUsage(raw) {
  const count = n => Number.isSafeInteger(n) && n >= 0
  if (!raw || !count(raw.input_tokens) || !count(raw.output_tokens)) return null
  const cacheRead = raw.input_tokens_details?.cached_tokens ?? 0
  const cacheWrite = raw.input_tokens_details?.cache_write_tokens ?? 0
  const totalTokens = raw.total_tokens ?? (raw.input_tokens + raw.output_tokens)
  if (![cacheRead,cacheWrite,totalTokens].every(count) || cacheRead + cacheWrite > raw.input_tokens) return null
  return {input:raw.input_tokens-cacheRead-cacheWrite,output:raw.output_tokens,cacheRead,cacheWrite,totalTokens}
}

// Each correction is its own model turn, including an unsuccessful correction.
// The diagnostic stream contains measurements and categorical outcomes only.
export async function validatedReply(kind, input, turn) {
  let prompt = JSON.stringify(input)
  const turns = []
  for (let number = 1; number <= 2; number++) {
    let result
    try { result = await turn(prompt) }
    catch (cause) {
      const error = cause instanceof ServiceError ? cause : new ServiceError(502,'PI_UPSTREAM','Pi не завершил запрос.')
      error.turns = cause?.turnMeta ? [...turns,{...cause.turnMeta,number,outcome:'error'}] : [...turns]
      throw error
    }
    const {meta,text} = result
    try {
      const answer = checkOutput(kind,text,input.knowledge,input.template)
      turns.push({...meta,number,outcome:'accepted'})
      let requestUsage = null
      if (turns.every(t => t.usage != null)) {
        requestUsage = {}
        for (const t of turns) for (const [k,v] of Object.entries(t.usage)) requestUsage[k] = (requestUsage[k] ?? 0) + v
      }
      // Public health metadata is shared. Only the case-scoped turns contain conversation text.
      const { trace, ...publicMeta } = meta
      const verified = {...publicMeta,modelTurns:number,requestUsage}
      return {...answer,...verified,meta:verified,turns}
    } catch (error) {
      turns.push({...meta,number,outcome:'invalid_format'})
      if (!(error instanceof ServiceError) || error.code !== 'INVALID_MODEL_OUTPUT' || number === 2) {
        error.turns = turns
        throw error
      }
      const schema = kind === 'route' ? '{"route":"ИТ|Эксплуатация|Уточнение","responder":"applicant|dispatcher|service","reply":"вопрос автору или действие для выбранного участника","needsReview":true для applicant/dispatcher, false для service,"reason":"краткое основание"}' :
        '{"reply":"текст","draft":null или "текст","title":"конкретный заголовок"}'
      const extended = kind === 'chat' && input.knowledge
        ? ' Также обязательны templateId (ID из knowledge.cards или null), missingFields (массив точных названий полей), proposal (null или {title,description,fields,fieldSpecs}).'
        : kind === 'route' ? ' Для новой закупки без подходящей карточки добавь proposal с title, description, fields и соответствующими fieldSpecs. При новой или собственной форме templateId=null, fieldAnswers и fieldErrors — JSON-объекты.' : ''
      prompt = 'Исправь формат предыдущего ответа на исходную задачу. Верни один JSON-объект по заданной схеме ' + schema + '.' + extended + (input.knowledge?.cards.some(c=>c.fieldSpecs?.length)?' При типизированной карточке нужны templateId, fieldAnswers (значения по названиям полей) и fieldErrors (явно ошибочные значения и причины).':'') + ' Обязательны все поля. Сохрани исходные факты.'
    }
  }
}
