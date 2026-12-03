import { changeQueueMode, inspectQueue } from '../src/features/delivery/queue-client.ts'
import { queueModeSchema } from '../src/domain/delivery.ts'

// Operator CLI, run inside web so the queue key and destination never leave the demo network.
const arg = process.argv[2] ?? 'list'
try {
  if (arg === 'list') console.log(JSON.stringify(await inspectQueue(), null, 2))
  else {
    const mode = queueModeSchema.safeParse(arg)
    if (!mode.success) throw new Error('Использование: queue-control.ts list|down|drop_ack|up')
    console.log(JSON.stringify(await changeQueueMode(mode.data)))
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Очередь недоступна.')
  process.exitCode = 1
}
