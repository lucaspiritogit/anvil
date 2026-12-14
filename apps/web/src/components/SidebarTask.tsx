import type { ComponentPropsWithRef, JSX } from 'react'
import { memo, useEffect, useState } from 'react'
import { Icon, type IconName } from '../icons'
import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import { canSettleTask, settlementDeadline } from '@anvil/protocol/task-settlement'
import { isTaskFinishedUnseen } from '@anvil/protocol/task-review'
import { useStore } from '../state/store'
import { cancelTaskIntent, intendToOpenTask } from '../state/task-prefetch'
import { taskName } from '../task-name'
import { SessionTitle } from './SessionTitle'
import { IS_MAC } from '../keys'
import { cn } from '../ui'
import { openTaskContextMenu } from './TaskContextMenu'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { StatusGlyph, type StatusGlyphName } from './StatusGlyph'
import { AgentIcon } from './AgentIcon'
import { ProviderIcon } from './ProviderIcon'
import { ProjectAvatar } from './ProjectAvatar'
import { SidebarCardDither } from './SidebarCardDither'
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

interface SidebarTaskProps {
  task: Task
  snapshot?: TaskIssueSnapshot | null
  project?: Project
  now: number
  active: boolean
  compact?: boolean
  onNavigate?: () => void
  rowProps?: ComponentPropsWithRef<'li'> & { 'data-index'?: number; 'data-task-id'?: string }
}

function shallowEqual(first: object | undefined, second: object | undefined, compare: (key: string, a: unknown, b: unknown) => boolean = (_key, a, b) => Object.is(a, b)): boolean {
  if (first === second) return true
  if (!first || !second) return false
  const a = first as Record<string, unknown>
  const b = second as Record<string, unknown>
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && compare(key, a[key], b[key]))
}

function sameSidebarTaskProps(previous: SidebarTaskProps, next: SidebarTaskProps): boolean {
  return shallowEqual(previous, next, (key, a, b) => key === 'rowProps'
    ? shallowEqual(a as object | undefined, b as object | undefined, (rowKey, x, y) => rowKey === 'style'
      ? shallowEqual(x as object | undefined, y as object | undefined) : Object.is(x, y))
    : Object.is(a, b))
}

export const SidebarTask = memo(function SidebarTask({ task, snapshot, project, now, active, compact = false, rowProps, onNavigate }: SidebarTaskProps): JSX.Element {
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
  const eligible = canSettleTask(task)
  const deadline = settlementDeadline(task)
  const presentation = taskIssuePresentation(task, snapshot)
  const indicator = shipping ? TASK_INDICATORS.shipping : presentation ? taskIssueIndicator(presentation) : taskIndicator(task, finishedUnseen)
  const showStatusLabel = Boolean(indicator && !('quiet' in indicator && indicator.quiet))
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
    <span role={indicator ? 'img' : undefined} aria-label={indicator?.label} title={indicator?.label} className={cn('flex shrink-0 items-center justify-center', compact ? 'w-4 text-xs' : 'w-[18px] text-[13px]', landing ? 'text-ember-400' : indicator?.tone ?? 'text-faint')}>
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
    ...(project ? [project.name] : []),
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
          'group relative overflow-hidden transition-colors duration-[120ms]',
          compact
            ? active
              ? 'bg-ember-950 shadow-[inset_2px_0_0_var(--color-accent)]'
              : 'hover:bg-hover'
            : cn(
                'border',
                active
                  ? 'border-ember-800 bg-ember-950 shadow-[inset_2px_0_0_var(--color-accent)]'
                  : finishedUnseen
                    ? 'border-line-strong bg-raised hover:bg-hover'
                    : 'border-line bg-raised hover:border-line-strong hover:bg-hover'
              ),
          landing && 'sidebar-task-landed'
        )}
      >
        {active && <SidebarCardDither />}
        <button
          aria-label={`Open task: ${taskName(task)}`}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'relative z-10 flex w-full min-w-0 text-left focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent',
            compact ? 'items-center gap-2 px-3.5 py-2' : 'flex-col gap-1.5 px-3 py-2.5'
          )}
          onClick={open}
          onPointerEnter={active ? undefined : () => intendToOpenTask(task.id)}
          onPointerLeave={cancelTaskIntent}
          onFocus={active ? undefined : () => intendToOpenTask(task.id)}
          onContextMenu={(event) => openTaskContextMenu(event, task.id)}
          title={title}
        >
          {compact ? (
            <>
              {statusIcon}
              {project && <ProjectAvatar project={project} size={16} />}
              <span className={cn('min-w-0 flex-1 truncate text-xs', active ? 'font-medium text-fg' : 'text-dim')}>
                <SessionTitle task={task} />
              </span>
              <span className={cn('shrink-0 font-mono text-[11px]', active ? 'text-soft' : 'text-dim')}>
                {relativeAge(task.settledAt ?? task.startedAt, now)}
              </span>
            </>
          ) : (
            <>
              <span className="flex w-full min-w-0 items-center gap-2">
                {statusIcon}
                <span className={cn(
                  'min-w-0 flex-1 truncate text-sm leading-5',
                  active || finishedUnseen ? 'font-semibold text-fg' : task.status === 'running' ? 'font-medium text-fg' : 'font-medium text-soft'
                )}>
                  <SessionTitle task={task} />
                </span>
                <span className={cn(
                  'flex shrink-0 items-center gap-1.5 font-mono text-[11px] leading-4 transition-opacity',
                  active ? 'text-soft' : 'text-dim',
                  eligible && 'group-hover:opacity-0 group-focus-within:opacity-0'
                )}>
                  {finishedUnseen && !active && (
                    <span aria-hidden="true" className="size-1.5 shrink-0 bg-accent" />
                  )}
                  {relativeAge(task.endedAt ?? task.startedAt, now)}
                </span>
              </span>
              {(project || showStatusLabel) && (
                <span className="flex w-full min-w-0 items-center gap-2 font-mono text-[11px] leading-4">
                  {project ? (
                    <span className="flex w-[18px] shrink-0 justify-center">
                      <ProjectAvatar project={project} size={18} />
                    </span>
                  ) : (
                    <span aria-hidden="true" className="w-[18px] shrink-0" />
                  )}
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    {project && (
                      <span className={cn('min-w-0 truncate', active ? 'text-soft' : 'text-dim')}>
                        {project.name}
                      </span>
                    )}
                    {project && showStatusLabel && (
                      <span aria-hidden="true" className="shrink-0 text-faint">·</span>
                    )}
                    {showStatusLabel && indicator && (
                      <span className={cn('shrink-0 lowercase', indicator.meta)}>
                        {indicator.label}
                      </span>
                    )}
                  </span>
                </span>
              )}
              <span className="flex w-full min-w-0 items-center gap-2 font-mono text-[11px] leading-4">
                <span aria-hidden="true" className="flex w-[18px] shrink-0 justify-center">
                  <Icon icon="git-branch" size={12} className={active ? 'text-dim' : 'text-faint'} aria-hidden="true" />
                </span>
                <span className={cn('min-w-0 flex-1 truncate', active ? 'text-soft' : 'text-dim')}>
                  {task.branchName ?? 'no branch'}
                </span>
                <span
                  className="flex shrink-0 items-center"
                  title={task.model ? `${task.agentLabel} · ${describeModel(task.model, task.agentId).name}` : task.agentLabel}
                >
                  {modelIcon}
                </span>
              </span>
            </>
          )}
        </button>
        {!compact && eligible && (
          <button
            aria-label={`Archive task: ${taskName(task)}`}
            title={deadline === undefined ? 'Archive task' : `Archive now. Archives automatically ${new Date(deadline).toLocaleString()}.`}
            className="absolute top-1.5 right-2 z-20 grid size-7 place-items-center border border-line-strong bg-overlay text-dim opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:border-accent/60 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:opacity-50"
            disabled={settling}
            onClick={() => void settle()}
          >
            <Icon icon="archive" size={15} aria-hidden="true" />
          </button>
        )}
        {error && (
          <p role="alert" className={cn('relative z-10 border-t border-danger/30 bg-danger-tint/70 px-3 py-1.5 text-xs text-danger-text', compact && 'px-3.5')}>
            {error}
          </p>
        )}
        {!compact && hasChildren && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={`subtasks-${task.id}`}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} subtasks: ${taskName(task)}`}
            className="relative z-10 flex w-full items-center justify-between gap-2 border-t border-line/70 px-3 py-1.5 font-mono text-[11px] text-dim hover:bg-white/5 hover:text-fg focus-visible:outline focus-visible:outline-accent"
            onClick={toggleExpanded}
          >
            <span>{childCount} {childCount === 1 ? 'subtask' : 'subtasks'}</span>
            <Icon icon="chevron-down" size={14} className={cn('transition-transform', expanded && 'rotate-180')} aria-hidden="true" />
          </button>
        )}
      </article>
      {hasChildren && showChildren && (
        <ol
          id={`subtasks-${task.id}`}
          aria-label={`Subtasks of ${taskName(task)}`}
          className={cn(
            'border-l border-line space-y-0.5',
            compact ? 'ml-9 mr-3.5 mt-0.5 mb-1.5 pl-2' : 'ml-4 mr-0.5 mt-1 mb-0.5 pl-2.5'
          )}
        >
          {snapshot?.children.map((issue) => (
            <li key={issue.id}>
              <div
                className="flex w-full min-w-0 items-center gap-2 min-h-7 px-2 py-1 text-left font-mono text-[11px] text-dim"
                title={issue.title}
              >
                <span className="min-w-0 flex-1 truncate">{issue.title}</span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </li>
  )
}, sameSidebarTaskProps)
