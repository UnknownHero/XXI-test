import test from 'node:test'
import assert from 'node:assert/strict'
import { visibleRequest } from './request-trace.mjs'
import { validatedReply } from './contract.mjs'

test('Диагностика хранит видимые роли и публичный ответ, исключает закрытые поля транспорта из health', async () => {
  const request = visibleRequest({
    instructions: 'Инструкция',
    input: [
      { role: 'developer', content: [{ type: 'input_text', text: 'Задача' }] },
      { role: 'user', content: [{ type: 'input_text', text: 'Нужны шприцы' }] },
      { type: 'reasoning', encrypted_content: 'private-sentinel' },
      { role: 'assistant', content: [{ type: 'output_text', text: 'Сколько штук?' }] },
    ],
    prompt_cache_key: 'private-sentinel',
    reasoning: { effort: 'medium' },
    tools: [],
  })
  assert.equal(request.messages.length, 4)
  assert.equal(request.messages[2].text, 'Нужны шприцы')
  assert.ok(!JSON.stringify(request).includes('private-sentinel'))
  const reply =
    '{"route":"Уточнение","reply":"Укажите количество","needsReview":true,"responder":"applicant","reason":"Требуется количество."}'
  const value = await validatedReply('route', {}, async () => ({
    text: reply,
    meta: { model: 'fixture', trace: { request, reply, http: 200 } },
  }))
  assert.equal(value.turns[0].trace.reply, reply)
  assert.ok(!('trace' in value.meta) && !('trace' in value))
})
