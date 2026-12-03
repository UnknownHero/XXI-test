import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ModelRuntime, createAgentSession, createExtensionRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { validatedReply, measuredUsage, providerFailure, ServiceError } from './contract.mjs'
import { visibleRequest } from './request-trace.mjs'
import { prompts } from './prompts.mjs'
import { createDeviceAuth } from './device-auth.mjs'

const provider = 'openai-codex'
export const identity = {
  provider,
  model: (process.env.PI_MODEL || 'gpt-6-luna').replace(/^openai-codex\//u, ''),
  thinking: process.env.PI_THINKING || 'medium'
}
const cwd = await mkdtemp(join(tmpdir(), 'clinic-pi-'))
const runtime = await ModelRuntime.create({
  // An explicit path prevents Pi from using the machine user's profile. Both
  // device login and inference use the same SDK-managed, writeable AuthStorage.
  authPath: process.env.PI_AUTH_PATH || '/run/pi-auth/auth.json',
  modelsPath: null, allowModelNetwork: false, refreshOnCreate: false
})
export const deviceAuth = createDeviceAuth({runtime})
export const readCredential = deviceAuth.ready
const model = runtime.getPhysicalModel(provider, identity.model)
if (!model || model.provider !== provider || model.api !== 'openai-codex-responses') throw new Error('Configured Pi model is unavailable.')
if (!['off','minimal','low','medium','high','xhigh'].includes(identity.thinking)) throw new Error('Unsupported Pi thinking level.')

function resources(prompt) {
  const extensions = {extensions:[], errors:[], runtime:createExtensionRuntime()}
  return {
    getExtensions: () => extensions,
    getSkills: () => ({skills:[], diagnostics:[]}), getPrompts: () => ({prompts:[], diagnostics:[]}),
    getThemes: () => ({themes:[], diagnostics:[]}), getAgentsFiles: () => ({agentsFiles:[]}),
    getSystemPrompt: () => prompt, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources() {}, async reload() {}
  }
}
// Some transports expose usage only on Pi's final message. Pi initializes
// counters to zero before streaming, so only a positive observed total can
// serve as evidence here. An explicit provider report of zero is kept above.
function finalUsage(msg) {
  const keys=['input','output','cacheRead','cacheWrite','totalTokens']
  const u=msg?.usage
  if (!u || u.totalTokens<=0 || !keys.every(key=>Number.isSafeInteger(u[key]) && u[key]>=0)) return null
  return Object.fromEntries(keys.map(key=>[key,u[key]]))
}
function metadata(msg, upstreamModel, measured) {
  const mismatch = () => new ServiceError(502,'PI_MODEL_MISMATCH','Pi вернул другой идентификатор модели или режима рассуждения.')
  if (msg.provider !== provider || msg.model !== identity.model || msg.api !== model.api ||
      msg.thinkingLevel !== identity.thinking) throw mismatch()
  const upstream = upstreamModel ?? msg.responseModel
  if (upstream && upstream !== identity.model) {
    const suffix = upstream.startsWith(identity.model + '-') ? upstream.slice(identity.model.length + 1) : ''
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(suffix)) throw mismatch()
  }
  return {
    source: 'pi', provider: msg.provider, model: msg.model, thinking: msg.thinkingLevel,
    providerThinking: msg.providerThinkingLevel ?? null, responseModel: upstream ?? null,
    api: msg.api, ...measured, receipt: msg.responseId ? createHash('sha256').update(msg.responseId).digest('hex').slice(0,20) : null
  }
}
export async function infer(kind, input, signal) {
  await readCredential()
  signal.throwIfAborted()
  const {session, modelFallbackMessage} = await createAgentSession({
    cwd, agentDir: cwd, model, modelRuntime: runtime, thinkingLevel: identity.thinking, tools: [], noTools:'all',
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager: SettingsManager.inMemory({ compaction:{enabled:false}, retry:{enabled:false}, cacheWarming:'off', transport:'sse' }),
    resourceLoader: resources(prompts[kind])
  })
  // Pi 1.7 exposes the full Responses event here. Keep only the backend's model ID.
  // AssistantMessage.model separately records which catalog model Pi used.
  let upstreamModel = null
  let usage = null
  let upstreamHttp = null
  let failureCode = null
  let wire = null
  session.agent.onPayload = body => { wire = visibleRequest(body) }
  session.agent.onResponse = ({status}) => { upstreamHttp = status }
  session.agent.onProviderStreamEvent = event => {
    if (['error','response.failed','response.incomplete'].includes(event.type)) {
      failureCode = event.response?.error?.code ?? event.error?.code ?? event.code ?? event.response?.incomplete_details?.reason
    }
    if (event.response?.usage) usage = measuredUsage(event.response.usage) ?? usage
    if (['response.created','response.completed','response.done'].includes(event.type) &&
        typeof event.response?.model === 'string') upstreamModel = event.response.model
  }
  const abort = () => { void session.abort().catch(() => {}) }
  signal.addEventListener('abort', abort, {once:true})
  try {
    signal.throwIfAborted()
    if (modelFallbackMessage || session.model?.id !== identity.model || session.thinkingLevel !== identity.thinking ||
        session.getActiveToolNames().length) throw new ServiceError(500,'PI_CONFIG','Не удалось подтвердить конфигурацию Pi.')
    return await validatedReply(kind, input, async prompt => {
      signal.throwIfAborted()
      upstreamModel = null
      usage = null
      upstreamHttp = null
      failureCode = null
      wire = null
      let replyText = null
      const started = performance.now()
      const measurement = () => ({usage,noTools:true,durationMs:Math.round(performance.now()-started),
        trace:{request:wire,reply:replyText,http:upstreamHttp}})
      try {
        await session.prompt(prompt, {expandPromptTemplates:false})
        signal.throwIfAborted()
        const msg = session.messages.at(-1)
        if (msg?.role==='assistant') {
          usage ??= finalUsage(msg)
          replyText = msg.content.filter(part => part.type === 'text').map(part => part.text).join('') || null
        }
        if (msg?.role !== 'assistant' || msg.stopReason !== 'stop' || msg.content.some(part => part.type === 'toolCall')) {
          throw providerFailure({http:upstreamHttp,code:failureCode,message:msg?.errorMessage,stopReason:msg?.stopReason})
        }
        return {
          meta: metadata(msg, upstreamModel, measurement()),
          text: replyText
        }
      } catch (cause) {
        const error = cause instanceof ServiceError ? cause : providerFailure({http:upstreamHttp,code:failureCode,message:cause?.message})
        if (error.code === 'AUTH_UNAVAILABLE') deviceAuth.rejectAccess()
        error.turnMeta = {...identity,source:'pi',...measurement()}
        throw error
      }
    })
  } finally {
    signal.removeEventListener('abort', abort)
    session.dispose()
  }
}
