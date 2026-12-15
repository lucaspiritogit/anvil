import type { ComponentPropsWithRef, JSX } from 'react'
import { memo, useEffect, useState } from 'react'
import { Icon, type IconName } from '../icons'
import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import { canSettleTask, isTaskSettled, settlementDeadline } from '@anvil/protocol/task-settlement'
import { isTaskFinishedUnseen } from '@anvil/protocol/task-review'
import { sessionAsksQuestion } from '@anvil/protocol/task-sessions'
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
  reviewable: { glyph: 'review', label: 'Ready to ship', tone: 'text-review', meta: 'text-review-text', quiet: true },
  failed: { glyph: 'failed', label: 'Failed', tone: 'text-danger', meta: 'text-danger-text', quiet: true }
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
      return { ...TASK_INDICATORS.failed, label: presentation.label, quiet: false }
    case 'complete':
      return { ...TASK_INDICATORS.done, label: presentation.label }
  }
}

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
  machineName: string
  snapshot?: TaskIssueSnapshot | null
  project?: Project
  now: number
  active: boolean
  compact?: boolean
  origin?: string
  session?: boolean
  sessionWorking?: number
  sessionNeedsYou?: number
  scoped?: boolean
  onToggleScope?: (taskId: string) => void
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

export const SidebarTask = memo(function SidebarTask({ task, machineName, snapshot, project, now, active, compact = false, origin, session = false, sessionWorking = 0, sessionNeedsYou = 0, scoped = false, onToggleScope, rowProps, onNavigate }: SidebarTaskProps): JSX.Element {
  const openTask = useStore((state) => state.openTask)
  const archived = isTaskSettled(task)
  const toggleArchive = useStore((state) => archived ? state.unarchiveTask : state.settleTask)
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const markTaskSeen = useStore((state) => state.markTaskSeen)
  const finishedUnseen = isTaskFinishedUnseen(task, seenAt)
  const shipping = useStore((state) => Boolean(state.shippingTaskIds[task.id]))
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const eligible = archived || canSettleTask(task)
  const deadline = settlementDeadline(task)
  const presentation = taskIssuePresentation(task, snapshot)
  const taskState = shipping ? TASK_INDICATORS.shipping : presentation ? taskIssueIndicator(presentation) : taskIndicator(task, finishedUnseen)
  const indicator = session && !compact && (taskState?.glyph === 'done' || taskState?.glyph === 'review') ? undefined : taskState
  const noun = session ? 'session' : 'task'
  const asks = session && task.status !== 'running' && sessionAsksQuestion(task)
  const sessionLine = task.status === 'running' ? 'Working'
    : task.lastMessage ?? (task.status === 'failed' ? task.error?.trim().split('\n')[0] || 'Failed' : task.status === 'pending' ? 'Queued' : 'No reply yet')
  const sessionCounts = sessionWorking + sessionNeedsYou > 0 && (
    <>
      {sessionWorking > 0 && <span className="flex items-center gap-0.5 text-run-text"><StatusGlyph glyph="running" />{sessionWorking}</span>}
      {sessionNeedsYou > 0 && <span className="flex items-center gap-0.5 text-review-text"><StatusGlyph glyph="review" />{sessionNeedsYou}</span>}
    </>
  )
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
    <span role={indicator ? 'img' : undefined} aria-label={indicator?.label} title={indicator?.label} className={cn('flex shrink-0 items-center justify-center', compact ? 'w-4 text-xs' : 'w-[18px] text-[13px]', landing ? 'text-ember-400' : indicator?.tone ?? (session && (finishedUnseen || active) ? 'text-ember-400' : 'text-faint'))}>
      {landing ? <span aria-hidden="true" className="font-mono">◇</span>
        : indicator && 'icon' in indicator ? <Icon icon={indicator.icon} size={compact ? 14 : 15} aria-hidden="true" />
        : indicator ? <StatusGlyph glyph={indicator.glyph} />
          : <Icon icon={session ? 'waypoints' : 'folder'} size={compact ? 14 : 15} aria-hidden="true" />}
    </span>
  )

  const modelCompany = task.model ? describeModel(task.model, task.agentId).company : ''
  const modelIcon = modelCompany ? <ProviderIcon company={modelCompany} size={14} /> : <AgentIcon agentId={task.agentId} label={task.agentLabel} size={14} />

  useEffect(() => {
    if (active && finishedUnseen) markTaskSeen(task.id)
  }, [active, finishedUnseen, markTaskSeen, task.id])

  const changeArchiveStatus = async (): Promise<void> => {
    if (updating) return
    setUpdating(true)
    setError(null)
    try {
      await toggleArchive(task.id)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setUpdating(false)
    }
  }

  const machine = (
    <span className={cn('flex items-center gap-1 font-mono text-[11px] text-dim', compact ? 'min-w-0' : 'max-w-[38%] shrink-0')} title={`Server: ${machineName}`}>
      <Icon icon="pc-case" size={12} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{machineName}</span>
    </span>
  )

  const title = [
    `Server: ${machineName}`,
    ...(project ? [project.name] : []),
    ...(origin ? [`Started by: ${origin}`] : []),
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
          active ? 'bg-ember-950 shadow-[inset_2px_0_0_var(--color-accent)]' : 'hover:bg-hover',
          landing && 'sidebar-task-landed'
        )}
      >
        {active && <SidebarCardDither />}
        <button
          aria-label={`Open ${noun}: ${taskName(task)}`}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'relative z-10 flex w-full min-w-0 text-left focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent',
            compact ? 'items-center gap-2 px-3.5 py-2' : 'flex-col gap-0.5 px-3.5 py-2'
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
              <span className="flex min-w-20 items-center justify-end gap-2 group-hover:invisible group-focus-within:invisible [@media(hover:none)]:invisible">
                {machine}
                <span className={cn('shrink-0 font-mono text-[11px]', active ? 'text-soft' : 'text-dim')}>
                  {relativeAge(task.settledAt ?? task.startedAt, now)}
                </span>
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
              {session ? (
                <span className="flex w-full min-w-0 items-center gap-2 text-xs leading-4">
                  <span className="flex w-[18px] shrink-0 justify-center">
                    {asks ? <span aria-hidden="true" className="font-mono font-semibold text-ember-400">?</span> : project && <ProjectAvatar project={project} size={18} />}
                  </span>
                  <span data-session-line className={cn('min-w-0 flex-1 truncate', task.status === 'running' ? 'text-run-text' : asks ? 'text-fg' : active ? 'text-soft' : 'text-dim')}>
                    {sessionLine}
                  </span>
                  {sessionCounts && <span aria-hidden="true" className="invisible flex shrink-0 items-center gap-2 px-1 font-mono text-[11px]">{sessionCounts}</span>}
                </span>
              ) : (
              <span className="flex w-full min-w-0 items-center gap-2 font-mono text-[11px] leading-4">
                <span className="flex w-[18px] shrink-0 justify-center">
                  {project && <ProjectAvatar project={project} size={18} />}
                </span>
                <span className={cn('flex min-w-0 flex-1 items-center gap-1.5', active ? 'text-soft' : 'text-dim')}>
                  {project && <span className="truncate">{project.name}</span>}
                  {origin ? (
                    <span data-task-origin className="min-w-0 flex-1 truncate text-ember-400" title={`Started by ${origin}`}>
                      ↳ {origin}
                    </span>
                  ) : task.branchName && (
                    <span className="min-w-0 flex-1 truncate text-faint" title={task.branchName}>
                      {project && '· '}{task.branchName}
                    </span>
                  )}
                  {showStatusLabel && indicator && (
                    <span className={cn('shrink-0 lowercase', indicator.meta)}>
                      {indicator.label}
                    </span>
                  )}
                </span>
                {machine}
                <span
                  className="flex shrink-0 items-center"
                  title={task.model ? `${task.agentLabel} · ${describeModel(task.model, task.agentId).name}` : task.agentLabel}
                >
                  {modelIcon}
                </span>
              </span>
              )}
            </>
          )}
        </button>
        {session && !compact && sessionCounts && (
          <button
            type="button"
            aria-pressed={scoped}
            aria-label={`${scoped ? 'Show all tasks' : `Show only tasks started by ${taskName(task)}`}: ${sessionWorking} working, ${sessionNeedsYou} need you`}
            title={scoped ? 'Show all tasks' : 'Show only the tasks this session started'}
            className={cn(
              'absolute bottom-1.5 right-2.5 z-20 flex h-5 items-center gap-2 px-1 font-mono text-[11px] hover:bg-overlay focus-visible:outline focus-visible:outline-accent',
              scoped && 'bg-overlay shadow-[inset_0_0_0_1px_var(--color-line-strong)]'
            )}
            onClick={() => onToggleScope?.(task.id)}
          >
            {sessionCounts}
          </button>
        )}
        {eligible && (
          <button
            aria-label={`${archived ? 'Unarchive' : 'Archive'} ${noun}: ${taskName(task)}`}
            title={archived ? `Unarchive ${noun}` : deadline === undefined ? `Archive ${noun}` : `Archive now. Archives automatically ${new Date(deadline).toLocaleString()}.`}
            className={cn(
              'absolute right-2 z-20 grid place-items-center border border-line-strong bg-overlay text-dim opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:border-accent/60 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:opacity-50',
              archived ? 'top-1 h-6 px-2 text-xs font-medium text-fg [@media(hover:none)]:opacity-100' : compact ? 'top-0.5 size-7' : session ? 'top-0.5 size-6' : 'top-1.5 size-7'
            )}
            disabled={updating}
            onClick={() => void changeArchiveStatus()}
          >
            {archived ? 'Unarchive' : <Icon icon="archive" size={15} aria-hidden="true" />}
          </button>
        )}
        {error && (
          <p role="alert" className={cn('relative z-10 border-t border-danger/30 bg-danger-tint/70 px-3 py-1.5 text-xs text-danger-text', compact && 'px-3.5')}>
            {error}
          </p>
        )}
      </article>
    </li>
  )
}, sameSidebarTaskProps)
