import type { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import { useState, type JSX } from 'react'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { useToasts } from '../state/toasts'
import { cn, toolbar } from '../ui'
import { progressLabel } from './output-follow'

function backgroundJobsLabel(jobs: string[]): string {
  return `Waiting for ${jobs.length === 1 ? 'background job' : `${jobs.length} background jobs`}: ${jobs.join(', ')}`
}

export function activityLabel(task: Task, event?: TaskEvent): string {
  if (task.deliveryStatus === 'preparing') return 'Preparing branch…'
  if (task.deliveryStatus === 'merge_conflict' && (!event || event.stream === 'system' || event.ts < (task.mergeConflict?.createdAt ?? 0))) {
    return `Resolving merge conflicts with ${task.mergeConflict?.targetBranch ?? 'the target branch'}…`
  }

  if (task.backgroundJobs?.length) return backgroundJobsLabel(task.backgroundJobs)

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

function finishLabel(task: Task): string {
  const noun = (task.backgroundJobs?.length ?? 0) > 1 ? 'jobs' : 'job'
  if (isSessionTask(task)) return `Stop ${noun} and finish`
  return `Stop ${noun} and ${task.factoryRun && task.factoryRun.stage !== 'end' ? 'continue' : 'review'}`
}

export function FinishWaitingButton({ task }: { task: Task }): JSX.Element | null {
  const [busy, setBusy] = useState(false)
  if (!task.backgroundJobs?.length) return null
  const finish = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.anvil.tasks.finishWaiting(task.id)
    } catch (cause) {
      useToasts.getState().show({ id: `finish-waiting-${task.id}`, title: 'Could not stop the background job', body: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      setBusy(false)
    }
  }
  return <button type="button" disabled={busy} onClick={() => void finish()} className={cn(toolbar.action, 'shrink-0 border border-line')}
    title={`The agent has answered. This stops: ${task.backgroundJobs.join(', ')}`}>{busy ? 'Stopping…' : finishLabel(task)}</button>
}

export function TaskActivity({ task, event, presentation, steps = 0, partial = false, plan, connected = false }: {
  presentation?: ReturnType<typeof taskIssuePresentation>
  task: Task
  event?: TaskEvent
  steps?: number
  partial?: boolean
  plan?: { done: number; total: number } | null
  connected?: boolean
}): JSX.Element | null {
  if (task.deliveryStatus !== 'merge_conflict' && (task.status !== 'running' || (presentation && presentation.status !== 'working'))) return null
  const activity = activityLabel(task, event)
  const special = task.deliveryStatus === 'preparing' || activity.startsWith('Resolving merge conflicts') || Boolean(task.backgroundJobs?.length)
  const label = special ? activity : progressLabel(steps, partial, plan)

  const status = (
    <div role="status" aria-label="Agent activity" aria-description={activity} aria-live="polite" aria-atomic="true" title={activity}
      className="relative flex min-h-7 min-w-0 items-center gap-[9px] text-[13.5px]">
      {connected && <span aria-hidden="true" className="absolute -top-0.5 left-[9px] h-2.5 w-px bg-line-strong" />}
      <span className="grid w-[19px] shrink-0 place-items-center"><span aria-hidden="true" data-stream-cursor="" className="size-1.5 rounded-full bg-run motion-safe:animate-breathe" /></span>
      <span className="block truncate tabular-nums text-dim">{label}</span>
    </div>
  )
  if (!task.backgroundJobs?.length) return status
  return <div className="flex min-w-0 flex-wrap items-center gap-x-3">{status}<FinishWaitingButton task={task} /></div>
}
