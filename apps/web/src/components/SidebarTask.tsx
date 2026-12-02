import type { ComponentPropsWithRef, JSX } from 'react'
import { useEffect, useState } from 'react'
import { Icon, type IconName } from '../icons'
import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import { canSettleTask, settlementDeadline } from '@anvil/protocol/task-settlement'
import { isTaskFinishedUnseen } from '@anvil/protocol/task-review'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { IS_MAC } from '../keys'
import { cn } from '../ui'
import { openTaskContextMenu } from './TaskContextMenu'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { StatusGlyph, type StatusGlyphName } from './StatusGlyph'
import { AgentIcon } from './AgentIcon'
import { ProviderIcon } from './ProviderIcon'
import { describeModel } from '../model-options'

const TASK_INDICATORS = {
  queued: { glyph: 'queued', label: 'Queued', tone: 'text-idle', meta: 'text-dim' },
  running: { glyph: 'running', label: 'Working', tone: 'text-run', meta: 'text-run-text', quiet: true },
  done: { glyph: 'done', label: 'Done', tone: 'text-ok', meta: 'text-ok-text' },
  merged: { glyph: 'done', icon: 'merge', label: 'Shipped', tone: 'text-ok', meta: 'text-ok-text', quiet: true },
  openPullRequest: { glyph: 'done', icon: 'git-branch', label: 'Open PR', tone: 'text-ok', meta: 'text-ok-text' },
  resolving: { glyph: 'running', label: 'Resolving conflicts', tone: 'text-run', meta: 'text-run-text' },
  shipping: { glyph: 'running', icon: 'arrow-big-up', label: 'Shipping', tone: 'text-run animate-breathe', meta: 'text-run-text', quiet: true },
  reviewable: { glyph: 'review', label: 'Ready to ship', tone: 'text-review', meta: 'text-review-text' },
  failed: { glyph: 'failed', label: 'Failed', tone: 'text-danger', meta: 'text-danger-text' }
} as const satisfies Record<string, { glyph: StatusGlyphName; icon?: IconName; label: string; tone: string; meta: string; quiet?: boolean }>


function taskIndicator(task: Task, finishedUnseen: boolean): typeof TASK_INDICATORS[keyof typeof TASK_INDICATORS] | undefined {
  if (task.deliveryStatus === 'finalizing' || task.deliveryStatus === 'did_not_commit') return TASK_INDICATORS.running
  if (task.deliveryStatus === 'merge_conflict') return TASK_INDICATORS.resolving
  if (task.status === 'pending') return TASK_INDICATORS.queued
  if (task.status === 'running') return TASK_INDICATORS.running
  if (task.status === 'failed' || task.deliveryStatus === 'failed' || task.deliveryStatus === 'agent_failed') {
    return TASK_INDICATORS.failed
  }
  if (task.status === 'succeeded') {
    if (task.deliveryStatus === 'reviewable' && task.pullRequest) return TASK_INDICATORS.openPullRequest
    if (task.deliveryStatus === 'reviewable') return TASK_INDICATORS.reviewable
    if (task.deliveryStatus === 'approved') return TASK_INDICATORS.merged
    if (isLocalTask(task) || task.deliveryStatus === 'no_changes') {
      return finishedUnseen ? TASK_INDICATORS.reviewable : TASK_INDICATORS.done
    }
  }
  return undefined
}

function taskIssueIndicator(presentation: NonNullable<ReturnType<typeof taskIssuePresentation>>) {
  switch (presentation.status) {
    case 'queued':
      return { ...TASK_INDICATORS.queued, label: presentation.label }
    case 'working':
      return { ...TASK_INDICATORS.running, label: presentation.label }
    case 'blocked':
      return { ...TASK_INDICATORS.failed, label: presentation.label }
    case 'complete':
      return { ...TASK_INDICATORS.done, label: presentation.label }
  }
}

const expandedSubtasks = new Set<string>()

function relativeAge(timestamp: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

const LANDING_MS = 2000

export function SidebarTask({ task, snapshot, project, now, active, compact = false, rowProps, onNavigate }: {
  task: Task
  snapshot?: TaskIssueSnapshot | null
  project?: Project
  now: number
  active: boolean
  compact?: boolean
  onNavigate?: () => void
  rowProps?: ComponentPropsWithRef<'li'> & { 'data-index'?: number; 'data-task-id'?: string }
}): JSX.Element {
  const openTask = useStore((state) => state.openTask)
  const settleTask = useStore((state) => state.settleTask)
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const markTaskSeen = useStore((state) => state.markTaskSeen)
  const finishedUnseen = isTaskFinishedUnseen(task, seenAt)
  const shipping = useStore((state) => Boolean(state.shippingTaskIds[task.id]))
  const [settling, setSettling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(() => expandedSubtasks.has(task.id))
  const toggleExpanded = (): void => {
    const next = !expanded
    setExpanded(next)
    if (next) expandedSubtasks.add(task.id)
    else expandedSubtasks.delete(task.id)
  }
  const childCount = snapshot?.children.length ?? 0
  const hasChildren = childCount > 0
  const showChildren = compact || expanded
  const indent = 42
  const eligible = canSettleTask(task)
  const deadline = settlementDeadline(task)
  const presentation = taskIssuePresentation(task, snapshot)
  const indicator = shipping ? TASK_INDICATORS.shipping : presentation ? taskIssueIndicator(presentation) : taskIndicator(task, finishedUnseen)
  const createdAt = useStore((state) => state.createdTask?.id === task.id ? state.createdTask.at : null)
  const [landing, setLanding] = useState(false)
  useEffect(() => {
    if (createdAt === null) return
    const remaining = createdAt + LANDING_MS - Date.now()
    if (remaining <= 0) return
    setLanding(true)
    const timer = setTimeout(() => setLanding(false), remaining)
    return () => clearTimeout(timer)
  }, [createdAt])
  const statusIcon = (
    <span role={indicator ? 'img' : undefined} aria-label={indicator?.label} title={indicator?.label} className={cn('flex w-4 shrink-0 justify-center', compact ? 'text-xs' : 'text-[13px]', landing ? 'text-ember-400' : indicator?.tone ?? 'text-faint')}>
      {landing ? <span aria-hidden="true" className="font-mono">◇</span>
        : indicator && 'icon' in indicator ? <Icon icon={indicator.icon} size={compact ? 14 : 15} aria-hidden="true" />
        : indicator ? <StatusGlyph glyph={indicator.glyph} />
          : <Icon icon="folder" size={compact ? 14 : 15} aria-hidden="true" />}
    </span>
  )

  const modelCompany = task.model ? describeModel(task.model, task.agentId).company : ''
  const modelIcon = modelCompany ? <ProviderIcon company={modelCompany} size={14} /> : <AgentIcon agentId={task.agentId} label={task.agentLabel} size={14} />

  useEffect(() => {
    if (active && finishedUnseen) markTaskSeen(task.id)
  }, [active, finishedUnseen, markTaskSeen, task.id])

  const settle = async (): Promise<void> => {
    if (settling) return
    setSettling(true)
    setError(null)
    try {
      await settleTask(task.id)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setSettling(false)
    }
  }

  const title = [
    task.prompt,
    ...(task.pullRequest ? [task.pullRequest.url, `${IS_MAC ? '⌘' : 'Ctrl'}+click to open pull request`] : [])
  ].join('\n')

  const open = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const primaryModifier = IS_MAC ? event.metaKey : event.ctrlKey
    if (task.pullRequest && primaryModifier) {
      event.preventDefault()
      setError(null)
      void window.anvil.github.openUrl(task.pullRequest.url).catch((error: unknown) => {
        setError(error instanceof Error ? error.message : String(error))
      })
      return
    }
    void openTask(task.id)
    onNavigate?.()
  }

  return (
    <li {...rowProps}>
      <article
        className={cn(
          'group relative transition-colors duration-[120ms]',
          active ? 'row-selected' : 'hover:bg-hover',
          landing && 'sidebar-task-landed'
        )}
      >
        <button
          aria-label={`Open task: ${taskName(task)}`}
          aria-current={active ? 'page' : undefined}
          className={cn('grid w-full min-w-0 grid-cols-[16px_minmax(0,1fr)_auto] gap-x-2.5 text-left focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent', compact ? 'items-center px-4 py-2' : 'items-start px-4 py-3')}
          onClick={open}
          onContextMenu={(event) => openTaskContextMenu(event, task.id)}
          title={title}
        >
          {compact ? (
            <>
              {statusIcon}
              <span className="min-w-0 truncate text-xs text-dim">{taskName(task)}</span>
              <span className="shrink-0 font-mono text-[11px] text-dim">{relativeAge(task.settledAt ?? task.startedAt, now)}</span>
            </>
          ) : (
            <>
              {statusIcon}
              <span className="flex min-w-0 flex-col gap-1">
                <span className={cn('truncate text-sm font-medium', active || task.status === 'running' ? 'text-fg' : 'text-soft')}>
                  {taskName(task)}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] leading-4">
                  <Icon icon="git-branch" size={12} className="shrink-0 text-faint" aria-hidden="true" />
                  <span className="min-w-0 truncate text-dim">{task.branchName ?? 'no branch'}</span>
                  {indicator && !('quiet' in indicator && indicator.quiet) && <>
                    <span aria-hidden="true" className="shrink-0 text-faint">·</span>
                    <span className={cn('shrink-0 lowercase', indicator.meta)}>{indicator.label}</span>
                  </>}
                </span>
              </span>
              <span className="flex flex-col items-end gap-1.5 self-stretch justify-between transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                <span className="font-mono text-[11px] text-dim">{relativeAge(task.endedAt ?? task.startedAt, now)}</span>
                <span title={task.model ? `${task.agentLabel} · ${describeModel(task.model, task.agentId).name}` : task.agentLabel}>{modelIcon}</span>
              </span>
            </>
          )}
        </button>
        {!compact && eligible && (
          <button
            aria-label={`Archive task: ${taskName(task)}`}
            title={deadline === undefined ? 'Archive task' : `Archive now. Archives automatically ${new Date(deadline).toLocaleString()}.`}
            className="absolute top-1/2 right-2.5 grid size-7 -translate-y-1/2 place-items-center text-dim bg-overlay opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-fg hover:bg-hover focus-visible:outline focus-visible:outline-accent disabled:opacity-50"
            disabled={settling}
            onClick={() => void settle()}
          >
            <Icon icon="archive" size={16} aria-hidden="true" />
          </button>
        )}
        {error && <p role="alert" className="px-4 pb-2 text-xs text-danger" style={{ paddingLeft: indent }}>{error}</p>}
        {!compact && hasChildren && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={`subtasks-${task.id}`}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} subtasks: ${taskName(task)}`}
            className="flex w-full items-center justify-between gap-2 py-1 pr-4 font-mono text-[11px] text-faint hover:bg-white/5 hover:text-fg focus-visible:outline focus-visible:outline-accent"
            style={{ paddingLeft: indent }}
            onClick={toggleExpanded}
          >
            <span>{childCount} {childCount === 1 ? 'subtask' : 'subtasks'}</span>
            <Icon icon="chevron-down" size={14} className={cn('transition-transform', expanded && 'rotate-180')} aria-hidden="true" />
          </button>
        )}
      </article>
      {hasChildren && showChildren && <ol id={`subtasks-${task.id}`} aria-label={`Subtasks of ${taskName(task)}`} className="mr-4 mt-0.5 mb-2 border-l border-line pl-2 space-y-0.5" style={{ marginLeft: indent }}>
        {snapshot?.children.map((issue) => <li key={issue.id}>
          <div
            className="flex w-full min-w-0 items-center gap-2 min-h-7 px-2 py-1 text-left font-mono text-[11px] text-dim"
            title={issue.title}
          >
            <span className="min-w-0 flex-1 truncate">{issue.title}</span>
          </div>
        </li>)}
      </ol>}
    </li>
  )
}
