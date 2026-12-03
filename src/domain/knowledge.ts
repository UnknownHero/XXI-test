export type FieldSpec = {
  label: string
  type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multiselect'
  options?: string[]
  min?: number
  max?: number
  required?: boolean
  integer?: boolean
}
export type FormSchema = { id?: string; fields: string[]; fieldSpecs?: FieldSpec[] }
export type FieldResult = {
  answers: Record<string, string>
  missingFields: string[]
  errors: Record<string, string>
}
export type FieldMap = Record<string, unknown>
export interface FieldObservations {
  fieldAnswers?: FieldMap
  fieldErrors?: Record<string, string>
}

export interface KnowledgeInput {
  title: string
  description: string
  fields: string[]
  fieldSpecs?: FieldSpec[]
}
export interface KnowledgeCard extends KnowledgeInput {
  id: string
  status: 'proposed' | 'verified'
  source: 'seed' | 'agent' | 'human'
  publishedVersion: number | null
  version: number
  updatedAt: string
}
export interface ChatTemplate extends KnowledgeInput {
  id: string
  status: KnowledgeCard['status']
  assignedQuestion?: number
  version?: number
  answers?: Record<string, string>
  errors?: Record<string, string>
  missingFields: string[]
}
export interface KnowledgeContext {
  cards: (KnowledgeInput & { id: string })[]
  selectedId: string | null
  previousAnswers?: Record<string, string>
  previousErrors?: Record<string, string>
  ownProposal?: KnowledgeInput | null
}
