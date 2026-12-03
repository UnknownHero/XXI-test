import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { EngineError } from '../src/engine/errors.ts'
import { requireActor } from '../src/features/access/accounts.ts'
import {
  dispatcherCommand,
  employeeCommand,
  employeeMessage,
  noFields,
} from '../src/server/command-input.ts'
import { handle, operations } from '../src/server/handler.server.ts'

test('workspace rejects unknown commands and role injection before changing application state', () => {
  for (const input of [null, [], { op: 'constructor' }, { op: '__proto__' }, { op: 'unknown' }])
    assert.throws(
      () => handle(input),
      (e: unknown) => e instanceof EngineError && e.status === 400,
    )
  const expected = requireActor('admin_mhc')
  const echo = employeeCommand(z.strictObject({ text: z.string() }), (actor, { text }) => [
    actor.id,
    text,
  ])
  assert.deepEqual(
    echo.invoke({ text: 'принтер' }, () => expected),
    ['admin_mhc', 'принтер'],
  )
  assert.throws(
    () => echo.invoke({ text: 'принтер', role: 'dispatcher' }, () => expected),
    EngineError,
  )
  assert.throws(
    () => echo.invoke({ text: 'принтер' }, () => null),
    (e: unknown) => e instanceof EngineError && e.status === 401,
  )
  const manage = dispatcherCommand(noFields, (actor) => actor.id)
  assert.throws(
    () => manage.invoke({}, () => expected),
    (e: unknown) => e instanceof EngineError && e.status === 403,
  )
  assert.equal(
    manage.invoke({}, () => requireActor('dispatcher')),
    'dispatcher',
  )
})

test('incompatible targets and malformed updates fail command validation', () => {
  const anonymous = () => null
  assert.equal(
    operations.confirmChat.schema.parse({ id: 'c', draftVersion: ' opaque ' }).draftVersion,
    ' opaque ',
  )
  for (const invoke of [
    () => operations.detail.invoke({ id: '   ' }, anonymous),
    () =>
      operations.decide.invoke(
        { id: 'E01', route: 'Уточнение', note: ' ', expectedVersion: 0 },
        anonymous,
      ),
    () => operations.manual.invoke({ id: 'E01', chatId: 'other' }, anonymous),
    () => operations.diagnostics.invoke({}, anonymous),
    () =>
      operations.knowledgeSave.invoke(
        { title: 'X', description: 'Y', fields: ['Z'], id: 'some' },
        anonymous,
      ),
    () => operations.technicalUpdate.invoke({ pauseSeconds: 30, agentEnabled: true }, anonymous),
    () => operations.retryAfterReconciliation.invoke({ id: 'E01', attempt: '1' }, anonymous),
    () => operations.queueMode.invoke({ mode: 'other' }, anonymous),
  ])
    assert.throws(invoke, (e: unknown) => e instanceof EngineError && e.status === 400)
})

test('only intended domain feedback is returned to the employee', () => {
  assert.equal(employeeMessage(new EngineError(409, 'Обновите карточку.')), 'Обновите карточку.')
  for (const failure of [
    new Error('SQLITE constraint: secret'),
    new EngineError(500, 'internal file path'),
    'sensitive',
  ]) {
    assert.equal(employeeMessage(failure), 'Сервис временно недоступен. Повторите попытку.')
  }
})
