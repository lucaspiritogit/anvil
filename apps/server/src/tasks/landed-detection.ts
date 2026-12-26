import type { Project, Task } from '@anvil/protocol/types'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import type { GitDeliveryManager } from '../git'
import type { Store } from '../store'
import { shipTargetBranch } from './ship-target'
import { taskOperationActive, withTaskOperation } from './operations'

export interface LandedTask {
  task: Task
  targetBranch: string
  origin: boolean
  landedCommit?: string
}

export type MarkShippedResult = { status: 'shipped'; landed: LandedTask } | { status: 'already_shipped'; task: Task }

export function landedCandidate(task: Task): boolean {
  return task.status === 'succeeded' && task.deliveryStatus === 'reviewable' && !isLocalTask(task) &&
    task.settledAt === undefined && Boolean(task.projectId && task.branchName && task.headCommit) &&
    task.headCommit !== task.baseCommit
}

function recordLanded(store: Store, task: Task, targetBranch: string, origin: boolean, landedCommit?: string): Task | undefined {
  return store.updateTask(task.id, {
    deliveryStatus: 'approved',
    reviewedAt: Date.now(),
    deliveryError: undefined,
    shippedBranch: targetBranch,
    pushedCommit: origin ? landedCommit ?? task.headCommit : undefined,
    ...(origin && landedCommit ? { shippedCommit: landedCommit, shippedHead: task.headCommit } : {})
  })
}

export async function markTaskShipped(
  store: Store,
  gitDelivery: Pick<GitDeliveryManager, 'defaultBranch' | 'landedBranchRefs' | 'refreshOriginBranch' | 'resolveCommit' | 'unrelatedLandedCommit'>,
  taskId: string,
  commit?: string
): Promise<MarkShippedResult> {
  return withTaskOperation(store, taskId, 'ship', async (check) => {
    const task = check()
    if (task.factoryRun?.waitingFor) throw new Error('This task is waiting for the user on its run card')
    if (task.status === 'running' || task.status === 'pending') throw new Error('This task is still running')
    if (task.status !== 'succeeded') throw new Error(`This task did not finish successfully (${task.status})`)
    if (task.deliveryStatus === 'approved') return { status: 'already_shipped', task }
    if (task.settledAt !== undefined) throw new Error('This task is archived')
    if (task.deliveryStatus === 'merge_conflict') throw new Error('This task has a paused merge. The user must finish or abort it first')
    if (isLocalTask(task)) throw new Error('This task worked directly in the project folder, so it has no commit to look for. Ship it from its card')
    if (task.deliveryStatus === 'no_changes' || task.headCommit && task.headCommit === task.baseCommit) throw new Error('This task has no code changes to ship')
    if (!landedCandidate(task)) throw new Error('This task is not in review')
    const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
    if (!project) throw new Error('Project not found')
    const targetBranch = await shipTargetBranch(gitDelivery, project)
    if (targetBranch === task.branchName) throw new Error(`The ship target is this task's own branch, ${targetBranch}`)
    const hasOrigin = await gitDelivery.refreshOriginBranch(project.path, targetBranch)
    const refs = await gitDelivery.landedBranchRefs(project.path, task.headCommit!, targetBranch)
    let landedCommit: string | undefined
    let origin = hasOrigin && refs.origin
    if (!refs.local && !origin) {
      const target = hasOrigin ? `origin/${targetBranch}` : targetBranch
      if (!commit) {
        throw new Error(`${target} does not contain this task's commit ${task.headCommit!.slice(0, 8)}. If the work landed as a different commit, pass that commit as landed_commit`)
      }
      landedCommit = await gitDelivery.resolveCommit(project.path, commit) ?? undefined
      if (!landedCommit) throw new Error(`Commit ${commit} was not found on ${target}`)
      const landedRefs = await gitDelivery.landedBranchRefs(project.path, landedCommit, targetBranch)
      if (!(hasOrigin ? landedRefs.origin : landedRefs.local)) throw new Error(`Commit ${landedCommit.slice(0, 8)} is not on ${target}`)
      const unrelated = await gitDelivery.unrelatedLandedCommit(project.path, { baseCommit: task.baseCommit, headCommit: task.headCommit! }, landedCommit)
      if (unrelated) throw new Error(`${unrelated}, so the task stays in review`)
      origin = hasOrigin
    }
    const shipped = recordLanded(store, check(), targetBranch, origin, landedCommit)
    if (!shipped) throw new Error('Task was deleted')
    return { status: 'shipped', landed: { task: shipped, targetBranch, origin, ...(landedCommit ? { landedCommit } : {}) } }
  })
}

export async function detectLandedTasks(
  store: Store,
  gitDelivery: Pick<GitDeliveryManager, 'defaultBranch' | 'landedBranchRefs'>,
  workspaceId: string,
  taskIds?: string[]
): Promise<LandedTask[]> {
  const candidates = store.getTasks(workspaceId).filter((task) => landedCandidate(task) && (!taskIds || taskIds.includes(task.id)))
  if (!candidates.length) return []
  const projects = new Map(store.getProjects(workspaceId).map((project) => [project.id, project]))
  const targets = new Map<string, Promise<string | null>>()
  const targetOf = (project: Project): Promise<string | null> => {
    let target = targets.get(project.id)
    if (!target) targets.set(project.id, target = shipTargetBranch(gitDelivery, project).catch(() => null))
    return target
  }
  const landed: LandedTask[] = []
  for (const candidate of candidates) {
    const project = projects.get(candidate.projectId!)
    if (!project || taskOperationActive(store, candidate.id)) continue
    const targetBranch = await targetOf(project)
    if (!targetBranch || targetBranch === candidate.branchName) continue
    try {
      const refs = await gitDelivery.landedBranchRefs(project.path, candidate.headCommit!, targetBranch)
      if (!refs.local && !refs.origin) continue
      const approved = await withTaskOperation(store, candidate.id, 'ship', async (check) => {
        const current = check(candidate)
        if (!landedCandidate(current)) return undefined
        return recordLanded(store, current, targetBranch, refs.origin)
      })
      if (approved) landed.push({ task: approved, targetBranch, origin: refs.origin })
    } catch {
      continue
    }
  }
  return landed
}

export class LandedTaskDetection {
  private timer?: ReturnType<typeof setInterval>
  private inFlight?: Promise<void>
  private trailing?: ReturnType<typeof setTimeout>
  private lastStartedAt = 0
  private closed = false

  constructor(
    private readonly workspaces: () => string[],
    private readonly detect: (workspaceId: string) => Promise<LandedTask[]>,
    private readonly onLanded: (landed: LandedTask) => void,
    private readonly intervalMs = 60_000
  ) {}

  start(): void {
    if (this.timer || this.closed) return
    void this.refresh()
    this.timer = setInterval(() => { void this.refresh() }, this.intervalMs)
    this.timer.unref()
  }

  refreshIfStale(): void {
    if (this.closed || this.trailing) return
    const wait = this.lastStartedAt + 5_000 - Date.now()
    if (wait <= 0 && !this.inFlight) {
      void this.refresh()
      return
    }
    this.trailing = setTimeout(() => {
      this.trailing = undefined
      void (this.inFlight ?? Promise.resolve()).then(() => this.refresh())
    }, Math.max(wait, 0))
    this.trailing.unref()
  }

  refresh(): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (this.inFlight) return this.inFlight
    this.lastStartedAt = Date.now()
    this.inFlight = this.run().finally(() => { this.inFlight = undefined })
    return this.inFlight
  }

  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.timer)
    clearTimeout(this.trailing)
    await this.inFlight
  }

  private async run(): Promise<void> {
    for (const workspaceId of this.workspaces()) {
      if (this.closed) return
      try {
        for (const landed of await this.detect(workspaceId)) this.onLanded(landed)
      } catch {
        continue
      }
    }
  }
}
