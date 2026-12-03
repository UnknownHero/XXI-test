import { remember } from '../../infrastructure/sqlite/ledger.ts'
import { pendingTask, acknowledgeDelivery } from '../../infrastructure/sqlite/outbox.ts'
import { withLease, httpTimeout, type Job } from '../processing/lease.ts'
import { deliver } from './queue-client.ts'

export async function deliverTicket(job: Job) {
  const task = pendingTask(job.id)
  await deliver(task, httpTimeout)
  withLease(job, () => {
    acknowledgeDelivery(job.id, new Date().toISOString())
    remember(
      job.id,
      'delivered',
      'Очередь подтвердила приём. Попытка №' + job.attempts + '.',
      job.attempts,
    )
    remember(
      job.id,
      'service_wait',
      'Заявка доступна сотрудникам службы «' + task.route + '» и ожидает принятия в работу.',
    )
  })
}
