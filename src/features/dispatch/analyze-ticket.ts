import { classify } from '../../agent-client.ts'
import { bundledSyringes, requiresManualReview, suggest } from '../../engine/routing.ts'
import { proposalInput } from '../../engine/ticket-proposal.ts'
import { chatKnowledge, type KnowledgeContext } from '../../knowledge-client.ts'
import { fixture, modelDelay, sleep, type Job } from '../processing/lease.ts'
import type { ModelRecommendation, TicketAnalysis } from '../../domain/dispatch.ts'
import { dispatch } from '../../infrastructure/sqlite/repositories/dispatch.ts'
import {
  assessRecommendation,
  classifierContext,
  continuesOrder,
  fixtureTemplateId,
  ticketTurn,
} from './template-policy.ts'

function readTurn(job: Job) {
  const { originalText, template, question, answer, dispatcherInstruction } = dispatch.readContext(
    job.id,
  )
  return {
    turn: ticketTurn(job.text, originalText, answer, template, question, !!dispatcherInstruction),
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
  const order = turn.prior ?? (!knowledge && /шприц/iu.test(turn.original) ? bundledSyringes : null)
  const changedOrder = turn.earlier && order?.id === 'syringes' && !continuesOrder(turn, order)
  const model: ModelRecommendation = fixture
    ? {
        ...suggest(
          // The instruction is not an applicant answer. In particular its examples
          // must never satisfy missing fields or select a service in fixture mode.
          changedOrder ? 'Уточнение: ' + turn.latest : job.text,
          changedOrder ? undefined : template,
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
  if (
    fixture &&
    dispatcherInstruction &&
    (requiresManualReview(job.text + '\n' + dispatcherInstruction) ||
      /не (?:отправля|передава)|приостанов|согласован/iu.test(dispatcherInstruction))
  ) {
    return {
      model,
      state: turn.prior,
      proposed: null,
      result: {
        source: model.source,
        responder: 'dispatcher',
        route: 'Уточнение',
        reason: 'В инструкции указано дополнительное условие передачи.',
        reply: 'Проверьте условия и безопасность передачи в службу.',
      },
    }
  }
  return assessRecommendation(turn, model, knowledge)
}
