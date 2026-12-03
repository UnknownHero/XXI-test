import { issueKey, revokeKey } from '../src/infrastructure/sqlite/keys.ts'
import { accounts } from '../src/features/access/accounts.ts'

const [command, value, ...extra] = process.argv.slice(2)
function fail(message: string) {
  console.error(message)
  process.exitCode = 1
}

try {
  if (command === 'create' && value && !extra.length) {
    if (accounts().some(actor => actor.id === value)) {
      console.log(JSON.stringify(issueKey(value)))
    } else {
      fail(
        'Неизвестный сотрудник. Доступны ' +
          accounts()
            .map(actor => actor.id)
            .join(', '),
      )
    }
  } else if (command === 'revoke' && value && !extra.length) {
    if (revokeKey(value)) console.log(JSON.stringify({ id: value, revoked: true }))
    else fail('Действующий ключ с таким идентификатором отсутствует.')
  } else {
    fail('Использование: tsx scripts/api-key.ts create <account-id> | revoke <key-id>')
  }
} catch {
  fail('Не удалось изменить ключ доступа. Проверьте подключение к локальной базе данных.')
}
