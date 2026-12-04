import { listInbox } from '../infrastructure/sqlite/inbox.ts'
import { inboxPhase } from '../ui/workflow.ts'
import { piReady } from './agent-availability.ts'
import type { Account } from '../domain/access.ts'
import type { InboxItem } from '../domain/inbox.ts'

/** Filter authorized keyset pages, including the displayed (live) agent status. */
export async function workspaceInbox(
  actor: Account,
  { cursor, query, status }: { cursor?: string; query?: string; status?: string },
): Promise<ReturnType<typeof listInbox>> {
  const term = query?.trim().toLocaleLowerCase('ru')
  const filtering = Boolean(term || status)
  const items: InboxItem[] = []
  let before: string | null | undefined = cursor
  let ready: boolean | undefined
  do {
    const page = listInbox(actor.id, before, filtering ? 100 : 20)
    for (let item of page.items) {
      if (
        term &&
        ![item.number, item.title, actor.role !== 'admin' ? item.clinic : ''].some((value) =>
          value.toLocaleLowerCase('ru').includes(term),
        )
      )
        continue
      if (!item.agentPaused && (item.kind === 'chat' || item.status === 'registered')) {
        ready ??= await piReady()
        if (!ready) item = { ...item, agentPaused: true }
      }
      if (status && inboxPhase(item) !== status) continue
      // A matching lookahead, not merely another nonmatching registry row.
      if (items.length === 20)
        return { items, nextCursor: String(Number(items[19].number.slice(1))) }
      items.push(item)
    }
    before = page.nextCursor
  } while (filtering && before)
  return { items, nextCursor: before }
}
