import { transaction } from '../../infrastructure/sqlite/connection.ts'
import { claimProposal, completeProposal } from '../../infrastructure/sqlite/proposals.ts'
import { recordKnowledgeActivity } from '../../infrastructure/sqlite/knowledge-activity.ts'
import { proposeKnowledge, type KnowledgeInput } from '../../knowledge-client.ts'
export { enqueueTicketProposal } from '../../infrastructure/sqlite/proposals.ts'

export async function flushProposal() {
  const item = claimProposal(Date.now())
  if (!item) return false
  const proposal = JSON.parse(String(item.proposal)) as KnowledgeInput
  try {
    await proposeKnowledge(proposal)
  } catch {
    if (item.chat_id)
      recordKnowledgeActivity(
        String(item.chat_id),
        'proposal_failed',
        'База знаний не подтвердила приём предложения «' +
          proposal.title +
          '». Запланирована повторная отправка.',
      )
    return true
  }
  transaction(() => {
    if (completeProposal(String(item.id)) && item.chat_id)
      recordKnowledgeActivity(
        String(item.chat_id),
        'proposal_delivered',
        'База знаний подтвердила приём предложения «' + proposal.title + '».',
      )
  })
  return true
}
