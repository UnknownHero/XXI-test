import { resumePendingChat } from '../src/chat.ts'
import { claim, execute, sleep } from '../src/engine/jobs.ts'

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true
  })
const active = new Set<Promise<void>>()
let checkingChats = false
let nextChatCheck = 0

function track(work: Promise<unknown>) {
  const running = work.then(() => {}).finally(() => active.delete(running))
  active.add(running)
}
console.log('Обработчик запущен. Общий предел — две заявки.')
while (!stopping) {
  if (active.size < 2 && !checkingChats && Date.now() >= nextChatCheck) {
    checkingChats = true
    nextChatCheck = Date.now() + 350
    track(
      resumePendingChat()
        .catch(() => {
          nextChatCheck = Date.now() + 5000
          console.error('Не удалось проверить отложенные ответы диалога. Проверка повторится.')
        })
        .finally(() => {
          checkingChats = false
        }),
    )
  }
  if (active.size < 2) {
    const job = claim()
    if (job) {
      track(execute(job))
      continue
    }
  }
  await sleep(60)
}
await Promise.all(active)
