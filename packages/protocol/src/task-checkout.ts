import type { Task, TaskCheckoutMode, TaskExecutionState } from './types'

export function taskCheckoutMode(task: Pick<Task, 'checkoutMode'>): TaskCheckoutMode {
  return task.checkoutMode ?? 'worktree'
}

export function isLocalTask(task: Pick<Task, 'checkoutMode'>): boolean {
  return taskCheckoutMode(task) === 'local'
}

export function hasIssuePlan(state: Pick<TaskExecutionState, 'parentIssueId'>): boolean {
  return state.parentIssueId !== ''
}

export function hasRunningTaskDiff(task: Pick<Task, 'checkoutMode' | 'status' | 'reviewPaths' | 'baseCommit' | 'headCommit' | 'filesChanged'>): boolean {
  if (task.status !== 'running') return false
  if (isLocalTask(task)) return Boolean(task.reviewPaths?.length)
  return Boolean(task.baseCommit && task.headCommit && task.filesChanged > 0)
}

export function hasPartialTaskDiff(task: Pick<Task, 'checkoutMode' | 'status' | 'deliveryStatus' | 'error' | 'reviewPaths' | 'baseCommit' | 'headCommit' | 'filesChanged'>): boolean {
  const stopped = task.status === 'failed' || task.status === 'cancelled' || (task.status === 'pending' && Boolean(task.error)) || task.deliveryStatus === 'agent_failed'
  if (!stopped) return false
  if (isLocalTask(task)) return Boolean(task.reviewPaths?.length)
  return Boolean(task.baseCommit && task.headCommit && task.filesChanged > 0)
}
