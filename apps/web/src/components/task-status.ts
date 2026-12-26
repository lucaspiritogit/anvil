import type { Task } from '@anvil/protocol/types'
import { isTaskFinishedUnseen, isTaskWorking } from '@anvil/protocol/task-review'
import { isSessionTask, sessionAsksQuestion } from '@anvil/protocol/task-sessions'
import { isTaskShipped } from '@anvil/protocol/task-settlement'
import type { StatusGlyphName } from './StatusGlyph'

export type TaskStatusKind = 'running' | 'needs-input' | 'review' | 'done' | 'failed' | 'idle'

export interface TaskStatusStyle {
  label: string
  glyph: StatusGlyphName
  color: string
  text: string
  bg: string
  border: string
  tint: string
}

export const TASK_STATUS_ORDER: readonly TaskStatusKind[] = ['running', 'needs-input', 'review', 'done', 'failed', 'idle']

export const TASK_STATUS: Record<TaskStatusKind, TaskStatusStyle> = {
  running: { label: 'Running', glyph: 'running', color: 'var(--color-run)', text: 'text-run-text', bg: 'bg-run', border: 'border-run', tint: 'bg-run-tint' },
  'needs-input': { label: 'Needs input', glyph: 'warn', color: 'var(--color-warn)', text: 'text-warn-text', bg: 'bg-warn', border: 'border-warn', tint: 'bg-warn-tint' },
  review: { label: 'Ready for review', glyph: 'review', color: 'var(--color-review)', text: 'text-review-text', bg: 'bg-review', border: 'border-review', tint: 'bg-review-tint' },
  done: { label: 'Done', glyph: 'done', color: 'var(--color-ok)', text: 'text-ok-text', bg: 'bg-ok', border: 'border-ok', tint: 'bg-ok-tint' },
  failed: { label: 'Failed', glyph: 'failed', color: 'var(--color-danger)', text: 'text-danger-text', bg: 'bg-danger', border: 'border-danger', tint: 'bg-danger-tint' },
  idle: { label: 'Idle', glyph: 'queued', color: 'var(--color-idle)', text: 'text-dim', bg: 'bg-idle', border: 'border-idle', tint: 'bg-raised' }
}

export const ATTENTION_STATUSES: ReadonlySet<TaskStatusKind> = new Set(['needs-input', 'review', 'failed'])

export function taskStatusKind(task: Task, seenAt?: number): TaskStatusKind {
  if (task.settledAt === undefined && task.factoryRun?.waitingFor && (task.status === 'running' || task.status === 'pending')) return 'needs-input'
  if (task.settledAt === undefined && (task.error?.startsWith('Budget paused') ||
    task.deliveryStatus === 'preparing' && /^(Budget paused|Blocked)/.test(task.deliveryError ?? ''))) return 'needs-input'
  if (isTaskWorking(task)) return 'running'
  if (task.settledAt !== undefined) return task.status === 'failed' ? 'failed' : task.status === 'succeeded' ? 'done' : 'idle'
  if (task.status === 'pending' || task.status === 'cancelled') return 'idle'
  if (task.status === 'failed' || task.deliveryStatus === 'failed' || task.deliveryStatus === 'agent_failed') return 'failed'
  if (isTaskShipped(task)) return 'done'
  if (sessionAsksQuestion(task)) return 'needs-input'
  if (task.deliveryStatus === 'reviewable') return 'review'
  if (isSessionTask(task)) return isTaskFinishedUnseen(task, seenAt) ? 'review' : 'idle'
  if (task.deliveryStatus === 'unavailable') return 'idle'
  return isTaskFinishedUnseen(task, seenAt) ? 'review' : 'done'
}

export function needsAttention(status: TaskStatusKind): boolean {
  return ATTENTION_STATUSES.has(status)
}
