import { z } from 'zod'
import type { ChatTemplate } from '../../../domain/knowledge.ts'
import type { FormTarget, PartialDraft } from '../../../domain/forms.ts'
import { getDb, writeConnection } from '../connection.ts'
import { append } from '../conversations.ts'

const draftSchema = z.object({
  cardId: z.string(),
  version: z.int().nullable(),
  answers: z.record(z.string(), z.string()),
  errors: z.record(z.string(), z.string()),
}) satisfies z.ZodType<PartialDraft>
export const forms = {
  lacksTicketSnapshot(id: string) {
    return !!getDb().prepare('SELECT 1 FROM tickets WHERE id=? AND fieldState IS NULL').get(id)
  },
  questionRevision(id: string) {
    return Number(
      getDb()
        .prepare(
          "SELECT MAX(sequence) AS n FROM ticket_history WHERE ticketId=? AND status IN ('question_sent','requested_info')",
        )
        .get(id)?.n ?? 0,
    )
  },
  partial(actor: string, target: FormTarget, revision: string) {
    const row = getDb()
      .prepare(
        'SELECT body FROM manual_form_partial WHERE actor=? AND kind=? AND target=? AND revision=?',
      )
      .get(actor, target.kind, target.id, revision)
    return row ? draftSchema.parse(JSON.parse(String(row.body))) : null
  },
  savePartial(actor: string, target: FormTarget, revision: string, draft: PartialDraft) {
    writeConnection()
      .prepare(
        `INSERT INTO manual_form_partial(actor,kind,target,revision,body) VALUES(?,?,?,?,?)
      ON CONFLICT(actor,kind,target) DO UPDATE SET revision=excluded.revision,body=excluded.body`,
      )
      .run(actor, target.kind, target.id, revision, JSON.stringify(draft))
  },
  receipt(actor: string, key: string) {
    const row = getDb()
      .prepare('SELECT hash,ticket_id FROM manual_form_receipts WHERE actor=? AND request_id=?')
      .get(actor, key)
    return row ? { hash: String(row.hash), ticketId: String(row.ticket_id) } : null
  },
  appendMessage(id: string, body: string, messageId?: string) {
    append(id, 'user', body, messageId, undefined, undefined, 'dispatcher')
  },
  saveTemplate(target: FormTarget, template: ChatTemplate) {
    writeConnection()
      .prepare(
        target.kind === 'chat'
          ? 'UPDATE chat_knowledge SET template=? WHERE chat_id=?'
          : 'UPDATE tickets SET fieldState=? WHERE id=?',
      )
      .run(JSON.stringify(template), target.id)
  },
  stopAnalysis(id: string) {
    writeConnection()
      .prepare('UPDATE tickets SET manual=1,leaseToken=NULL,leaseUntil=0 WHERE id=?')
      .run(id)
  },
  amend(id: string, text: string) {
    writeConnection().prepare('UPDATE tickets SET text=? WHERE id=?').run(text, id)
  },
  complete(actor: string, target: FormTarget, key: string, hash: string, ticketId: string) {
    // Persist the replay receipt before removing the draft, in the same commit as the ticket.
    const db = writeConnection()
    db.prepare(
      'INSERT INTO manual_form_receipts(actor,request_id,hash,ticket_id) VALUES(?,?,?,?)',
    ).run(actor, key, hash, ticketId)
    db.prepare('DELETE FROM manual_form_partial WHERE actor=? AND kind=? AND target=?').run(
      actor,
      target.kind,
      target.id,
    )
  },
}
