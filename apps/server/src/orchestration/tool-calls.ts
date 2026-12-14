import { randomUUID } from 'node:crypto'
import { MAX_CREW_NOTES_LENGTH, type CrewFindingSet, type CrewLanePlan, type CrewProposal, type CrewVerdict, type CrewWorker } from '@anvil/protocol/crews'
import type { Task } from '@anvil/protocol/types'
import type { CrewPatternContext } from './engine'
import { parseFindingSet, parseLanePlan, parseProposal, parseTriage, parseVerdict } from './results'
import { recordTriage } from './triage'
import { parseQuestions } from './questions'
import { castVote } from './patterns/council'

function once(context: CrewPatternContext, taskId: string, kind: Parameters<CrewPatternContext['result']>[1], worker: CrewWorker, round: number, what: string): void {
  if (context.result(taskId, kind, worker.id, round)) throw new Error(`You already submitted ${what} for this round`)
}

/** Handles a crew worker's tool call; every structured result is validated before it is stored. */
export function handleCrewTool(
  context: CrewPatternContext,
  worker: CrewWorker,
  name: string,
  args: Record<string, unknown>,
  task: Task | undefined,
  broadcast: () => void
): unknown {
  const { crews } = context
  const taskId = worker.taskId
  const crew = crews.require(taskId)
  const sources = [crew.userRequest, ...crews.messages(taskId).map((message) => message.text)]
  switch (name) {
    case 'anvil_ask_user': {
      const questions = parseQuestions(args)
      const groupId = randomUUID()
      for (const entry of questions) crews.addItem(taskId, { workerId: worker.id, kind: 'question', title: entry.question, groupId, ...(entry.options ? { options: entry.options } : {}) })
      broadcast()
      const many = questions.length > 1
      return { ok: true, note: `The ${many ? 'questions are' : 'question is'} on the checklist. Continue on a safe assumption; the ${many ? 'answers' : 'reply'} will arrive as a new message once the user answers.` }
    }
    case 'anvil_report': {
      const summary = String(args.summary ?? '').trim()
      if (!summary) throw new Error('Report a non-empty summary')
      const kind = args.status === 'done' ? 'done' : 'in_progress'
      const title = `${worker.label}: ${summary.split('\n')[0].slice(0, 160)}`
      const existing = crews.items(taskId).find((item) => item.workerId === worker.id && item.kind === 'in_progress')
      if (existing) crews.updateItem(taskId, existing.id, { kind, title, body: summary, ...(kind === 'done' ? { resolvedAt: Date.now() } : {}) })
      else crews.addItem(taskId, { workerId: worker.id, kind, title, body: summary })
      broadcast()
      return { ok: true }
    }
    case 'anvil_write_notes': {
      if (worker.assignment.duty !== 'route') throw new Error('Only the orchestrator that receives user messages keeps notes')
      if (typeof args.notes !== 'string') throw new Error('notes must be a string')
      const notes = args.notes.trim()
      if (notes.length > MAX_CREW_NOTES_LENGTH) throw new Error(`Your notes are ${notes.length} characters; the limit is ${MAX_CREW_NOTES_LENGTH}. Shorten them and call anvil_write_notes again with the whole document.`)
      crews.setNotes(taskId, notes || undefined)
      broadcast()
      return { ok: true, characters: notes.length }
    }
    case 'anvil_submit_verdict': {
      once(context, taskId, 'verdict', worker, crew.round, 'a verdict')
      const verdict: CrewVerdict = parseVerdict(args)
      context.addResult(taskId, 'verdict', verdict, worker.id)
      return { ok: true, note: 'Verdict recorded. End your turn now.' }
    }
    case 'anvil_choose_pattern': {
      if (crew.stage !== 'Triage' || worker.role !== 'orchestrator') throw new Error('Triage is not running')
      once(context, taskId, 'triage', worker, crew.round, 'a triage decision')
      const triage = recordTriage(context, crew, worker.id, parseTriage(args, sources), task)
      return { ok: true, pattern: triage.pattern, ...(triage.adjusted ? { note: triage.adjusted } : {}), next: 'End your turn now.' }
    }
    case 'anvil_define_lanes': {
      if (crew.stage !== 'Plan' || worker.role !== 'orchestrator') throw new Error('Anvil is not asking for lanes now')
      once(context, taskId, 'lane_plan', worker, crew.round, 'lanes')
      const plan: CrewLanePlan = parseLanePlan(args, sources)
      context.addResult(taskId, 'lane_plan', plan, worker.id)
      return { ok: true, lanes: plan.lanes.length, next: 'End your turn now.' }
    }
    case 'anvil_submit_findings': {
      once(context, taskId, 'finding', worker, crew.round, 'findings')
      const set: CrewFindingSet = parseFindingSet(args, worker.lens ?? 'edge-cases')
      context.addResult(taskId, 'finding', set, worker.id)
      return { ok: true, note: 'Findings recorded. End your turn now.' }
    }
    case 'anvil_submit_proposal': {
      const synthesis = worker.role === 'orchestrator'
      if (synthesis ? crew.stage !== 'Synthesis' : crew.stage !== 'Proposals') throw new Error('Anvil is not collecting proposals now')
      once(context, taskId, 'proposal', worker, crew.round, 'a proposal')
      const proposal: CrewProposal = { ...parseProposal(args), ...(synthesis ? { synthesis: true } : {}) }
      context.addResult(taskId, 'proposal', proposal, worker.id)
      return { ok: true, note: 'Proposal recorded. End your turn now.' }
    }
    case 'anvil_cast_vote': {
      if (crew.stage !== 'Vote' || worker.role !== 'juror') throw new Error('Voting is not open')
      once(context, taskId, 'vote', worker, crew.round, 'a vote')
      castVote(context, crew, worker, args)
      return { ok: true, note: 'Vote recorded. End your turn now.' }
    }
    default:
      throw new Error(`Unknown crew tool: ${name}`)
  }
}
