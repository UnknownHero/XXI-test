import type { FieldSpec } from './field-schema'
import { EngineError } from './engine/api.ts'

export type KnowledgeInput = {
  title: string
  description: string
  fields: string[]
  fieldSpecs?: FieldSpec[]
}
export type KnowledgeCard = KnowledgeInput & {
  id: string
  status: 'proposed' | 'verified'
  source: 'seed' | 'agent' | 'human'
  publishedVersion: number | null
  version: number
  updatedAt: string
}
export type ChatTemplate = KnowledgeInput & {
  id: string
  status: 'proposed' | 'verified'
  answers?: Record<string, string>
  errors?: Record<string, string>
  missingFields: string[]
}
export type KnowledgeContext = {
  cards: (KnowledgeInput & { id: string })[]
  selectedId: string | null
  previousAnswers?: Record<string, string>
  previousErrors?: Record<string, string>
  ownProposal?: KnowledgeInput | null
}

async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const headers: Record<string, string> = {}
  if (body) headers['Content-Type'] = 'application/json'
  if (process.env.KNOWLEDGE_KEY) headers['X-Knowledge-Key'] = process.env.KNOWLEDGE_KEY
  let response: Response
  try {
    response = await fetch(new URL(path, process.env.KNOWLEDGE_URL || 'http://127.0.0.1:4191'), {
      method,
      headers,
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(3500),
      redirect: 'error',
    })
  } catch {
    throw new EngineError(503, 'Сервис базы знаний недоступен. Повторите позже.')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new EngineError(
      response.status,
      typeof data.error === 'string' ? data.error : 'Ошибка базы знаний.',
    )
  }
  return response.json() as Promise<T>
}
const cardPath = (id: string) => '/cards/' + encodeURIComponent(id)
export const listKnowledge = () => request<KnowledgeCard[]>('/cards')
export const listPublishedKnowledge = () => request<KnowledgeCard[]>('/navigation')
export const getKnowledge = (id: string) => request<KnowledgeCard>(cardPath(id))
export const createKnowledge = (input: KnowledgeInput) =>
  request<KnowledgeCard>('/cards', 'POST', { ...input, source: 'human' })
export const proposeKnowledge = (input: KnowledgeInput) =>
  request<KnowledgeCard>('/cards', 'POST', { ...input, source: 'agent' })
export const updateKnowledge = (id: string, input: KnowledgeInput, version: number) =>
  request<KnowledgeCard>(cardPath(id), 'PATCH', { ...input, version })
export const verifyKnowledge = (id: string, version: number) =>
  request<KnowledgeCard>(cardPath(id) + '/verify', 'POST', { version })
export const deleteKnowledge = (id: string, version: number) =>
  request<{ ok: boolean }>(cardPath(id), 'DELETE', { version })

export function keywords(text: string): string[] {
  return (text.toLocaleLowerCase('ru').match(/[а-яёa-z0-9]{4,}/gu) || []).map((x) => x.slice(0, 5))
}
export async function chatKnowledge(
  dialogue: string,
  selectedId: string | null,
  ownProposal: KnowledgeInput | null = null,
  previousAnswers?: Record<string, string>,
  previousErrors?: Record<string, string>,
): Promise<KnowledgeContext> {
  const verified = await listPublishedKnowledge()
  const terms = new Set(keywords(dialogue))
  const score = (c: KnowledgeCard) =>
    (c.id === selectedId ? 10000 : 0) +
    keywords(c.title + ' ' + c.title + ' ' + c.description).filter((term) => terms.has(term)).length
  // Keep the 160 KB request envelope available for history, the current user
  // message and the optional draft, even when every published card is long.
  const cards: KnowledgeContext['cards'] = []
  let bytes = 0
  for (const { id, title, description, fields, fieldSpecs } of verified.sort(
    (a, b) => score(b) - score(a) || a.title.localeCompare(b.title, 'ru'),
  )) {
    const card = { id, title, description, fields, fieldSpecs }
    const size = Buffer.byteLength(JSON.stringify(card))
    if (cards.length >= 20) break
    if (bytes + size <= 48_000) {
      cards.push(card)
      bytes += size
    }
  }
  return {
    cards,
    selectedId: cards.some((c) => c.id === selectedId) ? selectedId : null,
    ownProposal,
    previousAnswers,
    previousErrors,
  }
}
