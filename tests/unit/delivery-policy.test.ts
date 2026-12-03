import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deliveryFailure, retryDelay } from '../../src/domain/retry.ts'

for (const [result, statuses] of [
  ['retry', [408, 425, 429, 500, 502, 503, 504]],
  ['blocked', [400, 401, 403, 404, 405, 413, 422]],
  ['conflict', [409]],
] as const)
  test(`HTTP receiver: ${result}`, () => {
    for (const status of statuses) assert.equal(deliveryFailure(status), result, `HTTP ${status}`)
  })

test('backoff starts at the configured delay and saturates, even after a long outage', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 100000].map((i) => retryDelay(i, 250, 2000)),
    [250, 500, 1000, 2000, 2000, 2000],
  )
})
