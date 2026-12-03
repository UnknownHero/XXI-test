import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessRecommendation, ticketTurn } from '../../src/features/dispatch/template-policy.ts'
import type { KnowledgeContext } from '../../src/domain/knowledge.ts'

const knowledge: KnowledgeContext = {
  selectedId: null,
  cards: [
    {
      id: 'syringes',
      title: 'Заказ шприцев',
      description: '',
      fields: ['Вид шприцев', 'Количество', 'К какой дате нужны'],
      fieldSpecs: [
        { label: 'Вид шприцев', type: 'text' },
        { label: 'Количество', type: 'number', integer: true, min: 1 },
        { label: 'К какой дате нужны', type: 'date' },
      ],
    },
  ],
}
const original = 'Нужны 3 шприца стандартных'
const model = {
  responder: 'applicant',
  route: 'Уточнение',
  source: 'fixture',
  reply: 'Уточните',
  reason: '',
} as const
const assess = (latest: string) =>
  assessRecommendation(
    ticketTurn(original + '\nУточнение: ' + latest, original, latest, null),
    model,
    knowledge,
  )

test('worker восстанавливает прежние значения из исходного сообщения, даже если никто не открывал карточку', () => {
  const invalid = assess('К какой дате нужны — 31.02.2027')
  assert.equal(invalid.state?.answers?.Количество, '3')
  assert.ok(invalid.state?.errors?.['К какой дате нужны'])
  const valid = assess('К какой дате нужны — 2027-01-15')
  assert.equal(valid.result.route, 'Эксплуатация')
  assert.equal(valid.result.responder, 'service')
  const changed = assess('Шприцы не нужны. Не печатает принтер')
  assert.notEqual(changed.state?.id, 'syringes')
})
