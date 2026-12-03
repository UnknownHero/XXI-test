import { transaction } from '../src/infrastructure/sqlite/connection.ts'

// This file is included by tsc. It is never executed by the test runner.
export function checkSynchronousTransactionContract() {
  const count: number = transaction(() => 4)
  // @ts-expect-error Async callbacks can resume after the SQLite transaction has committed.
  transaction(async () => count)
  // @ts-expect-error A possibly asynchronous union would have the same problem.
  transaction(() => (count > 5 ? count : Promise.resolve(count)))
}
