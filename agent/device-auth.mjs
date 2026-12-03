import { credentialError } from './contract.mjs'

const provider = 'openai-codex'
const verificationPage = 'https://auth.openai.com/codex/device'

// SDK exceptions may contain the provider response or credential. Only the state
// is public. Read the error locally to distinguish refusal, expiration and outage.
function failureState(error) {
  const message = error instanceof Error ? error.message : ''
  if (/access_denied|authorization_denied|authorization_declined|user.*denied|user.*declined/i.test(message)) return 'denied'
  if (/expired|timed? out|invalid_grant|refresh_token_(reused|invalidated)|session_invalidated/i.test(message)) return 'expired'
  return 'error'
}

export function createDeviceAuth({runtime, now = Date.now}) {
  let lastState = 'disconnected'
  let rejectedCredential = false
  let pending = null
  let starting = null
  let checking = null
  let closing = false

  async function storedState() {
    if (rejectedCredential) return 'expired'
    try {
      const entries = await runtime.listCredentials()
      if (!entries.some(entry => entry.providerId === provider && entry.type === 'oauth')) return 'disconnected'
      // The SDK refreshes under the AuthStorage lock and commits a rotated refresh
      // token before returning. This method intentionally discards the access token.
      const resolved = await runtime.getAuth(provider)
      return resolved?.auth?.apiKey ? 'connected' : 'expired'
    } catch (error) {
      return failureState(error)
    }
  }
  function check() {
    checking ??= storedState().finally(() => { checking = null })
    return checking
  }
  function pendingStatus() {
    if (pending.timedOut || (pending.expires && now() >= pending.expires)) {
      pending.timedOut = true
      pending.abort.abort()
      return {state:'expired'}
    }
    return {...pending.public}
  }
  async function status() {
    if (pending) return pendingStatus()
    const state = await check()
    if (pending) return pendingStatus()
    if (state !== 'connected' && ['expired','denied','error'].includes(lastState)) return {state:lastState}
    return {state}
  }

  function begin() {
    const abort = new AbortController()
    const flow = {abort, public:{state:'pending'}, expires:0, timedOut:false, task:null}
    pending = flow
    let issued
    const eventOrEnd = new Promise(resolve => { issued = resolve })
    // Bound a hung user-code request as well as a never-ending token poll.
    function expire() { flow.timedOut = true; abort.abort() }
    let deadline = setTimeout(expire, 30_000)
    const interaction = {
      signal:abort.signal,
      async prompt(request) {
        if (request.type === 'select' && request.options?.some(option => option.id === 'device_code')) return 'device_code'
        throw new Error('Unsupported device-flow prompt')
      },
      notify(event) {
        if (event.type !== 'device_code') return
        if (event.verificationUri !== verificationPage || typeof event.userCode !== 'string' ||
            !/^[A-Z0-9][A-Z0-9-]{2,30}[A-Z0-9]$/i.test(event.userCode)) throw new Error('Invalid device-code event')
        const seconds = Number(event.expiresInSeconds)
        if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 900) throw new Error('Invalid device-code validity')
        flow.expires = now() + seconds * 1000
        flow.public = {
          state:'pending', userCode:event.userCode, verificationUrl:verificationPage,
          expiresAt:new Date(flow.expires).toISOString()
        }
        clearTimeout(deadline)
        deadline = setTimeout(expire, seconds * 1000)
        issued()
      }
    }
    flow.task = (async () => {
      try {
        await runtime.login(provider, 'oauth', interaction)
        await runtime.settleCredentialWrites()
        rejectedCredential = false
        lastState = await storedState()
      } catch (error) {
        lastState = flow.timedOut ? 'expired' : failureState(error)
      } finally {
        clearTimeout(deadline)
        if (pending === flow) pending = null
        issued()
      }
    })()
    // Web requests can return pending while OpenAI is still issuing the code.
    // The SDK continues polling on the server when this HTTP request ends.
    return new Promise(resolve => {
      const timer = setTimeout(resolve, 6000)
      eventOrEnd.then(() => { clearTimeout(timer); resolve() })
    })
  }
  function start() {
    if (closing) return Promise.resolve({state:'error'})
    if (starting) return starting
    starting = Promise.resolve().then(async () => {
      const previous = pending
      if (previous) {
        const current = pendingStatus()
        if (current.state !== 'expired') return current
        // Abort starts cancellation. Pi may still finish a storage update before
        // its login promise settles. Preserve that result before issuing a code.
        await previous.task
      }
      if (closing) return {state:'error'}
      const current = await status()
      if (closing) return {state:'error'}
      if (current.state === 'connected') return current
      await begin()
      return status()
    }).finally(() => { starting = null })
    return starting
  }
  async function ready() {
    if ((await status()).state !== 'connected') throw credentialError()
    return true
  }
  function rejectAccess() {
    rejectedCredential = true
    lastState = 'expired'
  }
  async function close() {
    closing = true
    const flow = pending
    flow?.abort.abort()
    await flow?.task
    await runtime.settleCredentialWrites()
  }
  return { status, start, ready, rejectAccess, close }
}
