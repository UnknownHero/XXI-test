import type { KnowledgeCard } from './knowledge.ts'
export type FormTarget = { kind: 'chat' | 'ticket'; id: string }
export type FormCard = Pick<KnowledgeCard, 'id' | 'title' | 'fields' | 'fieldSpecs' | 'version'>
export interface ManualFormOptions {
  revision: string
  cards: FormCard[]
  preferredTemplateId: string | null
  initialErrors: Record<string, string>
  initialAnswers: Record<string, string>
  providedFields: string[]
  catalogError: string | null
}
