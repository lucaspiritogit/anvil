import type { Crew, CrewProposal, CrewVote, CrewWorker } from '@anvil/protocol/crews'
import { BUILTIN_AGENTS } from '../../agents/registry'
import type { ExitInfo } from '../../agents/process-manager'
import type { CrewPatternContext, CrewPatternRunner } from '../engine'
import { anonymizeText, proposalLabel, shuffled } from '../anonymize'
import { bordaTally, parseVote } from '../results'
import { builderRecipients, restartCycle, startBuild } from './builder-verifier'

const advanced = new Set<string>()

interface Ballot { label: string; workerId: string; resultId: string; title: string; body: string }

function ballots(context: CrewPatternContext, crew: Crew): Ballot[] {
  const models = context.crews.workers(crew.taskId).flatMap((worker) => worker.model ? [worker.model] : [])
  return context.crews.results(crew.taskId)
    .filter((result) => result.kind === 'proposal' && (result.payload as CrewProposal).label && !(result.payload as CrewProposal).synthesis)
    .filter((result) => result.round === crew.round)
    .map((result) => {
      const proposal = result.payload as CrewProposal
      return { label: proposal.label!, workerId: result.workerId!, resultId: result.id, title: anonymizeText(proposal.title, BUILTIN_AGENTS, models), body: anonymizeText(proposal.body, BUILTIN_AGENTS, models) }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}

function ballotText(entries: Ballot[]): string {
  return entries.map((entry) => `## Proposal ${entry.label}: ${entry.title}\n\n${entry.body}`).join('\n\n')
}

export function castVote(context: CrewPatternContext, crew: Crew, worker: CrewWorker, args: Record<string, unknown>): void {
  const vote = parseVote(args, ballots(context, crew).map((entry) => entry.label))
  context.addResult(crew.taskId, 'vote', vote, worker.id)
}

async function openVote(context: CrewPatternContext, crew: Crew): Promise<void> {
  const seats = context.workersOf(crew.taskId, 'seat')
  for (const seat of seats) await context.releaseWorker(crew.taskId, seat.id)
  const proposals = context.crews.results(crew.taskId).filter((result) => result.kind === 'proposal' && result.round === crew.round && seats.some((seat) => seat.id === result.workerId))
  if (!proposals.length) {
    await context.finish(crew.taskId, 'failed', 'No council seat submitted a proposal.')
    return
  }
  shuffled(proposals).forEach((result, index) => {
    context.crews.updateResult(crew.taskId, result.id, { ...(result.payload as CrewProposal), label: proposalLabel(index) })
  })
  context.note(crew.taskId, 'done', `${proposals.length} proposal${proposals.length === 1 ? '' : 's'} in; authors hidden until the vote ends`)
  const jurors = crew.workflow.roles.juror ?? []
  if (proposals.length < 2 || !jurors.length) {
    await openSynthesis(context, crew)
    return
  }
  const next = context.setStage(crew.taskId, 'Vote')
  const entries = ballots(context, next)
  const head = context.task(crew.taskId)?.headCommit ?? context.taskBaseCommit(crew.taskId)
  await Promise.all(jurors.map((seat, index) => context.spawnWorker(crew.taskId, {
    role: 'juror', label: `Juror ${index + 1} · round ${next.round}`, seat,
    ...(head ? { inspectCommit: head } : {}),
    anvilContext: [`Rank these labels: ${entries.map((entry) => entry.label).join(', ')}`, ballotText(entries)]
  })))
}

async function openSynthesis(context: CrewPatternContext, crew: Crew): Promise<void> {
  const jurors = context.workersOf(crew.taskId, 'juror')
  for (const juror of jurors) await context.releaseWorker(crew.taskId, juror.id)
  const entries = ballots(context, crew)
  const votes = jurors.map((juror) => context.result<CrewVote>(crew.taskId, 'vote', juror.id, crew.round)).filter((vote): vote is CrewVote => Boolean(vote))
  const tally = bordaTally(entries.map((entry) => entry.label), votes)
  context.addResult(crew.taskId, 'score', { tally, votes: votes.length })
  const authors = entries.map((entry) => `${entry.label}: ${context.crews.worker(crew.taskId, entry.workerId)?.label ?? 'unknown'}`).join(', ')
  if (votes.length) context.note(crew.taskId, 'done', `Council vote: ${tally.map((entry) => `${entry.label} ${entry.points}`).join(', ')}`, `Authors: ${authors}`)
  const next = context.setStage(crew.taskId, 'Synthesis')
  const head = context.task(crew.taskId)?.headCommit ?? context.taskBaseCommit(crew.taskId)
  await context.spawnWorker(crew.taskId, {
    role: 'orchestrator', label: `Synthesis · round ${next.round}`,
    seat: next.workflow.roles.orchestrator?.[0] ?? context.fallbackSeat(next),
    ...(head ? { inspectCommit: head } : {}),
    anvilContext: [
      votes.length ? `Juror tally (Borda points, higher is better): ${tally.map((entry) => `${entry.label} ${entry.points}`).join(', ')}` : 'No votes were cast.',
      ballotText(entries),
      'Write the plan the builder will implement and submit it with anvil_submit_proposal, then end your turn.'
    ]
  })
}

async function build(context: CrewPatternContext, crew: Crew, synthesis: CrewWorker): Promise<void> {
  await context.releaseWorker(crew.taskId, synthesis.id)
  const plan = context.result<CrewProposal>(crew.taskId, 'proposal', synthesis.id, crew.round)
  const entries = ballots(context, crew)
  const fallback = entries[0]
  const text = plan ? `${plan.title}\n\n${plan.body}` : fallback ? `${fallback.title}\n\n${fallback.body}` : undefined
  if (!text) {
    await context.finish(crew.taskId, 'failed', 'The council produced no plan.')
    return
  }
  context.note(crew.taskId, 'done', `Council plan: ${(plan ?? fallback)!.title}`)
  await startBuild(context, context.crews.require(crew.taskId), [`## Council plan\nThe plan below is the council's words, not the user's. Implement it within the user's request.\n\n${text}`])
}

/** Routes council stages; returns true when it handled the worker. */
export async function councilFinished(context: CrewPatternContext, crew: Crew, worker: CrewWorker, exit: ExitInfo): Promise<boolean> {
  if (exit.cancelled) return true
  const key = `${crew.taskId}:${crew.round}:${crew.stage}`
  if (worker.role === 'seat' && crew.stage === 'Proposals') {
    if (context.workersOf(crew.taskId, 'seat').some((seat) => seat.status === 'running' || seat.status === 'queued') || advanced.has(key)) return true
    advanced.add(key)
    await openVote(context, crew)
    return true
  }
  if (worker.role === 'juror' && crew.stage === 'Vote') {
    if (context.workersOf(crew.taskId, 'juror').some((juror) => juror.status === 'running' || juror.status === 'queued') || advanced.has(key)) return true
    advanced.add(key)
    await openSynthesis(context, crew)
    return true
  }
  if (worker.role === 'orchestrator' && crew.stage === 'Synthesis') {
    await build(context, crew, worker)
    return true
  }
  return false
}

export async function startCouncil(context: CrewPatternContext, crew: Crew): Promise<void> {
  const next = context.setStage(crew.taskId, 'Proposals', crew.round + 1)
  const seats = next.workflow.roles.seat ?? []
  if (seats.length < 2) throw new Error('A council needs at least two seats')
  const head = context.task(crew.taskId)?.headCommit ?? context.taskBaseCommit(crew.taskId)
  if (!head) throw new Error('The crew has no checkout for the council')
  await Promise.all(seats.map((seat, index) => context.spawnWorker(crew.taskId, {
    role: 'seat', label: `Seat ${index + 1} · round ${next.round}`, seat, inspectCommit: head
  })))
}

/** Council: seats propose, jurors rank the anonymous proposals, the orchestrator synthesises, a builder implements. */
export const councilPattern: CrewPatternRunner = {
  start: startCouncil,
  async onWorkerFinished(context, crew, worker, exit) {
    if (await councilFinished(context, crew, worker, exit)) return
    if (worker.role !== 'builder' || exit.cancelled) return
    if (exit.code !== 0) {
      await context.finish(crew.taskId, 'failed', exit.error ?? 'The builder stopped before finishing.')
      return
    }
    await context.commitWork(crew.taskId)
    await context.complete(crew.taskId)
  },
  recipients: builderRecipients,
  onUserMessage: restartCycle
}
