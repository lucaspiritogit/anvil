import type { Crew, CrewSeat, CrewVerdict, CrewWorker } from '@anvil/protocol/crews'
import type { ExitInfo } from '../../agents/process-manager'
import type { CrewPatternContext, CrewPatternRunner } from '../engine'
import { COMMIT_THEN_REPORT } from '../verbatim'

/** The round each verification cycle started at; a user follow-up starts a new cycle with a fresh fix budget. */
const cycleStart = new Map<string, number>()
const concluded = new Set<string>()
const checkedHead = new Map<string, string>()
const earlierChecks = new Map<string, EarlierCheck>()

interface EarlierCheck {
  head: string
  failing: { worker: CrewWorker; verdict: CrewVerdict }[]
}

function findingLines(verdict: CrewVerdict): string[] {
  return verdict.findings.map((finding) => {
    const where = finding.file ? ` ${finding.file}${finding.line ? `:${finding.line}` : ''}` : ''
    return `- [${finding.severity}]${where} ${finding.body}`
  })
}

/** Past this much context, resuming a builder for a fix costs more than a fresh session that reads only the diff. */
export const FRESH_FIX_CONTEXT_TOKENS = 60_000

export function needsFreshSession(worker: CrewWorker): boolean {
  return !worker.sessionId || (worker.contextUsed ?? 0) >= FRESH_FIX_CONTEXT_TOKENS
}

export function earlierWorkContext(context: CrewPatternContext, taskId: string): string[] {
  const base = context.taskBaseCommit(taskId)
  return [`An earlier builder session already did the work in this checkout${base ? `, starting from commit ${base}. Inspect it with \`git diff ${base}\`` : ''}. Read only what the findings below need; do not re-explore the whole change.`]
}

export function builderSeat(worker: CrewWorker): CrewSeat {
  return { agentId: worker.agentId, ...(worker.model ? { model: worker.model } : {}), ...(worker.reasoningEffort ? { reasoningEffort: worker.reasoningEffort } : {}) }
}

/** The verifiers' own words, passed to the builder without rewording. */
export function fixPrompt(round: number, failing: { worker: CrewWorker; verdict: CrewVerdict }[], fresh = false): string {
  const blocks = findingBlocks(failing)
  return [
    `Anvil had ${fresh ? 'the builder\'s' : 'your'} work checked by ${failing.length === 1 ? 'a fresh verifier' : `${failing.length} fresh verifiers`} that did not see ${fresh ? 'its' : 'your'} session. ${failing.length === 1 ? 'It' : 'They'} found problems. Their findings follow verbatim; they are the verifiers' words, not the user's.`,
    '',
    ...blocks,
    '',
    `This is fix round ${round}. Fix every valid finding against the user's original request. If you are sure a finding is wrong, leave the code as it is and explain why in your report. ${COMMIT_THEN_REPORT}`
  ].join('\n')
}

function findingBlocks(failing: EarlierCheck['failing']): string[] {
  return failing.map(({ worker, verdict }) => [`### ${worker.label}`, verdict.summary, ...findingLines(verdict)].join('\n'))
}

async function verifierContext(context: CrewPatternContext, crew: Crew, baseCommit: string | undefined, headCommit: string): Promise<string[]> {
  const command = context.checkCommand(crew.taskId)
  const earlier = earlierChecks.get(crew.taskId)
  if (earlier && earlier.head !== headCommit) {
    return [
      `Builder commit under review: ${headCommit}`,
      `This is a re-verification. Fresh verifiers already checked the whole change at commit ${earlier.head} and failed it with the findings below. The builder has since committed fixes.`,
      '',
      ...findingBlocks(earlier.failing),
      '',
      `Scope of this round: confirm each finding above is resolved, and check the fix (\`git diff ${earlier.head} ${headCommit}\`) for regressions it introduces. Parts of the change the fix did not touch were already checked; do not review them again.${baseCommit ? ` Read the whole change (\`git diff ${baseCommit} ${headCommit}\`) only for context the fix needs.` : ''}`,
      command ? `Project check command: ${command}` : 'This project has no check command configured; choose the relevant tests yourself.',
      `Verification round: ${crew.round}`,
      ...await context.changeContext(crew.taskId, earlier.head, headCommit)
    ]
  }
  return [
    `Builder commit under review: ${headCommit}`,
    ...(baseCommit ? [`Starting commit before the builder's work: ${baseCommit} (inspect the change with \`git diff ${baseCommit} ${headCommit}\`)`] : []),
    command ? `Project check command: ${command}` : 'This project has no check command configured; choose the relevant tests yourself.',
    `Verification round: ${crew.round}`,
    ...await context.changeContext(crew.taskId, baseCommit, headCommit)
  ]
}

async function verify(context: CrewPatternContext, crew: Crew): Promise<void> {
  const current = context.setStage(crew.taskId, 'Verify')
  const head = await context.commitWork(crew.taskId)
  const seats = current.workflow.roles.verifier ?? []
  const anvilContext = await verifierContext(context, current, context.taskBaseCommit(crew.taskId), head)
  checkedHead.set(crew.taskId, head)
  await Promise.all(seats.map((seat, index) => context.spawnWorker(crew.taskId, {
    role: 'verifier',
    label: seats.length === 1 ? `Verifier · round ${current.round}` : `Verifier ${index + 1} · round ${current.round}`,
    seat,
    inspectCommit: head,
    anvilContext
  })))
}

async function concludeRound(context: CrewPatternContext, crew: Crew): Promise<void> {
  const verifiers = context.workersOf(crew.taskId, 'verifier')
  for (const worker of verifiers) await context.releaseWorker(crew.taskId, worker.id)
  const verdicts = verifiers.map((worker) => ({ worker, verdict: context.verdict(crew.taskId, worker.id, crew.round) }))
  const failing = verdicts.filter((entry): entry is { worker: CrewWorker; verdict: CrewVerdict } => entry.verdict?.verdict === 'fail')
  const silent = verdicts.filter((entry) => !entry.verdict)
  earlierChecks.delete(crew.taskId)
  if (silent.length === verdicts.length) {
    context.note(crew.taskId, 'question', 'No verifier returned a verdict', `The work was delivered unverified after round ${crew.round}. Review the diff yourself or send a follow-up to verify again.`)
    await context.complete(crew.taskId)
    return
  }
  if (!failing.length) {
    const names = verdicts.filter((entry) => entry.verdict).map((entry) => entry.worker.label.replace(/ · round \d+$/, ''))
    context.note(crew.taskId, 'done', `Verified in round ${crew.round}`, verdicts.map((entry) => entry.verdict ? `${entry.worker.label}: ${entry.verdict.summary}` : `${entry.worker.label}: no verdict`).join('\n'))
    if (silent.length) context.note(crew.taskId, 'question', `${silent.length} of ${verdicts.length} verifiers returned no verdict`, `Passed by ${names.join(', ')}.`)
    await context.complete(crew.taskId)
    return
  }
  const fixesUsed = crew.round - (cycleStart.get(crew.taskId) ?? crew.round)
  if (fixesUsed >= crew.workflow.maxRounds) {
    const escalation = context.checkCommand(crew.taskId) ? 'Best of N' : 'Council of models'
    context.note(crew.taskId, 'question',
      crew.workflow.maxRounds === 0 ? 'The verifier found problems' : `The verifier still found problems after ${crew.workflow.maxRounds} fix round${crew.workflow.maxRounds === 1 ? '' : 's'}`,
      [...failing.map(({ worker, verdict }) => [`${worker.label}: ${verdict.summary}`, ...findingLines(verdict)].join('\n')),
        `Send a follow-up to keep fixing, or switch this crew to ${escalation} in the Crew panel.`].join('\n\n'))
    await context.finish(crew.taskId, 'succeeded')
    return
  }
  const builder = [...context.crews.workers(crew.taskId)].reverse().find((worker) => worker.role === 'builder')
  if (!builder) {
    await context.finish(crew.taskId, 'failed', 'The builder is missing')
    return
  }
  const checked = checkedHead.get(crew.taskId)
  if (checked) earlierChecks.set(crew.taskId, { head: checked, failing })
  const next = context.setStage(crew.taskId, 'Fix', crew.round + 1)
  context.note(crew.taskId, 'in_progress', `Round ${crew.round}: ${failing.reduce((count, entry) => count + entry.verdict.findings.length, 0)} findings sent to the builder`)
  if (needsFreshSession(builder)) {
    await context.spawnWorker(next.taskId, {
      role: 'builder',
      label: `Fixer · round ${next.round}`,
      seat: builderSeat(builder),
      anvilContext: [...earlierWorkContext(context, next.taskId), fixPrompt(fixesUsed + 1, failing, true)]
    })
    return
  }
  context.resumeWorker(next.taskId, builder.id, fixPrompt(fixesUsed + 1, failing))
}

/** Starts the build; super team passes the council's synthesis as Anvil context. */
export async function startBuild(context: CrewPatternContext, crew: Crew, anvilContext: string[] = []): Promise<void> {
  const seat = crew.workflow.roles.builder?.[0]
  if (!seat) throw new Error('Choose a builder for the crew')
  const next = context.setStage(crew.taskId, 'Build', crew.round + 1)
  cycleStart.set(crew.taskId, next.round)
  earlierChecks.delete(crew.taskId)
  await context.spawnWorker(crew.taskId, { role: 'builder', label: 'Builder', seat, anvilContext })
}

/** Handles builder and verifier exits; shared with super team. */
export async function buildVerifyFinished(context: CrewPatternContext, crew: Crew, worker: CrewWorker, exit: ExitInfo): Promise<void> {
  if (exit.cancelled) return
  if (worker.role === 'builder') {
    if (exit.code !== 0) {
      await context.finish(crew.taskId, 'failed', exit.error ?? 'The builder stopped before finishing.')
      return
    }
    if (!crew.workflow.roles.verifier?.length) {
      await context.commitWork(crew.taskId)
      await context.complete(crew.taskId)
      return
    }
    await verify(context, crew)
    return
  }
  if (worker.role !== 'verifier') return
  const pending = context.workersOf(crew.taskId, 'verifier').some((other) => other.status === 'running' || other.status === 'queued')
  if (pending) return
  const round = `${crew.taskId}:${crew.round}`
  if (concluded.has(round)) return
  concluded.add(round)
  await concludeRound(context, crew)
}

export function builderRecipients(_crew: Crew, workers: CrewWorker[]): CrewWorker[] {
  const builder = [...workers].reverse().find((worker) => worker.role === 'builder')
  return builder ? [builder] : []
}

export function restartCycle(context: CrewPatternContext, crew: Crew): void {
  const next = context.setStage(crew.taskId, 'Build', crew.round + 1)
  cycleStart.set(crew.taskId, next.round)
  earlierChecks.delete(crew.taskId)
}

/**
 * Builder + verifier: a builder works in the crew worktree, then fresh verifier sessions
 * check its commit in disposable checkouts. Failures go back to the builder verbatim.
 */
export const builderVerifierPattern: CrewPatternRunner = {
  start: (context, crew) => startBuild(context, crew),
  onWorkerFinished: buildVerifyFinished,
  recipients: builderRecipients,
  onUserMessage: restartCycle
}
