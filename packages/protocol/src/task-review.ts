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

export function taskAttentionRank(task: Task, seenAt: number | undefined): number {
  if (task.settledAt !== undefined) return 3
  if (isTaskFinishedUnseen(task, seenAt)) return 0
  if (isTaskWorking(task)) return 1
  if (task.status === 'pending') return 2
  return 3
}

export function compareTasksByInboxOrder(first: Task, second: Task, taskSeenAt: Record<string, number>): number {
  const rankDifference = taskAttentionRank(first, taskSeenAt[first.id]) - taskAttentionRank(second, taskSeenAt[second.id])
  if (rankDifference !== 0) return rankDifference
  return taskActivityAt(second) - taskActivityAt(first)
}
