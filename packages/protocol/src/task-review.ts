import type { Task } from './types'
import { isLocalTask } from './task-checkout'

const WORKING_DELIVERY_STATUSES: ReadonlySet<Task['deliveryStatus']> = new Set([
  'finalizing',
  'did_not_commit',
  'merge_conflict'
])

export function isTaskWorking(task: Task): boolean {
  if (task.settledAt !== undefined) return false
  return task.status === 'running' || WORKING_DELIVERY_STATUSES.has(task.deliveryStatus)
}

export function taskActivityAt(task: Task): number {
  return task.endedAt ?? task.startedAt
}

export function isTaskFinishedUnseen(task: Task, seenAt: number | undefined): boolean {
  if (task.settledAt !== undefined || isTaskWorking(task)) return false
  if (task.status !== 'succeeded' && task.status !== 'failed') return false
  return taskActivityAt(task) > (seenAt ?? 0)
}

export function taskNeedsReview(task: Task, seenAt: number | undefined): boolean {
  if (task.status !== 'succeeded' || task.settledAt !== undefined) return false
  if (task.deliveryStatus === 'reviewable') return true
  if (task.deliveryStatus === 'approved') return false
  if (isLocalTask(task) || task.deliveryStatus === 'no_changes') return isTaskFinishedUnseen(task, seenAt)
  return false
}

export type TaskInboxGroup = 'needs-you' | 'working' | 'done'

export function taskInboxGroup(task: Task, seenAt: number | undefined): TaskInboxGroup {
  if (isTaskWorking(task) || task.status === 'pending') return 'working'
  if (task.status === 'failed' || task.deliveryStatus === 'failed' || task.deliveryStatus === 'agent_failed') return 'needs-you'
  if (task.status === 'succeeded' && task.deliveryStatus === 'reviewable') return 'needs-you'
  return isTaskFinishedUnseen(task, seenAt) ? 'needs-you' : 'done'
}

export function compareTasksInInboxGroup(first: Task, second: Task): number {
  const queued = Number(first.status === 'pending') - Number(second.status === 'pending')
  return queued || taskActivityAt(second) - taskActivityAt(first)
}
