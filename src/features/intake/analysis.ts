import { remember } from '../../engine/db.ts'
import { registrations } from '../../infrastructure/sqlite/repositories/registration.ts'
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
  registrations.deferAnalysis(id, due ?? 0, pausedMessage)
  remember(id, phase, pausedMessage, null, due === null ? null : new Date(due).toISOString())
}
