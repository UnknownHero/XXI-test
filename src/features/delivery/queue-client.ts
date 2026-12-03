import {
  queueModeReplySchema,
  queueReceiptSchema,
  queueSnapshotSchema,
  type QueueMode,
  type DeliveryTask,
} from '../../domain/delivery.ts'
import { deliveryFailure } from '../../domain/retry.ts'
export { queueModes, type QueueMode } from '../../domain/delivery.ts'

function request(path: string, method: 'GET' | 'POST', timeoutMs: number, body?: unknown) {
  return fetch(new URL(path, process.env.QUEUE_URL || 'http://127.0.0.1:8765'), {
    method,
    redirect: 'error',
    headers: {
      'X-Queue-Key': process.env.QUEUE_KEY || 'demo-queue-key',
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function ensureStatus(response: Response, allowed: number[]) {
  if (allowed.includes(response.status)) return
  await response.body?.cancel()
  throw new Error('Очередь вернула HTTP ' + response.status)
}

export class DeliveryRejected extends Error {
  readonly phase: 'delivery_conflict' | 'delivery_blocked'
  constructor(status: number, message?: string) {
    super(
      message ??
        (status === 409
          ? 'Приёмник вернул HTTP 409. Номер занят задачей с другим содержимым.'
          : `Приёмник вернул HTTP ${status}. Проверьте ключ и контракт очереди.`),
    )
    this.phase = status === 409 ? 'delivery_conflict' : 'delivery_blocked'
  }
}

export async function deliver(task: DeliveryTask, timeoutMs: number): Promise<void> {
  const response = await request('/tasks', 'POST', timeoutMs, task)
  if (![200, 201].includes(response.status) && deliveryFailure(response.status) !== 'retry') {
    await response.body?.cancel()
    throw new DeliveryRejected(response.status)
  }
  await ensureStatus(response, [200, 201])
  const raw: unknown = await response.json().catch((error) => {
    if (error instanceof SyntaxError)
      throw new DeliveryRejected(
        response.status,
        'Приёмник вернул некорректный JSON вместо квитанции.',
      )
    throw error // transport interrupted after the headers: a retry can recover the ACK
  })
  const receipt = queueReceiptSchema.safeParse(raw)
  if (!receipt.success || receipt.data.ticket_id !== task.ticket_id)
    throw new DeliveryRejected(response.status, 'Получена квитанция с другим номером заявки')
}

export async function inspectQueue() {
  const response = await request('/tasks', 'GET', 3000).catch(() => {
    throw new Error('Нет соединения с тестовой очередью. Регистрация заявок доступна.')
  })
  await ensureStatus(response, [200])
  const result = queueSnapshotSchema.safeParse(await response.json())
  if (!result.success) throw new Error('Очередь вернула некорректный список задач.')
  return result.data
}

export async function changeQueueMode(mode: QueueMode) {
  const response = await request('/mode', 'POST', 3000, { mode })
  await ensureStatus(response, [200])
  const reply = queueModeReplySchema.safeParse(await response.json())
  if (!reply.success || reply.data.mode !== mode)
    throw new Error('Приёмник не подтвердил смену режима.')
  return reply.data
}
