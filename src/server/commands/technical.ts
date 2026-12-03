import { z } from 'zod'
import { diagnostics, settings, setSettings, summary } from '../../engine/telemetry'
import { knowledgeActivity } from '../../engine/knowledge-activity'
import { dispatcherCommand, employeeCommand, noFields, ticketOrChat } from '../command-input'
import { ticketDetail } from '../../infrastructure/sqlite/tickets'
import { pauseAgent } from '../../manual'
import { getChat } from '../../chat'

const settingsPatch = z
  .strictObject({
    agentEnabled: z.boolean().optional(),
    autoDispatch: z.boolean().optional(),
    manualMinutes: z.number().positive().max(1440).optional(),
    hourlyRub: z.number().positive().max(1_000_000).optional(),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined))
const pause = z.strictObject({ pauseSeconds: z.int().min(1).max(86400) })

export const technicalCommands = {
  technical: employeeCommand(noFields, (actor) => summary(actor)),
  technicalUpdate: dispatcherCommand(z.union([settingsPatch, pause]), (actor, input) => {
    if ('pauseSeconds' in input) {
      pauseAgent(actor.id, input.pauseSeconds)
    } else {
      setSettings(input)
    }
    return summary(actor)
  }),
  diagnostics: employeeCommand(ticketOrChat, (actor, target) => {
    const { manualMinutes, hourlyRub } = settings()
    const manualBaselineRub = (manualMinutes * hourlyRub) / 60
    if ('id' in target) {
      const ticket = ticketDetail(actor.id, target.id)
      return {
        ...diagnostics(ticket.id, ticket.chatId),
        manualBaselineRub,
        history: ticket.history,
        knowledgeActivity: knowledgeActivity(ticket.chatId),
      }
    }
    const chat = getChat(actor.id, target.chatId)
    return {
      ...diagnostics('', chat.id),
      manualBaselineRub,
      history: [],
      knowledgeActivity: knowledgeActivity(chat.id),
    }
  }),
}
