import { defineHandler } from 'nitro'
import { EngineError } from '../../engine/errors.ts'
import { answerInput, decisionInput, eventInput } from '../../domain/request-contract.ts'
import { authenticateKey } from '../../infrastructure/sqlite/keys.ts'
import {
  getRequestReceipt,
  listReceipts,
  readRegistration,
} from '../../infrastructure/sqlite/receipts.ts'
import { registerRequest } from '../../features/intake/requests.ts'
import { decide } from '../../features/dispatch/decision.ts'
import { clarify } from '../../features/tickets/lifecycle.ts'
import { json, readBody } from './json.ts'

const collection = '/api/v1/requests'
const member = /^\/api\/v1\/requests\/(E[0-9]{2,19})(?:\/(decisions|clarifications))?$/

// Reject ambiguous repeated parameters and non-decimal limits before they reach the repository.
function page(params: URLSearchParams) {
  const invalid = () => new EngineError(400, 'Неверные параметры страницы.')
  for (const key of params.keys())
    if (!['before', 'limit'].includes(key) || params.getAll(key).length !== 1) throw invalid()
  const limit = params.get('limit') ?? '20'
  if (!/^(?:[1-9][0-9]?|100)$/.test(limit)) throw invalid()
  return { before: params.get('before'), limit: Number(limit) }
}

export default defineHandler(async ({ url, req }) => {
  const match = member.exec(url.pathname)
  if (!match && url.pathname !== collection) return json(404, { error: 'Ресурс не найден.' })
  const [, number, action] = match ?? []
  const methods = !number ? ['GET', 'POST'] : action ? ['POST'] : ['GET']
  if (!methods.includes(req.method))
    return json(405, { error: 'Метод недоступен.' }, { allow: methods.join(', ') })
  try {
    const actor = authenticateKey(req.headers.get('x-api-key'))
    if (!actor)
      return json(
        401,
        { error: 'Требуется действующий X-API-Key.' },
        { 'www-authenticate': 'ApiKey realm="clinic-desk", header="X-API-Key"' },
      )
    if (req.method === 'GET') {
      if (number) return json(200, { receipt: getRequestReceipt(actor.id, number) })
      const { before, limit } = page(url.searchParams)
      return json(200, listReceipts(actor.id, before, limit))
    }
    if (!number) {
      const registration = registerRequest(actor.id, await readBody(req, eventInput))
      return json(registration.duplicate ? 200 : 201, registration, {
        location: collection + '/' + registration.receipt.number,
      })
    }
    const { id } = readRegistration(actor.id, number)
    if (action === 'decisions') {
      const p = await readBody(req, decisionInput)
      decide(actor.id, id, p.route, p.note, p.expectedVersion)
    } else {
      const p = await readBody(req, answerInput)
      clarify(actor.id, id, p.text, p.expectedVersion)
    }
    return json(200, { receipt: getRequestReceipt(actor.id, number) })
  } catch (error) {
    if (error instanceof EngineError) return json(error.status, { error: error.message })
    console.error('requests: unexpected error', {
      method: req.method,
      code: (error as NodeJS.ErrnoException)?.code,
    })
    return json(500, { error: 'Не удалось обработать запрос.' })
  }
})
