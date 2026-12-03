import { resumePendingChat } from '../src/chat.ts'
import { claim, execute, sleep } from '../src/engine/jobs.ts'
import { maxConcurrentJobs } from '../src/infrastructure/sqlite/capacity.ts'

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopping = true })

const active = new Set<Promise<void>>()
let checkingChats = false
let nextChatCheck = 0

// A failed checkpoint leaves the lease in SQLite. Another attempt can reclaim it.
// Unhandled rejections would otherwise terminate unrelated work in the other slot.
function track(work: Promise<unknown>, onError: (error: unknown) => void) {
  const running = work.then(() => {}, onError).finally(() => active.delete(running))
  active.add(running)
}

function sqliteBusy(error: unknown) {
  return error instanceof Error && 'errcode' in error &&
    typeof error.errcode === 'number' && [5, 6].includes(error.errcode & 255)
}

async function runWorker() {
  console.log('Обработчик запущен. Общий предел — две заявки.')
  while (!stopping) {
    if (active.size < maxConcurrentJobs && !checkingChats && Date.now() >= nextChatCheck) {
      checkingChats = true
      nextChatCheck = Date.now() + 350
      track(resumePendingChat().finally(() => { checkingChats = false }), () => {
        nextChatCheck = Date.now() + 5000
        console.error('Не удалось проверить отложенные ответы диалога. Проверка повторится.')
      })
    }
    if (active.size < maxConcurrentJobs) {
      try {
        const job = claim()
        if (job) {
          track(execute(job), () => console.error('Не зафиксирован результат обработки заявки', job.id))
          continue
        }
      } catch (error) {
        if (!sqliteBusy(error)) throw error
        await sleep(250)
      }
    }
    await sleep(60)
  }
}
try {
  await runWorker()
} finally {
  await Promise.all(active)
}
