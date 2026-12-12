import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CREW_PATTERN_LABEL, DEFAULT_REVIEW_LENSES,
  type Crew, type CrewSignals, type CrewTriage, type CrewWorker
} from '@anvil/protocol/crews'
import type { Task } from '@anvil/protocol/types'
import type { ExitInfo } from '../agents/process-manager'
import type { CrewPatternContext } from './engine'
import type { TriageChoice } from './results'

const IGNORED_PARTS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor', 'tmp', 'temp', 'public', 'assets', 'static', 'test-results'])
const DESIGN_WORDS = /\b(design|mock-?up|wireframe|layout|look and feel|visual|figma|frame|brand|styl(?:e|ing)|redesign|ux|ui)\b/i

function expandWorkspaceGlob(root: string, pattern: string): string[] {
  const clean = pattern.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!clean.endsWith('/*')) return existsSync(join(root, clean)) ? [clean] : []
  const parent = clean.slice(0, -2)
  try {
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => `${parent}/${entry.name}`)
  } catch {
    return []
  }
}

/** The parts of a repository that could be built independently: workspace packages, else top-level folders. */
export function repositoryParts(root: string): string[] {
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { workspaces?: string[] | { packages?: string[] } }
    const globs = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages
    if (globs?.length) {
      const parts = globs.flatMap((glob) => expandWorkspaceGlob(root, glob))
      if (parts.length) return [...new Set(parts)].sort()
    }
  } catch {}
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !IGNORED_PARTS.has(entry.name))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

export function computeSignals(input: { root?: string; request: string; checkCommand?: string; images: number }): CrewSignals {
  const parts = input.root ? repositoryParts(input.root) : []
  const lower = input.request.toLowerCase()
  const mentionedParts = parts.filter((part) => {
    const name = part.split('/').at(-1)!.toLowerCase()
    return lower.includes(part.toLowerCase()) || new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(lower)
  })
  return {
    hasCheckCommand: Boolean(input.checkCommand?.trim()),
    parts,
    mentionedParts,
    requestWords: input.request.trim() ? input.request.trim().split(/\s+/).length : 0,
    fileReferences: (input.request.match(/(?:^|\s)@[\w./-]+/g) ?? []).length,
    images: input.images,
    designRequest: DESIGN_WORDS.test(input.request)
  }
}

export function signalLines(signals: CrewSignals, checkCommand?: string): string[] {
  return [
    `Signal: check command ${signals.hasCheckCommand ? `configured (\`${checkCommand}\`), so best of N can score attempts` : 'not configured, so best of N is not possible'}.`,
    `Signal: repository parts: ${signals.parts.length ? signals.parts.join(', ') : 'none found'}.`,
    `Signal: parts the request names: ${signals.mentionedParts.length ? signals.mentionedParts.join(', ') : 'none'}.`,
    `Signal: the request is ${signals.requestWords} words, with ${signals.fileReferences} @-referenced file${signals.fileReferences === 1 ? '' : 's'} and ${signals.images} image${signals.images === 1 ? '' : 's'}.`,
    `Signal: ${signals.designRequest ? 'the request reads as design or visual work' : 'no design or visual wording'}.`
  ]
}

const signalsByTask = new Map<string, CrewSignals>()

function crewSignals(context: CrewPatternContext, crew: Crew): CrewSignals {
  const task = context.task(crew.taskId)
  const request = [crew.userRequest, ...context.crews.messages(crew.taskId).filter((message) => !message.targets.length).map((message) => message.text)].join('\n\n')
  const signals = computeSignals({ root: task?.cwd, request, checkCommand: context.checkCommand(crew.taskId), images: context.imageCount(crew.taskId) })
  signalsByTask.set(crew.taskId, signals)
  return signals
}

/** The signals the orchestrator reads when it triages while handing the request to the crew. */
export function routerTriageLines(context: CrewPatternContext, crew: Crew): string[] {
  return signalLines(crewSignals(context, crew), context.checkCommand(crew.taskId))
}

export async function startTriage(context: CrewPatternContext, crew: Crew): Promise<void> {
  const task = context.task(crew.taskId)
  const base = context.taskBaseCommit(crew.taskId)
  if (!task || !base) throw new Error('The crew has no checkout to triage')
  const next = context.setStage(crew.taskId, 'Triage', crew.round + 1)
  const checkCommand = context.checkCommand(crew.taskId)
  const signals = crewSignals(context, crew)
  await context.spawnWorker(crew.taskId, {
    role: 'orchestrator',
    label: `Triage · round ${next.round}`,
    seat: next.workflow.roles.orchestrator?.[0] ?? context.fallbackSeat(next),
    inspectCommit: base,
    skill: 'triage',
    anvilContext: signalLines(signals, checkCommand)
  })
}

/** Stores the triage decision after code applies the rules the model cannot overrule. */
export function recordTriage(context: CrewPatternContext, crew: Crew, workerId: string, choice: TriageChoice, task: Task | undefined): CrewTriage {
  const signals = signalsByTask.get(crew.taskId) ?? computeSignals({ root: task?.cwd, request: crew.userRequest, checkCommand: context.checkCommand(crew.taskId), images: 0 })
  let pattern = choice.pattern
  let adjusted: string | undefined
  if (pattern === 'best-of-n' && !signals.hasCheckCommand) {
    pattern = 'council'
    adjusted = 'Best of N needs a check command to score attempts, so Anvil uses a council instead.'
  } else if (pattern === 'lanes' && signals.parts.length < 2) {
    pattern = 'builder-verifier'
    adjusted = 'Lanes need at least two parts of the repository, so Anvil uses builder + verifier instead.'
  }
  const triage: CrewTriage = { ...choice, pattern, signals, ...(adjusted ? { adjusted } : {}) }
  context.addResult(crew.taskId, 'triage', triage, workerId)
  return triage
}

export async function triageWorkerFinished(context: CrewPatternContext, crew: Crew, worker: CrewWorker, exit: ExitInfo): Promise<void> {
  if (worker.role !== 'orchestrator' || exit.cancelled) return
  await context.releaseWorker(crew.taskId, worker.id)
  const triage = context.result<CrewTriage>(crew.taskId, 'triage', worker.id, crew.round)
  signalsByTask.delete(crew.taskId)
  if (!triage) {
    const fallback = crew.workflow.roles.verifier?.length ? 'builder-verifier' : 'single'
    await context.switchPattern(crew.taskId, fallback, `Triage did not decide${exit.error ? ` (${exit.error})` : ''}, so Anvil uses ${CREW_PATTERN_LABEL[fallback]}.`)
    return
  }
  await applyTriage(context, crew, triage)
}

/** Starts the pattern triage chose, or waits for the user to confirm it. */
export async function applyTriage(context: CrewPatternContext, crew: Crew, triage: CrewTriage): Promise<void> {
  signalsByTask.delete(crew.taskId)
  let workflow = crew.workflow
  if (triage.reviewers && !workflow.roles.reviewer?.length) {
    const seat = context.fallbackSeat(crew)
    workflow = { ...workflow, roles: { ...workflow.roles, reviewer: DEFAULT_REVIEW_LENSES.map((lens) => ({ ...seat, lens })) } }
    context.crews.update(crew.taskId, { workflow })
  }
  const title = `Triage: ${triage.complexity} → ${CREW_PATTERN_LABEL[triage.pattern]}${triage.reviewers ? ' + reviewers' : ''}`
  const body = [...triage.reasons.map((reason) => `- ${reason}`), ...(triage.adjusted ? [triage.adjusted] : [])].join('\n')
  if (workflow.confirmTriage) {
    context.crews.update(crew.taskId, { status: 'waiting', stage: 'Confirm' })
    context.note(crew.taskId, 'question', `${title}. Accept it or pick another pattern in the Crew panel.`, body)
    return
  }
  await context.switchPattern(crew.taskId, triage.pattern, `${title}\n${body}`)
}
