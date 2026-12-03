import { z } from 'zod'
import {
  createKnowledge,
  deleteKnowledge,
  listKnowledge,
  listPublishedKnowledge,
  updateKnowledge,
  verifyKnowledge,
} from '../../knowledge-client'
import { byId, dispatcherCommand, noFields } from '../command-input'
import { fieldSpecSchema } from '../../domain/template-schema'

const versioned = byId.extend({ version: z.int().positive() })
const card = z.strictObject({
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(600),
  fields: z.array(z.string().min(1).max(100)).min(1).max(12),
  fieldSpecs: z.array(fieldSpecSchema).min(1).max(12).optional(),
})
export const knowledgeCommands = {
  replyFormTemplates: dispatcherCommand(noFields, async () =>
    (await listPublishedKnowledge()).map(({ id, title, version }) => ({ id, title, version })),
  ),
  knowledgeList: dispatcherCommand(noFields, () => listKnowledge()),
  knowledgeVerify: dispatcherCommand(versioned, (_, { id, version }) =>
    verifyKnowledge(id, version),
  ),
  knowledgeDelete: dispatcherCommand(versioned, (_, { id, version }) =>
    deleteKnowledge(id, version),
  ),
  knowledgeSave: dispatcherCommand(z.union([card, card.extend(versioned.shape)]), (_, input) => {
    if ('id' in input) {
      const { id, version, ...value } = input
      return updateKnowledge(id, value, version)
    }
    return createKnowledge(input)
  }),
}
