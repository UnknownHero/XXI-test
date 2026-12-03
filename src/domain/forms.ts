import type { KnowledgeCard } from './knowledge.ts'
export type FormTarget = { kind: 'chat' | 'ticket'; id: string }
export type FormCard = Pick<KnowledgeCard, 'id' | 'title' | 'fields' | 'fieldSpecs'> & {
  version: number | null
}
export interface PartialDraft {
  cardId: string
  version: number | null
  answers: Record<string, string>
  errors: Record<string, string>
}
export interface ManualFormOptions {
  revision: string
  form: FormCard | null
  initialErrors: Record<string, string>
  initialAnswers: Record<string, string>
  providedFields: string[]
}
