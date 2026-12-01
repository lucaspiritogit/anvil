import type { Issue } from '@anvil/protocol/anvil-issue-tracker'
import type { IssueTracker } from '../anvil-issue-tracker/tracker'
import type { IssueDiffSource } from '../git'
import type { TaskExecutionState, TaskIssueSnapshot } from '@anvil/protocol/types'
import { hasIssuePlan } from '@anvil/protocol/task-checkout'
import type { Store } from '../store'

/** Runs task-owned Anvil issue tracker plans on the Store connection. */
export class TaskIssues {
  private readonly resumedBlockedClaims = new Map<string, string>()

  constructor(private readonly store: Store) {}

  initialize(taskId: string, projectPath: string): TaskExecutionState {
    return this.store.transaction(() => {
      const task = this.store.getTask(taskId)
      if (!task) throw new Error('Task not found')
      const project = this.store.getProjects(task?.workspaceId).find((entry) => entry.id === task.projectId)
      if (!project || project.path !== projectPath) throw new Error('Task project does not match execution project')
      const existing = this.store.getTaskExecution(taskId)
      if (existing) return this.withTracker(existing, () => existing)
      const tracker = this.store.issueTracker(project.id, task.workspaceId)
      try {
        const parent = tracker.listParents().find((entry) => entry.anvilTaskId === taskId)
          ?? tracker.createParent({ anvilTaskId: taskId, title: task.title, description: task.prompt })
        return this.store.saveTaskExecution({
          taskId, projectPath, parentIssueId: parent.id, phase: 'planning', issueIds: [], currentIssueId: null,
          error: null
        })
      } finally {
        tracker.close()
      }
    }, this.store.getTask(taskId)?.workspaceId)
  }

  finishPlanning(taskId: string): void {
    const state = this.requireState(taskId)
    if (state.phase !== 'planning' || state.issueIds.length) throw new Error('This task already has a plan')
    this.withTracker(state, (tracker) => {
      const issues = tracker.list(state.parentIssueId)
      if (issues.some((issue) => issue.status !== 'queued')) throw new Error('Every planned issue must be queued in the Anvil issue tracker')
      this.store.updateTask(taskId, { expectedFiles: [...new Set(issues.flatMap((issue) => issue.expectedFiles ?? []))] })
      this.store.saveTaskExecution({
        ...state, phase: issues.length ? 'working' : 'complete', issueIds: issues.map((issue) => issue.id)
      })
    })
  }

  claim(taskId: string, baseCommit?: string): Issue | undefined {
    const claimed = this.store.transaction(() => {
      const state = this.requireState(taskId)
      if (state.phase !== 'working' || state.currentIssueId) throw new Error('Task is not ready to claim work')
      return this.withTracker(state, (tracker) => {
        const issue = tracker.claim({ ids: state.issueIds, parentId: state.parentIssueId })
        if (issue) {
          // A re-claimed rework keeps its original base; only a first claim records one.
          const started = baseCommit && !issue.baseCommit
            ? tracker.recordCommits(issue.id, { baseCommit })
            : issue
          this.store.saveTaskExecution({ ...state, currentIssueId: started.id })
          return started
        }
        return issue
      })
    }, this.store.getTask(taskId)?.workspaceId)
    return claimed
  }

  list(taskId: string): Issue[] {
    const state = this.requireState(taskId)
    return this.withTracker(state, (tracker) => state.issueIds.map((id) => tracker.get(id)))
  }

  /** Null means an existing task has no Anvil issue tracker association yet. Errors are not empty plans. */
  snapshot(taskId: string): TaskIssueSnapshot | null {
    if (!this.store.getTask(taskId)) throw new Error('Task not found')
    const state = this.store.getTaskExecution(taskId)
    if (!state) return null
    if (!hasIssuePlan(state)) return null
    // Resolve ownership from the persisted task, never renderer-supplied identities.
    return this.withTracker(state, (tracker) => ({
      parent: tracker.getParent(state.parentIssueId),
      execution: { phase: state.phase, currentIssueId: state.currentIssueId, error: state.error },
      children: tracker.list(state.parentIssueId)
    }))
  }

  /** Close the claimed turn by completing its issue unless the agent blocked it. */
  finishIssue(taskId: string, headCommit?: string): void {
    const state = this.requireState(taskId)
    if (!state.currentIssueId) throw new Error('No issue is currently running')
    this.withTracker(state, (tracker) => {
      this.finalizeIssue(tracker, state.currentIssueId!, headCommit)
      const complete = state.issueIds.every((id) => tracker.get(id).status === 'complete')
      this.store.saveTaskExecution({ ...state, currentIssueId: null, phase: complete ? 'complete' : 'working', error: null })
    })
  }

  /** Commit range recorded for a planned issue; anchors its per-issue review diff. */
  issueDiffSource(taskId: string, issueId: string): IssueDiffSource {
    const state = this.requireState(taskId)
    if (!state.issueIds.includes(issueId)) throw new Error('Issue does not belong to this task plan')
    return this.withTracker(state, (tracker) => {
      const issue = tracker.get(issueId)
      const task = this.store.getTask(taskId)!
      return {
        baseCommit: issue.baseCommit ?? null,
        headCommit: issue.headCommit ?? null,
        taskBaseCommit: task.baseCommit ?? null,
        taskHeadCommit: task.headCommit ?? null
      }
    })
  }

  /** User follow-ups can recover a stopped turn without discarding its issue plan. */
  resume(taskId: string): TaskExecutionState {
    const state = this.requireState(taskId)
    this.resumedBlockedClaims.delete(taskId)
    const resumed = this.withTracker(state, (tracker): { state: TaskExecutionState; resumedIssueId?: string } => {
      if (state.phase === 'complete') return { state }
      let resumedIssueId: string | undefined
      if (state.currentIssueId && tracker.get(state.currentIssueId).status === 'blocked') {
        tracker.requeue(state.currentIssueId)
        tracker.start(state.currentIssueId)
        resumedIssueId = state.currentIssueId
      }
      const next = this.store.saveTaskExecution({
        ...state, phase: state.issueIds.length ? 'recovering' : 'planning', error: null
      })
      return { state: next, resumedIssueId }
    })
    if (resumed.resumedIssueId) this.resumedBlockedClaims.set(taskId, resumed.resumedIssueId)
    return resumed.state
  }

  /** Keep a resumed blocked issue working once its prompt is accepted. */
  acceptResume(taskId: string): void {
    this.resumedBlockedClaims.delete(taskId)
  }

  /** Restore a blocked issue when its follow-up fails before dispatch. */
  rollbackResume(taskId: string, previousState: TaskExecutionState): void {
    const resumedIssueId = this.resumedBlockedClaims.get(taskId)
    try {
      this.withTracker(previousState, (tracker) => {
        if (resumedIssueId && previousState.currentIssueId === resumedIssueId &&
          tracker.get(resumedIssueId).status === 'working') {
          tracker.block(resumedIssueId)
        }
        this.store.saveTaskExecution(previousState)
      })
    } finally {
      this.resumedBlockedClaims.delete(taskId)
    }
  }

  finishRecovery(taskId: string, headCommit?: string): void {
    const state = this.requireState(taskId)
    this.withTracker(state, (tracker) => {
      if (state.currentIssueId) this.finalizeIssue(tracker, state.currentIssueId, headCommit)
      const complete = state.issueIds.every((id) => tracker.get(id).status === 'complete')
      this.store.saveTaskExecution({ ...state, currentIssueId: null, phase: complete ? 'complete' : 'working', error: null })
    })
    this.resumedBlockedClaims.delete(taskId)
  }

  stop(taskId: string, error: string): void {
    const state = this.store.getTaskExecution(taskId)
    if (!state || state.phase === 'complete') return
    try {
      if (state.currentIssueId) this.withTracker(state, (tracker) => {
        const status = tracker.get(state.currentIssueId!).status
        if (status === 'working') {
          tracker.block(state.currentIssueId!)
        }
      })
    } catch (storageError) {
      error += ` Could not block the issue in the Anvil issue tracker: ${storageError instanceof Error ? storageError.message : String(storageError)}`
    }
    this.resumedBlockedClaims.delete(taskId)
    this.store.saveTaskExecution({ ...state, phase: 'blocked', error })
  }

  private requireState(taskId: string): TaskExecutionState {
    const state = this.store.getTaskExecution(taskId)
    if (!state) throw new Error('Task execution not found')
    if (!hasIssuePlan(state)) throw new Error('This task does not use an issue plan')
    return state
  }

  /** The finalized worktree commit anchors the per-issue diff. */
  private finalizeIssue(tracker: IssueTracker, issueId: string, headCommit: string | undefined): void {
    const issue = tracker.get(issueId)
    if (issue.status === 'complete') return
    if (issue.status !== 'working') throw new Error(`Issue ${issue.id} is ${issue.status}.`)
    if (headCommit && issue.headCommit !== headCommit) tracker.recordCommits(issue.id, { headCommit })
    tracker.complete(issue.id)
  }

  private withTracker<Result>(state: TaskExecutionState, operation: (tracker: IssueTracker) => Result): Result {
    return this.store.transaction(() => {
      const task = this.store.getTask(state.taskId)
      if (!task) throw new Error('Task not found')
      const project = this.store.getProjects(task?.workspaceId).find((entry) => entry.id === task.projectId)
      if (!project || project.path !== state.projectPath) throw new Error('Task project does not match execution project')
      const tracker = this.store.issueTracker(project.id, task.workspaceId)
      try {
        if (tracker.getParent(state.parentIssueId).anvilTaskId !== task.id) {
          throw new Error('Parent issue belongs to another task')
        }
        if (state.issueIds.some((id) => tracker.get(id).parentId !== state.parentIssueId) ||
          (state.currentIssueId && !state.issueIds.includes(state.currentIssueId))) {
          throw new Error('Execution issue does not belong to the task plan')
        }
        return operation(tracker)
      } finally {
        tracker.close()
      }
    }, this.store.getTask(state.taskId)?.workspaceId)
  }
}
