import type { DatabaseSync } from 'node:sqlite'

export function dispatchLedger(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE tickets ADD COLUMN decisionVersion INTEGER NOT NULL DEFAULT 0;
    -- Advance only on a change of decision basis. Messages, leases and retries do not invalidate a form.
    CREATE TRIGGER advance_decision_version AFTER UPDATE OF status,text,manual,suggestion,reply,currentQuestion,fieldState ON tickets
    WHEN OLD.status IS NOT NEW.status OR OLD.text IS NOT NEW.text OR OLD.manual IS NOT NEW.manual
      OR OLD.suggestion IS NOT NEW.suggestion OR OLD.reply IS NOT NEW.reply
      OR OLD.currentQuestion IS NOT NEW.currentQuestion OR OLD.fieldState IS NOT NEW.fieldState
    BEGIN UPDATE tickets SET decisionVersion=OLD.decisionVersion+1 WHERE id=NEW.id; END;

    CREATE TABLE dispatch_decisions (
      sequence INTEGER PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id),
      decided_at TEXT NOT NULL, decided_by TEXT NOT NULL,
      suggestion TEXT, suggestion_source TEXT,
      selected TEXT NOT NULL CHECK(selected IN ('ИТ','Эксплуатация','Уточнение')), note TEXT NOT NULL
    );
    CREATE INDEX decisions_by_ticket ON dispatch_decisions(ticket_id, sequence);

    -- One task per approved ticket. Scheduling and fencing belong to the shared worker lease on tickets.
    CREATE TABLE delivery_outbox (
      ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id), clinic TEXT REFERENCES clinics(name),
      text TEXT, route TEXT CHECK(route IN ('ИТ','Эксплуатация')),
      acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)), acknowledged_at TEXT,
      CHECK(acknowledged=1 OR (clinic IS NOT NULL AND text IS NOT NULL AND route IS NOT NULL AND acknowledged_at IS NULL))
    );
    INSERT INTO delivery_outbox(ticket_id,clinic,text,route)
      SELECT id,clinic,text,route FROM tickets WHERE status='queued';
    -- An old delivered ticket may have been supplemented. Never invent its original payload or send it again.
    INSERT INTO delivery_outbox(ticket_id,acknowledged,acknowledged_at)
      SELECT t.id,1,(SELECT h.at FROM ticket_history h WHERE h.ticketId=t.id AND h.status='delivered'
                     ORDER BY h.sequence LIMIT 1)
      FROM tickets t WHERE t.status IN ('delivered','in_progress','done');
  `)
}
