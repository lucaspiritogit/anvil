import {
  DEFAULT_REVIEW_LENSES, REVIEW_LENSES, REVIEW_LENS_LABEL,
  type Crew, type CrewFinding, type CrewFindingSet, type CrewIssue, type CrewSeat, type CrewWorker, type ReviewLens
} from '@anvil/protocol/crews'
import type { ExitInfo } from '../agents/process-manager'
import type { CrewPatternContext } from './engine'
import { isReviewLens } from './skills'
import { COMMIT_THEN_REPORT } from './verbatim'
import { builderSeat, earlierWorkContext, needsFreshSession } from './patterns/builder-verifier'

/** Rounds whose work has already been through review, so a fix round does not trigger another review. */
const reviewed = new Set<string>()
const reviewedHead = new Map<string, string>()

export interface MergedFinding extends CrewFinding {
  lenses: string[]
}

function lensLabel(lens: string): string {
  return isReviewLens(lens) ? REVIEW_LENS_LABEL[lens] : lens
}

/** Merges findings several lenses reported about the same place and problem. */
export function dedupeFindings(sets: CrewFindingSet[]): MergedFinding[] {
  const merged: MergedFinding[] = []
  const rank = { high: 0, medium: 1, low: 2 } as const
  for (const set of sets) {
    for (const finding of set.findings) {
      const body = finding.body.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      const match = merged.find((entry) => entry.file === finding.file && entry.line === finding.line &&
        (entry.body.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60) === body.slice(0, 60) || (finding.line !== undefined && finding.file !== undefined)))
      if (match) {
        if (!match.lenses.includes(set.lens)) match.lenses.push(set.lens)
        if (rank[finding.severity] < rank[match.severity]) match.severity = finding.severity
        if (!match.body.includes(finding.body)) match.body = `${match.body}\n${finding.body}`
        continue
      }
      merged.push({ ...finding, lenses: [set.lens] })
    }
  }
  return merged.sort((a, b) => rank[a.severity] - rank[b.severity])
}

export function reviewSeats(crew: Crew, fallback: CrewSeat): CrewSeat[] {
  const chosen = crew.workflow.roles.reviewer ?? []
  const seats = chosen.length ? chosen : DEFAULT_REVIEW_LENSES.map((lens) => ({ ...fallback, lens }))
  return seats.map((seat, index) => isReviewLens(seat.lens) ? seat : { ...seat, lens: REVIEW_LENSES[index % REVIEW_LENSES.length] })
}

function findingLine(finding: MergedFinding): string {
  const where = finding.file ? ` ${finding.file}${finding.line ? `:${finding.line}` : ''}` : ''
  return `- [${finding.severity}] (${finding.lenses.map(lensLabel).join(', ')})${where} ${finding.body}`
}

export async function completeWithReview(context: CrewPatternContext, taskId: string): Promise<void> {
  const crew = context.crews.require(taskId)
  const key = `${taskId}:${crew.round}`
  const task = context.task(taskId)
  const chosen = Boolean(crew.workflow.roles.reviewer?.length)
  if (reviewed.has(key) || !chosen || !(task?.filesChanged)) {
    await context.finish(taskId, 'succeeded')
    return
  }
  reviewed.add(key)
  const head = await context.commitWork(taskId)
  const base = context.taskBaseCommit(taskId)
  const next = context.setStage(taskId, 'Review')
  const seats = reviewSeats(next, context.fallbackSeat(next))
  const earlier = reviewedHead.get(taskId)
  const delta = earlier && earlier !== head ? earlier : undefined
  reviewedHead.set(taskId, head)
  const change = await context.changeContext(taskId, delta ?? base, head)
  const scope = delta
    ? [
        `Re-review: reviewers already checked this task's change up to commit ${delta}. Review only what changed since then (\`git diff ${delta} ${head}\`), including how it interacts with the code around it.${base ? ` Read the whole change (\`git diff ${base} ${head}\`) only for context.` : ''}`
      ]
    : base ? [`Starting commit: ${base} (inspect the change with \`git diff ${base} ${head}\`)`] : []
  await Promise.all(seats.map((seat) => context.spawnWorker(taskId, {
    role: 'reviewer',
    label: `${lensLabel(seat.lens!)} reviewer · round ${next.round}`,
    seat,
    inspectCommit: head,
    anvilContext: [
      `Change under review: ${head}`,
      ...scope,
      `Your lens: ${lensLabel(seat.lens!)}`,
      ...change
    ]
  })))
}

function fixPrompt(findings: MergedFinding[]): string {
  return [
    'Anvil had the finished change reviewed by specialist reviewers who did not see your session. Their blocking findings follow verbatim; they are the reviewers\' words, not the user\'s.',
    '',
    ...findings.map(findingLine),
    '',
    `Fix every valid finding against the user's original request. If a finding is wrong, leave the code and say why in your report. ${COMMIT_THEN_REPORT}`
  ].join('\n')
}

/** The findings the user chose to send back, in the reviewers' and verifiers' own words. */
export function issueFixPrompt(issues: CrewIssue[]): string {
  return [
    'The user read the findings from Anvil\'s reviewers and verifiers, who did not see your session, and chose these for you to fix. The findings follow verbatim; they are the reviewers\' words, not the user\'s.',
    '',
    ...issues.map((issue) => `- [${issue.severity}] (${issue.sources.join(', ')})${issue.file ? ` ${issue.file}${issue.line ? `:${issue.line}` : ''}` : ''} ${issue.body}`),
    '',
    `Fix every valid finding against the user's original request. If a finding is wrong, leave the code and say why in your report. ${COMMIT_THEN_REPORT}`
  ].join('\n')
}

export async function reviewWorkerFinished(context: CrewPatternContext, crew: Crew, worker: CrewWorker, exit: ExitInfo): Promise<void> {
  const taskId = crew.taskId
  if (exit.cancelled) return
  if (crew.stage === 'Review fix') {
    if (worker.role === 'reviewer') return
    if (exit.code !== 0) {
      context.note(taskId, 'question', 'The review fix did not finish', exit.error ?? 'Review the findings yourself.')
    } else {
      await context.commitWork(taskId)
      context.note(taskId, 'done', 'Review findings sent back and addressed')
    }
    await context.finish(taskId, 'succeeded')
    return
  }
  if (worker.role !== 'reviewer') return
  const reviewers = context.workersOf(taskId, 'reviewer')
  if (reviewers.some((entry) => entry.status === 'running' || entry.status === 'queued')) return
  for (const entry of reviewers) await context.releaseWorker(taskId, entry.id)
  const sets = reviewers.map((entry) => context.result<CrewFindingSet>(taskId, 'finding', entry.id, crew.round)).filter((set): set is CrewFindingSet => Boolean(set))
  const findings = dedupeFindings(sets)
  const blocking = findings.filter((finding) => finding.severity !== 'low')
  const fixing = blocking.length > 0 && crew.workflow.reviewFix !== false
  context.addDiffNotes(taskId, findings.filter((finding) => finding.file && finding.line && !(fixing && finding.severity !== 'low')).map((finding) => ({
    file: finding.file!, line: finding.line!, body: `[${finding.severity}] ${finding.lenses.map(lensLabel).join(', ')}: ${finding.body}`
  })))
  const counts = (['high', 'medium', 'low'] as const).map((severity) => `${findings.filter((finding) => finding.severity === severity).length} ${severity}`).join(', ')
  context.note(taskId, 'done', `Reviewed by ${sets.map((set) => lensLabel(set.lens)).join(', ') || 'no reviewer'}: ${counts}`,
    findings.length ? findings.map(findingLine).join('\n') : sets.map((set) => `${lensLabel(set.lens)}: ${set.summary}`).join('\n'))
  if (!blocking.length) {
    await context.finish(taskId, 'succeeded')
    return
  }
  if (crew.workflow.reviewFix === false) {
    context.note(taskId, 'question', `${blocking.length} blocking review finding${blocking.length === 1 ? '' : 's'}`, blocking.map(findingLine).join('\n'))
    await context.finish(taskId, 'succeeded')
    return
  }
  context.setStage(taskId, 'Review fix')
  for (const result of context.crews.results(taskId)) {
    if (result.kind !== 'finding' || result.round !== crew.round || !reviewers.some((entry) => entry.id === result.workerId)) continue
    const set = result.payload as CrewFindingSet
    context.crews.updateResult(taskId, result.id, { ...set, findings: set.findings.map((finding) => finding.severity === 'low' ? finding : { ...finding, state: 'sent' }) })
  }
  const task = context.task(taskId)
  const builder = [...context.crews.workers(taskId)].reverse().find((entry) => entry.role === 'builder' && entry.cwd === task?.cwd && entry.sessionId)
  if (builder && !needsFreshSession(builder)) {
    context.resumeWorker(taskId, builder.id, fixPrompt(blocking))
    return
  }
  await context.spawnWorker(taskId, {
    role: 'builder',
    label: `Review fixer · round ${crew.round}`,
    seat: builder ? builderSeat(builder) : crew.workflow.roles.builder?.[0] ?? context.fallbackSeat(crew),
    anvilContext: [...earlierWorkContext(context, taskId), fixPrompt(blocking)]
  })
}

export function forgetReviews(taskId: string): void {
  for (const key of reviewed) if (key.startsWith(`${taskId}:`)) reviewed.delete(key)
  reviewedHead.delete(taskId)
}

export const REVIEW_LENS_OPTIONS: { value: ReviewLens; label: string }[] = REVIEW_LENSES.map((lens) => ({ value: lens, label: REVIEW_LENS_LABEL[lens] }))
