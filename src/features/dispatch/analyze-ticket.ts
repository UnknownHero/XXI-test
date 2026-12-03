import { classify } from '../../agent-client.ts'
import { getDb } from '../../engine/db.ts'
import { suggest } from '../../engine/routing.ts'
import { proposalInput } from '../../engine/ticket-proposal.ts'
import { chatKnowledge, type KnowledgeContext } from '../../knowledge-client.ts'
import { fixture, modelDelay, sleep, type Job } from '../processing/lease.ts'
import { storedTemplateSchema } from '../../domain/template-schema.ts'
import type { ModelRecommendation, TicketAnalysis } from '../../domain/dispatch.ts'
import { dispatchSql } from '../../infrastructure/sqlite/queries/dispatch.ts'
import {
  assessRecommendation,
  classifierContext,
  fixtureTemplateId,
  ticketTurn,
} from './template-policy.ts'

function readTurn(job: Job) {
  const row = getDb().prepare(dispatchSql.context).get(job.id)
  if (!row) throw new Error('Не найдена зарегистрированная заявка.')
  const prior = storedTemplateSchema.parse(row.template)
  return {
    turn: ticketTurn(
      job.text,
      String(row.originalText),
      typeof row.answer === 'string' ? row.answer : null,
      prior,
    ),
    lastQuestion: typeof row.question === 'string' ? row.question : undefined,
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
  const { turn, lastQuestion } = readTurn(job)
  const knowledge = await loadKnowledge(turn)
  const { template, options } = classifierContext(turn, knowledge)
  const model: ModelRecommendation = fixture
    ? {
        ...suggest(job.text, template, knowledge?.cards),
        templateId: fixtureTemplateId(turn, knowledge),
        source: 'Локальный имитатор',
      }
    : await classify(job.text, { ticketId: job.id }, { ...options, lastQuestion })
  return assessRecommendation(turn, model, knowledge)
}
