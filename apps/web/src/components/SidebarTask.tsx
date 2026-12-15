import type { JSX, MouseEvent, ReactNode } from 'react'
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
import { StatusGlyph } from './StatusGlyph'
import { SidebarCardDither } from './SidebarCardDither'
import { describeModel } from '../model-options'
import { TASK_STATUS, type TaskStatusKind } from './task-status'
import { taskRelativeTime, taskRowMeta, type SidebarTreeSession, type SidebarTreeTask } from './sidebar-grouping'

const LANDING_MS = 2000

const SQUARE_FILL: Record<TaskStatusKind, string> = {
  running: '',
  'needs-input': 'bg-warn-tint',
  review: 'bg-review-tint',
  done: 'bg-ok',
  failed: 'bg-danger-tint',
  idle: ''
}

interface TaskBadge { icon?: IconName; label: string; tone: string }

function taskBadge(task: Task, shipping: boolean, snapshot?: TaskIssueSnapshot | null): TaskBadge | undefined {
  if (shipping) return { icon: 'arrow-big-up', label: 'Shipping', tone: 'text-run-text animate-breathe' }
  if (task.deliveryStatus === 'merge_conflict') return { label: 'Resolving conflicts', tone: 'text-run-text' }
  if (task.deliveryStatus === 'reviewable' && task.pullRequest) return { icon: 'git-branch', label: 'Open PR', tone: 'text-ok-text' }
  if (task.deliveryStatus === 'approved') return { icon: 'merge', label: 'Shipped', tone: 'text-ok-text' }
  if (taskIssuePresentation(task, snapshot)?.status === 'blocked') return { label: 'Blocked', tone: 'text-danger-text' }
  return undefined
}

export function StatusMarker({ status, shape, standalone = false, landing = false, label }: {
  status: TaskStatusKind
  shape: 'dot' | 'square'
  standalone?: boolean
  landing?: boolean
  label?: string
}): JSX.Element {
  const style = TASK_STATUS[status]
  const name = label ?? style.label
  return (
    <span role="img" aria-label={name} title={name} className="flex size-[18px] shrink-0 items-center justify-center">
      {landing ? <span aria-hidden="true" className="font-mono text-[13px] text-ember-400">◇</span>
        : status === 'running' ? <StatusGlyph glyph="running" className="text-[13px] text-run" />
        : shape === 'dot' ? <span aria-hidden="true" className={cn('size-2 rounded-full', style.bg)} />
        : (
          <span
            aria-hidden="true"
            className={cn('size-[9px] border-[1.5px]', style.border, SQUARE_FILL[status], standalone && status !== 'done' && 'border-dashed')}
          />
        )}
    </span>
  )
}

function useLanding(taskId: string): boolean {
  const createdAt = useStore((state) => state.createdTask?.id === taskId ? state.createdTask.at : null)
  const [landing, setLanding] = useState(false)
  useEffect(() => {
    if (createdAt === null) return
    const remaining = createdAt + LANDING_MS - Date.now()
    if (remaining <= 0) return
    setLanding(true)
    const timer = setTimeout(() => setLanding(false), remaining)
    return () => clearTimeout(timer)
  }, [createdAt])
  return landing
}

function RowShell({ task, noun, active, machineName, project, landing, className, leading, actions, onNavigate, children }: {
  task: Task
  noun: 'session' | 'task'
  active: boolean
  machineName: string
  project?: Project
  landing: boolean
  className: string
  leading?: ReactNode
  actions?: ReactNode
  onNavigate?: () => void
  children: ReactNode
}): JSX.Element {
  const openTask = useStore((state) => state.openTask)
  const archived = isTaskSettled(task)
  const toggleArchive = useStore((state) => archived ? state.unarchiveTask : state.settleTask)
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const markTaskSeen = useStore((state) => state.markTaskSeen)
  const finishedUnseen = isTaskFinishedUnseen(task, seenAt)
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const eligible = archived || canSettleTask(task)
  const deadline = settlementDeadline(task)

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

  const model = task.model ? `${task.agentLabel} · ${describeModel(task.model, task.agentId).name}` : task.agentLabel
  const title = [
    `Server: ${machineName}`,
    model,
    ...(project ? [project.name] : []),
    task.prompt,
    ...(task.pullRequest ? [task.pullRequest.url, `${IS_MAC ? '⌘' : 'Ctrl'}+click to open pull request`] : [])
  ].join('\n')

  const open = (event: MouseEvent<HTMLButtonElement>): void => {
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
    <article
      data-unseen={finishedUnseen && !active ? '' : undefined}
      className={cn(
        'group relative overflow-hidden transition-colors duration-[120ms]',
        active ? 'bg-ember-950 shadow-[inset_2px_0_0_var(--color-accent)]' : 'hover:bg-hover',
        landing && 'sidebar-task-landed'
      )}
    >
      {active && <SidebarCardDither />}
      {leading}
      <button
        aria-label={`Open ${noun}: ${taskName(task)}`}
        aria-current={active ? 'page' : undefined}
        className={cn('relative z-10 flex w-full min-w-0 flex-col text-left focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent', className)}
        onClick={open}
        onPointerEnter={active ? undefined : () => intendToOpenTask(task.id)}
        onPointerLeave={cancelTaskIntent}
        onFocus={active ? undefined : () => intendToOpenTask(task.id)}
        onContextMenu={(event) => openTaskContextMenu(event, task.id)}
        title={title}
      >
        {children}
      </button>
      {(eligible || actions) && (
        <span className="absolute right-2 top-1 z-20 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-pressed=true]]:opacity-100 [@media(hover:none)]:opacity-100">
          {actions}
          {eligible && (
            <button
              aria-label={`${archived ? 'Unarchive' : 'Archive'} ${noun}: ${taskName(task)}`}
              title={archived ? `Unarchive ${noun}` : deadline === undefined ? `Archive ${noun}` : `Archive now. Archives automatically ${new Date(deadline).toLocaleString()}.`}
              className={cn(
                'grid place-items-center border border-line-strong bg-overlay text-dim hover:border-accent/60 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:opacity-50',
                archived ? 'h-6 px-2 text-xs font-medium text-fg' : 'size-6'
              )}
              disabled={updating}
              onClick={() => void changeArchiveStatus()}
            >
              {archived ? 'Unarchive' : <Icon icon="archive" size={14} aria-hidden="true" />}
            </button>
          )}
        </span>
      )}
      {error && (
        <p role="alert" className="relative z-10 border-t border-danger/30 bg-danger-tint/70 px-3 py-1.5 text-xs text-danger-text">
          {error}
        </p>
      )}
    </article>
  )
}

function RowTime({ task, now, active, hideOnHover }: { task: Task; now: number; active: boolean; hideOnHover: boolean }): JSX.Element {
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const unseen = isTaskFinishedUnseen(task, seenAt) && !active
  return (
    <span className={cn(
      'flex shrink-0 items-center gap-1.5 font-mono text-[12px] leading-5 tabular-nums transition-opacity',
      active ? 'text-soft' : 'text-dim',
      hideOnHover && 'group-hover:opacity-0 group-focus-within:opacity-0'
    )}>
      {unseen && <span aria-hidden="true" className="size-1.5 shrink-0 bg-accent" />}
      {taskRelativeTime(task, now)}
    </span>
  )
}

export const SidebarTaskRow = memo(function SidebarTaskRow({ item, machineName, snapshot, now, active, standalone = false, onNavigate }: {
  item: SidebarTreeTask
  machineName: string
  snapshot?: TaskIssueSnapshot | null
  now: number
  active: boolean
  standalone?: boolean
  onNavigate?: () => void
}): JSX.Element {
  const { task, project, status } = item
  const shipping = useStore((state) => Boolean(state.shippingTaskIds[task.id]))
  const landing = useLanding(task.id)
  const meta = taskRowMeta(task, snapshot?.children.length)
  const badge = taskBadge(task, shipping, snapshot)
  const eligible = isTaskSettled(task) || canSettleTask(task)
  const marker = shipping ? 'running' : status
  const sub = [
    standalone && project && <span key="project" className="truncate">{project.name}</span>,
    meta?.kind === 'diff' && (
      <span key="meta" className="shrink-0 font-mono tabular-nums" aria-label={`${meta.additions} additions, ${meta.deletions} deletions`}>
        <span className={meta.additions ? 'text-ok-text' : 'text-faint'}>+{meta.additions}</span> <span className={meta.deletions ? 'text-danger-text' : 'text-faint'}>−{meta.deletions}</span>
      </span>
    ),
    meta?.kind === 'steps' && <span key="meta" className="shrink-0 font-mono tabular-nums">{meta.label}</span>,
    badge && (
      <span key="badge" className={cn('flex shrink-0 items-center gap-1 lowercase', badge.tone)}>
        {badge.icon && <Icon icon={badge.icon} size={12} aria-hidden="true" />}
        {badge.label}
      </span>
    )
  ].filter(Boolean)
  return (
    <RowShell
      task={task}
      noun="task"
      active={active}
      machineName={machineName}
      project={project}
      landing={landing}
      onNavigate={onNavigate}
      className={cn('gap-0.5 py-1.5 pr-3', standalone ? 'pl-7' : 'pl-2')}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <StatusMarker status={marker} shape="square" standalone={standalone} landing={landing} label={`${standalone ? 'Standalone task' : 'Task'} · ${badge?.label ?? TASK_STATUS[marker].label}`} />
        <span className={cn('min-w-0 flex-1 truncate text-[13.5px] leading-5', active ? 'font-medium text-fg' : status === 'running' || standalone ? 'text-fg' : 'text-soft group-hover:text-fg')}>
          <SessionTitle task={task} />
        </span>
        <RowTime task={task} now={now} active={active} hideOnHover={eligible} />
      </span>
      {sub.length > 0 && (
        <span className={cn('flex w-full min-w-0 items-center gap-1.5 pl-[26px] text-[12px] leading-4', active ? 'text-soft' : 'text-dim')}>
          {sub.flatMap((node, index) => index === 0 ? [node] : [<span key={`sep-${index}`} aria-hidden="true" className="text-faint">·</span>, node])}
        </span>
      )}
    </RowShell>
  )
})

export const SidebarSessionRow = memo(function SidebarSessionRow({ group, machineName, now, active, expanded, onToggle, scoped, onToggleScope, onNavigate }: {
  group: SidebarTreeSession
  machineName: string
  now: number
  active: boolean
  expanded: boolean
  onToggle: (sessionId: string) => void
  scoped: boolean
  onToggleScope: (sessionId: string) => void
  onNavigate?: () => void
}): JSX.Element {
  const { session: task, project, status, totalChildren, runningChildren, attention } = group
  const landing = useLanding(task.id)
  const asks = task.status !== 'running' && sessionAsksQuestion(task)
  const eligible = isTaskSettled(task) || canSettleTask(task)
  const badge = !expanded && attention.length > 0 ? attention : undefined
  const name = taskName(task)
  const sub = asks
    ? <span data-session-line className="min-w-0 truncate text-warn-text">{task.lastMessage}</span>
    : (
      <>
        {project && <span className="truncate">{project.name}</span>}
        {project && <span aria-hidden="true" className="text-faint">·</span>}
        <span className="shrink-0">{totalChildren ? `${totalChildren} task${totalChildren === 1 ? '' : 's'}` : 'no tasks'}</span>
        {runningChildren > 0 && (
          <>
            <span aria-hidden="true" className="text-faint">·</span>
            <span className="shrink-0 text-run-text">{runningChildren} running</span>
          </>
        )}
      </>
    )
  return (
    <RowShell
      task={task}
      noun="session"
      active={active}
      machineName={machineName}
      project={project}
      landing={landing}
      onNavigate={onNavigate}
      className="gap-0.5 py-2 pl-7 pr-3"
      leading={totalChildren > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} tasks in ${name}`}
          title={expanded ? 'Collapse tasks' : 'Expand tasks'}
          className="absolute left-1.5 top-2 z-20 grid size-5 place-items-center text-faint hover:bg-overlay hover:text-fg focus-visible:outline focus-visible:outline-accent"
          onClick={() => onToggle(task.id)}
        >
          <Icon icon="chevron-right" size={13} aria-hidden="true" className={cn('transition-transform duration-[120ms] motion-reduce:transition-none', expanded && 'rotate-90')} />
        </button>
      )}
      actions={totalChildren > 0 && (
        <button
          type="button"
          aria-pressed={scoped}
          aria-label={scoped ? 'Show all tasks on the board' : `Show tasks started by ${name} on the board`}
          title={scoped ? 'Show all tasks on the board' : 'Show this session\'s tasks on the board'}
          className={cn(
            'grid size-6 place-items-center border border-line-strong bg-overlay text-dim hover:border-accent/60 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent',
            scoped && 'border-accent/60 text-fg'
          )}
          onClick={() => onToggleScope(task.id)}
        >
          <Icon icon="square-kanban" size={14} aria-hidden="true" />
        </button>
      )}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <StatusMarker status={status} shape="dot" landing={landing} label={`Session · ${TASK_STATUS[status].label}`} />
        <span className={cn('min-w-0 flex-1 truncate text-[14px] leading-5', active ? 'font-semibold text-fg' : 'font-medium text-fg')}>
          <SessionTitle task={task} />
        </span>
        {badge ? (
          <span
            data-attention-badge
            title={badge.map((child) => `${taskName(child.task)}: ${TASK_STATUS[child.status].label}`).join('\n')}
            aria-label={`${badge.length} ${badge.length === 1 ? 'task needs' : 'tasks need'} you`}
            className={cn('flex h-4 shrink-0 items-center px-1.5 font-mono text-[11px] font-semibold tabular-nums transition-opacity', TASK_STATUS[badge[0].status].tint, TASK_STATUS[badge[0].status].text, eligible && 'group-hover:opacity-0 group-focus-within:opacity-0')}
          >
            {badge.length}
          </span>
        ) : <RowTime task={task} now={now} active={active} hideOnHover={eligible || totalChildren > 0} />}
      </span>
      <span className={cn('flex w-full min-w-0 items-center gap-1.5 pl-[26px] text-[12px] leading-4', active ? 'text-soft' : 'text-dim')}>
        {sub}
      </span>
    </RowShell>
  )
})
