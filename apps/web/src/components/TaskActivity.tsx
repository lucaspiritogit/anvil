import type { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { JSX } from 'react'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { cn } from '../ui'
import { progressLabel } from './output-follow'

export function activityLabel(task: Task, event?: TaskEvent): string {
  if (task.deliveryStatus === 'preparing') return 'Preparing branch…'
  if (task.deliveryStatus === 'merge_conflict' && (!event || event.stream === 'system' || event.ts < (task.mergeConflict?.createdAt ?? 0))) {
    return `Resolving merge conflicts with ${task.mergeConflict?.targetBranch ?? 'the target branch'}…`
  }

  switch (event?.category) {
    case 'thinking': return 'Thinking…'
    case 'message': return 'Writing a response…'
    case 'tool_use': {
      const toolName = event.text.split('\n', 1)[0].trim()
      return toolName ? `Running ${toolName}…` : 'Running a tool…'
    }
    case 'tool_result': return 'Processing tool result…'
    case 'error': return 'Waiting for the agent…'
    default: return 'Working…'
  }
}

export function StreamCursor({ className }: { className?: string }): JSX.Element {
  return <span aria-hidden="true" data-stream-cursor="" className={cn('stream-cursor inline-block w-[1ch] text-center font-mono leading-none select-none', className)} />
}

export function TaskActivity({ task, event, presentation, steps = 0, partial = false, plan, className }: {
  presentation?: ReturnType<typeof taskIssuePresentation>
  task: Task
  event?: TaskEvent
  steps?: number
  partial?: boolean
  plan?: { done: number; total: number } | null
  className?: string
}): JSX.Element | null {
  if (task.deliveryStatus !== 'merge_conflict' && (task.status !== 'running' || (presentation && presentation.status !== 'working'))) return null
  const activity = activityLabel(task, event)
  const special = task.deliveryStatus === 'preparing' || activity.startsWith('Resolving merge conflicts')
  const label = special ? activity : progressLabel(steps, partial, plan)

  return (
    <div role="status" aria-label="Agent activity" aria-description={activity} aria-live="polite" aria-atomic="true" title={activity}
      className={cn('flex min-w-0 items-center gap-2 py-1.5 text-[12px]', className ?? 'my-2')}>
      <StreamCursor className="text-run" />
      <span className="block truncate font-mono leading-[18px] tabular-nums text-run-text">{label}</span>
    </div>
  )
}
