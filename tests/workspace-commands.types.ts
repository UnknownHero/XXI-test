import type { api, CommandResult } from '../src/server/actions.ts'

// Type-only regression: the browser cannot override a command's result or supply another identity.
function caller(call: typeof api) {
  const receipt: Promise<CommandResult<'submit'>> = call('submit', {
    eventId: 'E01',
    clinic: 'МХЦ',
    text: 'Принтер',
  })
  // @ts-expect-error a fieldless operation has no actor override
  call('queue', { actor: 'dispatcher' })
  // @ts-expect-error a receipt must include the event key
  call('submit', { clinic: 'МХЦ', text: 'Принтер' })
  // @ts-expect-error the pause value must be numeric
  call('technicalUpdate', { pauseSeconds: '30' })
  // @ts-expect-error reservation returns a string, never a ticket detail
  const wrong: Promise<CommandResult<'detail'>> = call('reserveEventId')
  return receipt
}
