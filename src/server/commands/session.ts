import { z } from 'zod'
import { agentInfo } from '../../agent-client.ts'
import { accounts } from '../../features/access/accounts.ts'
import { endSession, login } from '../../features/access/demo-session.server.ts'
import { publicCommand, noFields, identifier } from '../command-input.ts'

export const sessionCommands = {
  boot: publicCommand(noFields, (_, current) => ({
    accounts: accounts(),
    actor: current(),
    agent: agentInfo(),
  })),
  login: publicCommand(z.strictObject({ accountId: identifier }), ({ accountId }) =>
    login(accountId),
  ),
  logout: publicCommand(noFields, () => {
    endSession()
    return null
  }),
}
