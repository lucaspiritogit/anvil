import type { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { JSX } from 'react'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { StatusGlyph } from './StatusGlyph'
import { cn } from '../ui'

function activityLabel(task: Task, event?: TaskEvent): string {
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

export function TaskActivity({ task, event, presentation, className }: { presentation?: ReturnType<typeof taskIssuePresentation>; task: Task; event?: TaskEvent; className?: string }): JSX.Element | null {
  if (task.deliveryStatus !== 'merge_conflict' && (task.status !== 'running' || (presentation && presentation.status !== 'working'))) return null
  const label = activityLabel(task, event)

  return (
    <div role="status" aria-label="Agent activity" aria-live="polite" aria-atomic="true" className={cn('bg-run-tint px-3 py-1.5 text-xs', className ?? 'my-2')}>
      <span className="flex items-center gap-2 motion-safe:animate-breathe">
        <StatusGlyph glyph="running" className="text-run" />
        <span className="block truncate font-mono leading-[18px] text-run-text" title={label}>{label}</span>
      </span>
    </div>
  )
}
