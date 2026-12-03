import { getDb, remember } from '../../engine/db.ts'
import { intakeSql } from '../../infrastructure/sqlite/queries/intake.ts'
import { settings, pausedMessage } from '../../engine/telemetry.ts'

export function awaitAnalysis(
  id: string,
  phase: 'analysis_wait' | 'reanalysis_wait',
  note: string,
) {
  const config = settings()
  if (config.agentEnabled) {
    remember(id, phase, note)
    return
  }
  const due = config.agentPausedUntil
  getDb()
    .prepare(intakeSql.defer)
    .run(due ?? 0, pausedMessage, id)
  remember(id, phase, pausedMessage, null, due === null ? null : new Date(due).toISOString())
}
