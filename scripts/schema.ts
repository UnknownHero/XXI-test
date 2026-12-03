import { schemaSnapshot } from '../src/infrastructure/sqlite/schema.ts'
const target = process.argv[2] ?? 'ledger'
if (target !== 'ledger' && target !== 'receiver') {
  console.error('Использование: npm run db:schema -- ledger|receiver')
  process.exitCode = 1
} else console.log(schemaSnapshot(target))
