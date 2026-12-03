import { validateFormFields, type FormSchema } from '../field-schema'

type RoutingTemplate = Partial<FormSchema> & {
  status?: string
  missingFields?: string[]
  errors?: Record<string, string>
  answers?: Record<string, string>
}

// This demo assigns medical consumables to the operations team.
const supplyFields = ['К какой дате нужны', 'Вид шприцев', 'Количество']

export function templateDestination(template?: RoutingTemplate | null): 'Эксплуатация' | null {
  if (
    template?.id !== 'syringes' || template.status !== 'verified' ||
    !template.fields || !template.answers || !template.missingFields ||
    template.missingFields.length || Object.keys(template.errors ?? {}).length
  ) return null
  const { fields, answers } = template
  if (!supplyFields.every(field => fields.includes(field) && answers[field]?.trim())) return null
  const checked = validateFormFields({ ...template, fields }, answers)
  return checked.missingFields.length || Object.keys(checked.errors).length ? null : 'Эксплуатация'
}
