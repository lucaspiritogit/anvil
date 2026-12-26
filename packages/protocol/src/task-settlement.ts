import type { Task } from './types'
import { isLocalTask } from './task-checkout'
import { isSessionTask } from './task-sessions'

export const TASK_SETTLE_TTL_MS = 2 * 24 * 60 * 60 * 1000
export const DEFAULT_SHIPPED_ARCHIVE_MINUTES = 15
export const MAX_SHIPPED_ARCHIVE_MINUTES = 30 * 24 * 60

export function isShippedArchiveMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_SHIPPED_ARCHIVE_MINUTES
}

export function isTaskShipped(task: Task): boolean {
  return !isSessionTask(task) && task.status === 'succeeded' && task.deliveryStatus === 'approved'
}

/** A task is settled once it has been reviewed and closed (succeeded tasks only). */
export function isTaskSettled(task: Task): boolean {
  return task.settledAt !== undefined
}

/** No-change tasks need no code review. Everything else must be approved first. */
export function canSettleTask(task: Task): boolean {
  if (isLocalTask(task)) {
    return task.status === 'succeeded' && task.settledAt === undefined
  }
  return task.status === 'succeeded' &&
    (task.deliveryStatus === 'approved' || task.deliveryStatus === 'no_changes') &&
    task.settledAt === undefined
}

export function settlementDeadline(task: Task, shippedArchiveMinutes = DEFAULT_SHIPPED_ARCHIVE_MINUTES): number | undefined {
  if (isSessionTask(task) || !canSettleTask(task)) return undefined
  // Older approved tasks predate reviewedAt, so use their completion time.
  if (isTaskShipped(task) && !isLocalTask(task)) {
    const shippedAt = task.reviewedAt ?? task.endedAt
    if (shippedAt === undefined) return undefined
    return Math.max(shippedAt, task.unarchivedAt ?? 0, task.interactedAt ?? 0, task.triage?.snoozedUntil ?? 0) + shippedArchiveMinutes * 60_000
  }
  const eligibleAt = task.unarchivedAt ?? (task.deliveryStatus === 'approved' ? task.reviewedAt ?? task.endedAt : task.endedAt)
  return eligibleAt === undefined ? undefined : eligibleAt + TASK_SETTLE_TTL_MS
}
