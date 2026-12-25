import type { Task } from '@anvil/protocol/types'
import { taskWorkingTimeMs, type TaskWorkingTime } from '@anvil/protocol/task-timing'

/**
 * Task metrics are rendered in the sidebar, the task list and the task header,
 * so the formatting lives here rather than drifting between the three.
 */

/** Measured work so far: `now` advances only an open working interval. */
export function formatDuration(task: TaskWorkingTime, now: number): string {
  return formatDurationMs(taskWorkingTimeMs(task, now))
}

export function formatDurationMs(durationMs: number): string {
  const seconds = Math.floor(durationMs / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function formatTokens(tokens: number): string {
  return Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(tokens)
}

export function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens < 1000) return String(Math.round(tokens))
  return Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 }).format(tokens).replace('K', 'k')
}

export function taskTokenTotal(task: Pick<Task, 'inputTokens' | 'outputTokens'>): number {
  return task.inputTokens + task.outputTokens
}

/** Agents that never report a price get `null`, which is not the same as $0. */
export function formatCost(costUsd: number | null): string {
  if (costUsd === null) return 'n/a'
  return `$${costUsd.toFixed(costUsd < 0.01 ? 4 : 2)}`
}

/** Input/output/cached split, for the tooltip behind a token total. */
export function tokenBreakdown(task: Task): string {
  const breakdown = [
    `${task.inputTokens.toLocaleString('en')} input`,
    `${task.outputTokens.toLocaleString('en')} output`,
    `${task.cachedTokens.toLocaleString('en')} cached input`
  ]
  if (task.agentId === 'codex' || task.agentId === 'openrouter') {
    breakdown.push(`${Math.max(0, task.inputTokens - task.cachedTokens).toLocaleString('en')} uncached input`)
    return `${breakdown.join(', ')}. Input includes cached tokens. Totals accumulate across model requests, not a single prompt.`
  }
  return `${breakdown.join(', ')}. Totals accumulate across model requests.`
}
