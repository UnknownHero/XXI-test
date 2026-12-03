import assert from 'node:assert/strict'
import { test } from 'node:test'
import { suggest } from '../../src/engine/routing.ts'
import { nextStep, readRecipient } from '../../src/domain/dispatch.ts'
import { decisionInput, eventInput, answerInput } from '../../src/domain/request-contract.ts'

for (const [text, route, responder] of [
  ['Не печатает принтер регистратуры', 'ИТ', 'service'],
  ['Протекает кран в подсобке', 'Эксплуатация', 'service'],
  ['В кабинете опять проблема', 'Уточнение', 'applicant'],
  ['Сломались сканер и кран', 'Уточнение', 'dispatcher'],
] as const)
  test(`Правило: ${text}`, () => {
    const proposed = { ...suggest(text), source: 'Локальный имитатор' }
    assert.equal(proposed.route, route)
    assert.equal(proposed.responder, responder)
    assert.ok(proposed.reply.trim())
    assert.equal(nextStep(proposed, false).kind, 'review')
    assert.equal(
      nextStep(proposed, true).kind,
      responder === 'applicant' ? 'ask' : responder === 'service' ? 'deliver' : 'review',
    )
  })

test('Уточнение не является службой; диспетчер может разобрать любой допустимый маршрут', () => {
  assert.equal(readRecipient('Уточнение', 'service'), undefined)
  assert.equal(readRecipient('Эксплуатация', 'applicant'), undefined)
  assert.equal(readRecipient('Финансы', 'dispatcher'), undefined)
  assert.deepEqual(readRecipient('ИТ', 'dispatcher'), { responder: 'dispatcher', route: 'ИТ' })
})
test('Сетевые команды не принимают личность из тела и требуют версию показанного решения', () => {
  const event = { eventId: 'independent-key', clinic: 'МХЦ', text: 'Принтер' }
  assert.ok(eventInput.safeParse(event).success)
  assert.ok(!eventInput.safeParse({ ...event, role: 'dispatcher' }).success)
  for (const revision of [undefined, -1, 1.5, '1']) {
    assert.ok(!decisionInput.safeParse({ route: 'ИТ', expectedVersion: revision }).success)
    assert.ok(!answerInput.safeParse({ text: 'Ответ', expectedVersion: revision }).success)
  }
  assert.ok(
    decisionInput.safeParse({ route: 'Уточнение', note: 'Где?', expectedVersion: 0 }).success,
  )
})
