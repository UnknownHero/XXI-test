import { classify } from '../../agent-client.ts'
import { suggest } from '../../engine/routing.ts'
import { proposalInput } from '../../engine/ticket-proposal.ts'
import { chatKnowledge, type KnowledgeContext } from '../../knowledge-client.ts'
import { fixture, modelDelay, sleep, type Job } from '../processing/lease.ts'
import type { ModelRecommendation, TicketAnalysis } from '../../domain/dispatch.ts'
import { dispatch } from '../../infrastructure/sqlite/repositories/dispatch.ts'
import {
  assessRecommendation,
  classifierContext,
  fixtureTemplateId,
  ticketTurn,
} from './template-policy.ts'

function readTurn(job: Job) {
  const { originalText, template, question, answer, dispatcherInstruction } = dispatch.readContext(
    job.id,
  )
  return {
    turn: ticketTurn(job.text, originalText, answer, template),
    dispatcherInstruction,
    lastQuestion: question ?? undefined,
  }
}

async function loadKnowledge(
  turn: ReturnType<typeof ticketTurn>,
): Promise<KnowledgeContext | undefined> {
  if (!process.env.KNOWLEDGE_URL) return
  const proposal = proposalInput(turn.ownProposal)
  try {
    return await chatKnowledge(
      turn.text,
      turn.selectedId,
      proposal,
      turn.prior?.answers,
      turn.prior?.errors,
    )
  } catch (error) {
    if (!turn.ownProposal) throw error
    // A ticket already using a local proposal can complete it while the catalogue is offline.
    return {
      cards: [],
      selectedId: null,
      ownProposal: proposal,
      previousAnswers: turn.ownProposal.answers,
      previousErrors: turn.ownProposal.errors,
    }
  }
}

export async function analyzeTicket(job: Job): Promise<TicketAnalysis> {
  if (fixture) await sleep(modelDelay)
  const { turn, lastQuestion, dispatcherInstruction } = readTurn(job)
  const knowledge = await loadKnowledge(turn)
  const { template, options } = classifierContext(turn, knowledge)
  const model: ModelRecommendation = fixture
    ? {
        ...suggest(
          dispatcherInstruction ? job.text + '\nДиспетчер: ' + dispatcherInstruction : job.text,
          template,
          knowledge?.cards,
        ),
        templateId: fixtureTemplateId(turn, knowledge),
        source: 'Локальный имитатор',
      }
    : await classify(
        job.text,
        { ticketId: job.id },
        { ...options, lastQuestion, dispatcherInstruction },
      )
  return assessRecommendation(turn, model, knowledge)
}
