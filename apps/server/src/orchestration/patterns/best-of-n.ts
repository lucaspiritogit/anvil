import type { Crew, CrewScore, CrewWorker } from '@anvil/protocol/crews'
import type { CrewPatternContext, CrewPatternRunner } from '../engine'

const scoring = new Set<string>()

/** Checks first, then the eval command, then the smallest diff, then whoever finished first. */
export function rankScores(scores: (CrewScore & { endedAt?: number })[]): CrewScore[] {
  const passed = (value: boolean | undefined): number => value === false ? 0 : 1
  return [...scores].filter((score) => score.changed).sort((a, b) =>
    passed(b.checkPassed) - passed(a.checkPassed) ||
    passed(b.evalPassed) - passed(a.evalPassed) ||
    (a.additions + a.deletions) - (b.additions + b.deletions) ||
    (a.endedAt ?? 0) - (b.endedAt ?? 0))
}

function describe(score: CrewScore): string {
  const checks = score.checkPassed === undefined ? 'no checks' : score.checkPassed ? 'checks passed' : 'checks failed'
  const evals = score.evalPassed === undefined ? '' : score.evalPassed ? ', eval passed' : ', eval failed'
  return `${checks}${evals}, +${score.additions} −${score.deletions} in ${score.filesChanged} file${score.filesChanged === 1 ? '' : 's'}`
}

async function scoreCandidate(context: CrewPatternContext, crew: Crew, worker: CrewWorker): Promise<CrewScore & { endedAt?: number }> {
  const base = { workerId: worker.id, additions: 0, deletions: 0, filesChanged: 0, changed: false, endedAt: worker.endedAt }
  if (worker.status !== 'succeeded') return { ...base, output: worker.error ?? 'The candidate did not finish.' }
  const delivery = await context.commitWorker(crew.taskId, worker.id)
  const score: CrewScore & { endedAt?: number } = {
    ...base, headCommit: delivery.headCommit, changed: delivery.hasChanges,
    additions: delivery.additions, deletions: delivery.deletions, filesChanged: delivery.filesChanged
  }
  if (!delivery.hasChanges || !worker.cwd) return score
  const outputs: string[] = []
  const check = context.checkCommand(crew.taskId)
  if (check) {
    const result = await context.runCommand(check, worker.cwd)
    score.checkPassed = result.ok
    outputs.push(`$ ${check}\n${result.output.split('\n').slice(-15).join('\n')}`)
  }
  const evaluation = crew.workflow.evalCommand?.trim()
  if (evaluation) {
    const result = await context.runCommand(evaluation, worker.cwd)
    score.evalPassed = result.ok
    outputs.push(`$ ${evaluation}\n${result.output.split('\n').slice(-15).join('\n')}`)
  }
  if (outputs.length) score.output = outputs.join('\n\n')
  return score
}

async function conclude(context: CrewPatternContext, crew: Crew): Promise<void> {
  const candidates = context.workersOf(crew.taskId, 'candidate')
  context.setStage(crew.taskId, 'Score')
  const scores: (CrewScore & { endedAt?: number })[] = []
  for (const worker of candidates) scores.push(await scoreCandidate(context, crew, worker))
  const ranked = rankScores(scores)
  const winner = ranked[0]
  for (const score of scores) {
    const { endedAt: _endedAt, ...stored } = score
    context.addResult(crew.taskId, 'score', { ...stored, ...(winner && score.workerId === winner.workerId ? { winner: true } : {}) }, score.workerId)
  }
  for (const worker of candidates) await context.releaseWorker(crew.taskId, worker.id)
  if (!winner?.headCommit) {
    await context.finish(crew.taskId, 'failed', 'No candidate produced a change.')
    return
  }
  await context.resetCrewBranch(crew.taskId, winner.headCommit)
  const label = (workerId: string) => candidates.find((worker) => worker.id === workerId)?.label ?? 'Candidate'
  context.note(crew.taskId, 'done', `Best of ${candidates.length}: ${label(winner.workerId)} won`,
    scores.map((score) => `${label(score.workerId)}: ${score.changed ? describe(score) : score.output ?? 'no change'}`).join('\n'))
  if (winner.checkPassed === false) context.note(crew.taskId, 'question', 'No candidate passed the checks', 'Anvil kept the closest attempt. Review it, pick another in the Crew panel, or send a follow-up.')
  await context.complete(crew.taskId)
}

/** Keeps another candidate after the crew stopped; its branch is still there. */
export async function pickCandidate(context: CrewPatternContext, taskId: string, workerId: string): Promise<void> {
  const results = context.crews.results(taskId).filter((result) => result.kind === 'score')
  const chosen = [...results].reverse().find((result) => result.workerId === workerId)
  const score = chosen?.payload as CrewScore | undefined
  if (!chosen || !score?.headCommit || !score.changed) throw new Error('That candidate has no change to keep')
  await context.resetCrewBranch(taskId, score.headCommit)
  for (const result of results.filter((entry) => entry.round === chosen.round)) {
    const payload = result.payload as CrewScore
    context.crews.updateResult(taskId, result.id, { ...payload, winner: result.id === chosen.id })
  }
  const worker = context.crews.worker(taskId, workerId)
  context.note(taskId, 'done', `You kept ${worker?.label ?? 'another candidate'}`)
}

/** Best of N: the same request goes to several candidates in separate worktrees; checks pick the winner. */
export const bestOfNPattern: CrewPatternRunner = {
  async start(context, crew) {
    const next = context.setStage(crew.taskId, 'Build', crew.round + 1)
    const seats = next.workflow.roles.candidate ?? []
    if (seats.length < 2) throw new Error('Best of N needs at least two candidates')
    await Promise.all(seats.map((seat, index) => context.spawnWorker(crew.taskId, {
      role: 'candidate', label: `Candidate ${index + 1} · round ${next.round}`, seat, isolate: true,
      anvilContext: [context.checkCommand(crew.taskId) ? `Anvil scores your attempt with: ${context.checkCommand(crew.taskId)}${next.workflow.evalCommand ? ` and ${next.workflow.evalCommand}` : ''}` : 'This project has no check command; the smallest correct change wins.']
    })))
  },
  async onWorkerFinished(context, crew, worker, exit) {
    if (worker.role !== 'candidate' || exit.cancelled) return
    if (context.workersOf(crew.taskId, 'candidate').some((entry) => entry.status === 'running' || entry.status === 'queued')) return
    const key = `${crew.taskId}:${crew.round}`
    if (scoring.has(key)) return
    scoring.add(key)
    await conclude(context, crew)
  },
  recipients: () => []
}
