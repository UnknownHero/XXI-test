import { createQueueServer } from '../src/features/delivery/receiver/http.ts'
import { openQueueStore } from '../src/infrastructure/sqlite/receiver.ts'
import { openDatabase } from '../src/infrastructure/sqlite/open.ts'

const db = openDatabase(process.env.QUEUE_DB_PATH || './data/queue.sqlite')
const server = createQueueServer(openQueueStore(db), process.env.QUEUE_KEY || 'demo-queue-key')
const host = process.env.QUEUE_HOST || '127.0.0.1'
server.listen(Number(process.env.QUEUE_PORT || 8765), host, () => {
  const address = server.address()
  if (address && typeof address !== 'string') console.log('Очередь слушает ' + host + ':' + address.port)
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => db.close()))
