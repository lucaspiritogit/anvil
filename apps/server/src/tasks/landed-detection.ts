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
}

export function landedCandidate(task: Task): boolean {
  return task.status === 'succeeded' && task.deliveryStatus === 'reviewable' && !isLocalTask(task) &&
    task.settledAt === undefined && Boolean(task.projectId && task.branchName && task.headCommit) &&
    task.headCommit !== task.baseCommit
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
        return store.updateTask(current.id, {
          deliveryStatus: 'approved',
          reviewedAt: Date.now(),
          deliveryError: undefined,
          shippedBranch: targetBranch,
          pushedCommit: refs.origin ? current.headCommit : undefined
        })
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
