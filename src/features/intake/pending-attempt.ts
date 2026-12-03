import { eventInput, type RequestEvent } from '../../domain/request-contract.ts'

// A tab holds only an unacknowledged submit, not the contents of every form ever typed.
const key = (actorId: string) => 'clinic-desk:intake:' + actorId
export function pendingAttempt(actorId: string, clinic: string): RequestEvent | null {
  try {
    const value = eventInput.safeParse(
      JSON.parse(window.sessionStorage.getItem(key(actorId)) ?? 'null'),
    )
    return value.success && value.data.clinic === clinic ? value.data : null
  } catch {
    return null
  }
}
export function saveAttempt(actorId: string, event: RequestEvent) {
  try {
    window.sessionStorage.setItem(key(actorId), JSON.stringify(event))
  } catch {
    throw new Error('Включите хранилище вкладки для безопасного повтора. Заявка ещё не отправлена.')
  }
}
export function clearAttempt(actorId: string) {
  window.sessionStorage.removeItem(key(actorId))
}
