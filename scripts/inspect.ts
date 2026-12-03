import { inspectLedger } from '../src/infrastructure/sqlite/inspect.ts'

inspectLedger(process.env.DB_PATH || './data/tickets.sqlite', process.argv[2])
