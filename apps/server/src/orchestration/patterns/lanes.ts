import type { Crew, CrewLanePlan, CrewWorker } from '@anvil/protocol/crews'
import type { CrewPatternContext, CrewPatternRunner } from '../engine'
import { repositoryParts } from '../triage'

/** Lanes still to merge, kept while a repair agent resolves a conflict. */
const pendingMerges = new Map<string, string[]>()
const outOfLane = new Map<string, string[]>()
const integrating = new Set<string>()

function inLane(file: string, paths: string[]): boolean {
  return paths.some((path) => file === path || file.startsWith(`${path}/`))
}

async function fallback(context: CrewPatternContext, crew: Crew, reason: string): Promise<void> {
  const pattern = crew.workflow.roles.verifier?.length ? 'builder-verifier' : 'single'
  const builder = crew.workflow.roles.builder?.[0] ?? crew.workflow.roles.lane?.[0]
  if (builder && !crew.workflow.roles.builder?.length) context.crews.update(crew.taskId, { workflow: { ...crew.workflow, roles: { ...crew.workflow.roles, builder: [builder] } } })
  await context.switchPattern(crew.taskId, pattern, reason)
}

async function startLanes(context: CrewPatternContext, crew: Crew, plan: CrewLanePlan): Promise<void> {
  const next = context.setStage(crew.taskId, 'Build')
  const seats = next.workflow.roles.lane?.length ? next.workflow.roles.lane : [context.fallbackSeat(next)]
  const others = (index: number) => plan.lanes.filter((_, position) => position !== index).map((lane) => `${lane.name} (${lane.paths.join(', ')})`).join('; ')
  await Promise.all(plan.lanes.map((lane, index) => context.spawnWorker(crew.taskId, {
    role: 'lane', label: `Lane: ${lane.name}`, seat: seats[index % seats.length], isolate: true,
    quotes: lane.quotes, summary: lane.summary || undefined, brief: lane.brief, scope: lane.paths,
    anvilContext: [`Other lanes, built at the same time by other agents: ${others(index) || 'none'}`]
  })))
}

async function mergeNext(context: CrewPatternContext, crew: Crew): Promise<void> {
  const queue = pendingMerges.get(crew.taskId) ?? []
  while (queue.length) {
    const workerId = queue.shift()!
    const worker = context.crews.worker(crew.taskId, workerId)
    if (!worker) continue
    const merged = await context.mergeWorker(crew.taskId, workerId, `Merge ${worker.label}`)
    if (merged.status === 'merged') {
      context.recordEvent(crew.taskId, `Merged ${worker.label}.`)
      continue
    }
    pendingMerges.set(crew.taskId, queue)
    context.note(crew.taskId, 'in_progress', `${worker.label} conflicts in ${merged.files.length} file${merged.files.length === 1 ? '' : 's'}; a repair agent is resolving them`)
    await context.spawnWorker(crew.taskId, {
      role: 'builder', label: `Merge repair: ${worker.label.replace(/^Lane: /, '')}`,
      seat: crew.workflow.roles.builder?.[0] ?? crew.workflow.roles.lane?.[0] ?? context.fallbackSeat(crew),
      skill: 'merge-repair',
      cwd: context.mergeCwd(crew.taskId),
      anvilContext: [`Merging ${worker.label} stopped on conflicts in: ${merged.files.join(', ')}`]
    })
    return
  }
  pendingMerges.delete(crew.taskId)
  const lanes = context.workersOf(crew.taskId, 'lane', crew.round)
  for (const lane of lanes) await context.releaseWorker(crew.taskId, lane.id, true)
  await context.commitWork(crew.taskId)
  const stray = outOfLane.get(crew.taskId) ?? []
  outOfLane.delete(crew.taskId)
  if (stray.length) context.note(crew.taskId, 'question', `${stray.length} file${stray.length === 1 ? '' : 's'} changed outside their lane`, stray.join('\n'))
  context.note(crew.taskId, 'done', `Integrated ${lanes.filter((lane) => lane.status === 'succeeded').length} lanes`)
  await context.complete(crew.taskId)
}

async function integrate(context: CrewPatternContext, crew: Crew, lanes: CrewWorker[]): Promise<void> {
  context.setStage(crew.taskId, 'Integrate')
  const queue: string[] = []
  const stray: string[] = []
  for (const lane of lanes) {
    if (lane.status !== 'succeeded') {
      context.note(crew.taskId, 'question', `${lane.label} did not finish`, lane.error ?? 'Its work is not merged.')
      continue
    }
    const delivery = await context.commitWorker(crew.taskId, lane.id)
    if (!delivery.hasChanges) continue
    const base = context.workerBaseCommit(crew.taskId, lane.id)
    if (base) {
      for (const file of await context.changedFiles(crew.taskId, base, delivery.headCommit)) {
        if (!inLane(file, lane.assignment.scope ?? [])) stray.push(`${lane.label}: ${file}`)
      }
    }
    queue.push(lane.id)
  }
  if (!queue.length) {
    await context.finish(crew.taskId, 'failed', 'No lane produced a change.')
    return
  }
  pendingMerges.set(crew.taskId, queue)
  outOfLane.set(crew.taskId, stray)
  await mergeNext(context, crew)
}

/** Lanes: the orchestrator splits the work by path, lane builders work in parallel, Anvil merges them. */
export const lanesPattern: CrewPatternRunner = {
  async start(context, crew) {
    const next = context.setStage(crew.taskId, 'Plan', crew.round + 1)
    const task = context.task(crew.taskId)
    const base = context.taskBaseCommit(crew.taskId)
    if (!task || !base) throw new Error('The crew has no checkout to plan from')
    const parts = repositoryParts(task.cwd)
    await context.spawnWorker(crew.taskId, {
      role: 'orchestrator', label: `Lane planner · round ${next.round}`,
      seat: next.workflow.roles.orchestrator?.[0] ?? context.fallbackSeat(next),
      inspectCommit: base,
      anvilContext: [
        `Repository parts: ${parts.length ? parts.join(', ') : 'none found'}`,
        `Lane builders available: ${next.workflow.roles.lane?.length ?? 1}. Call anvil_define_lanes once, then end your turn.`
      ]
    })
  },
  async onWorkerFinished(context, crew, worker, exit) {
    if (exit.cancelled) return
    if (worker.role === 'orchestrator' && crew.stage === 'Plan') {
      await context.releaseWorker(crew.taskId, worker.id)
      const plan = context.result<CrewLanePlan>(crew.taskId, 'lane_plan', worker.id, crew.round)
      if (!plan) return fallback(context, crew, 'The planner did not define lanes, so Anvil uses one builder.')
      if (plan.lanes.length < 2) return fallback(context, crew, 'The planner found no parts that can be built separately, so Anvil uses one builder. Sequential work gets worse with more agents.')
      context.note(crew.taskId, 'done', `Planned ${plan.lanes.length} lanes`, plan.lanes.map((lane) => `${lane.name}: ${lane.paths.join(', ')}`).join('\n'))
      await startLanes(context, crew, plan)
      return
    }
    if (worker.role === 'lane') {
      const lanes = context.workersOf(crew.taskId, 'lane')
      if (lanes.some((lane) => lane.status === 'running' || lane.status === 'queued')) return
      const key = `${crew.taskId}:${crew.round}`
      if (integrating.has(key)) return
      integrating.add(key)
      await integrate(context, crew, lanes)
      return
    }
    if (worker.role === 'builder' && crew.stage === 'Integrate') {
      const merged = await context.concludeMerge(crew.taskId)
      if (merged.unresolved.length || exit.code !== 0) {
        context.note(crew.taskId, 'question', 'The merge repair left conflicts', merged.unresolved.join('\n') || exit.error || (context.mergeCwd(crew.taskId) ? 'The lanes are kept on their own branches.' : 'Resolve them in the task worktree.'))
        await context.finish(crew.taskId, 'failed', 'Lane merge conflicts are unresolved.')
        return
      }
      context.recordEvent(crew.taskId, `${worker.label} resolved the conflicts.`)
      await mergeNext(context, crew)
    }
  },
  recipients: () => []
}
