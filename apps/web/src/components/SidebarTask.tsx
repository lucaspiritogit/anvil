import type { JSX, MouseEvent, ReactNode } from 'react'
import { memo, useEffect, useState } from 'react'
import { SidebarGlyph } from './SidebarGlyph'
import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import { canSettleTask, isTaskSettled, settlementDeadline } from '@anvil/protocol/task-settlement'
import { isTaskFinishedUnseen } from '@anvil/protocol/task-review'
import { sessionAsksQuestion } from '@anvil/protocol/task-sessions'
import { useStore } from '../state/store'
import { cancelTaskIntent, intendToOpenTask } from '../state/task-prefetch'
import { taskName } from '../task-name'
import { useSessionPins } from '../state/session-pins'
import { SessionTitle } from './SessionTitle'
import { IS_MAC } from '../keys'
import { cn } from '../ui'
import { openTaskContextMenu } from './TaskContextMenu'
import { SidebarCardDither } from './SidebarCardDither'
import { SessionSwatch } from './SessionArt'
import { useTheme } from '../state/theme'
import { describeModel } from '../model-options'
import { TASK_STATUS, type TaskStatusKind } from './task-status'
import { taskRelativeTime, taskRowMeta, type SidebarTreeSession, type SidebarTreeTask } from './sidebar-grouping'

const LANDING_MS = 2000

interface TaskBadge { label: string; tone: string }

function taskBadge(task: Task, shipping: boolean, snapshot?: TaskIssueSnapshot | null): TaskBadge | undefined {
  if (shipping) return { label: 'Shipping', tone: 'text-run-text animate-breathe' }
  if (task.deliveryStatus === 'merge_conflict') return { label: 'Resolving conflicts', tone: 'text-run-text' }
  if (task.deliveryStatus === 'reviewable' && task.pullRequest) return { label: 'Open PR', tone: 'text-ok-text' }
  if (task.deliveryStatus === 'approved') return { label: 'Shipped', tone: 'text-ok-text' }
  if (taskIssuePresentation(task, snapshot)?.status === 'blocked') return { label: 'Blocked', tone: 'text-danger-text' }
  return undefined
}

export function StatusMarker({ status, kind, landing = false, label }: {
  status: TaskStatusKind
  kind: 'session' | 'task'
  landing?: boolean
  label?: string
}): JSX.Element {
  const style = TASK_STATUS[status]
  const name = label ?? style.label
  return (
    <span role="img" aria-label={name} title={name} className="flex size-[18px] shrink-0 items-center justify-center">
      <SidebarGlyph icon={status} size={16}
        className={cn(landing ? 'text-ember-400' : style.text, status === 'running' && 'motion-safe:animate-breathe')} />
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
  const theme = useTheme((state) => state.theme)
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
    if (active && finishedUnseen && task.triage?.seenAt !== 0) markTaskSeen(task.id)
  }, [active, finishedUnseen, markTaskSeen, task.id, task.triage?.seenAt])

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
        'group relative overflow-hidden rounded-ui-lg transition-colors duration-[120ms]',
        active ? 'bg-ember-950 ring-1 ring-inset ring-ember-800' : 'hover:bg-hover',
        landing && 'sidebar-task-landed'
      )}
    >
      {active && <SidebarCardDither key={theme} />}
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
      <span className={cn('absolute right-1.5 top-1 z-20 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-pressed=true]]:opacity-100 [@media(hover:none)]:opacity-100')}>
        {actions}
        {!archived && <button
          type="button"
          aria-label={`Inbox actions for ${taskName(task)}`}
          title="Inbox actions"
          aria-haspopup="menu"
          className="grid size-6 place-items-center rounded-ui-sm border border-line-strong bg-overlay text-dim hover:border-accent/60 hover:text-fg focus-visible:text-fg"
          onClick={(event) => openTaskContextMenu(event, task.id)}
        >•••</button>}
        {eligible && (
          <button
            aria-label={`${archived ? 'Unarchive' : 'Archive'} ${noun}: ${taskName(task)}`}
            title={archived ? `Unarchive ${noun}` : deadline === undefined ? `Archive ${noun}` : `Archive now. Archives automatically ${new Date(deadline).toLocaleString()}.`}
            className={cn(
              'grid place-items-center rounded-ui-sm border border-line-strong bg-overlay text-dim hover:border-accent/60 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:opacity-50',
              archived ? 'h-6 px-2 text-xs font-medium text-fg' : 'size-6'
            )}
            disabled={updating}
            onClick={() => void changeArchiveStatus()}
          >
            {archived ? 'Unarchive' : <SidebarGlyph icon="archive" size={14} />}
          </button>
        )}
      </span>
      {error && (
        <p role="alert" className="relative z-10 border-t border-danger/30 bg-danger-tint/70 px-3 py-1.5 text-xs text-danger-text">
          {error}
        </p>
      )}
    </article>
  )
}

function RowTime({ task, now, active }: { task: Task; now: number; active: boolean }): JSX.Element {
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const unseen = isTaskFinishedUnseen(task, seenAt) && (!active || task.triage?.seenAt === 0)
  const wake = task.triage?.snoozedUntil
  return (
    <span className={cn(
      'flex shrink-0 items-center gap-1.5 font-mono text-[12px] leading-5 tabular-nums transition-opacity',
      active ? 'text-soft' : 'text-dim',
      'group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:opacity-0'
    )}>
      {unseen && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />}
      {wake && wake > now ? <span title={`Snoozed until ${new Date(wake).toLocaleString()}`}>◷ {new Date(wake).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span> : taskRelativeTime(task, now)}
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
        <StatusMarker status={marker} kind="task" landing={landing} label={`${standalone ? 'Standalone task' : 'Task'} · ${badge?.label ?? TASK_STATUS[marker].label}`} />
        <span className={cn('min-w-0 flex-1 truncate text-[13.5px] leading-5', active ? 'font-medium text-fg' : status === 'running' || standalone ? 'text-fg' : 'text-soft group-hover:text-fg')}>
          <SessionTitle task={task} />
        </span>
        <RowTime task={task} now={now} active={active} />
      </span>
      {sub.length > 0 && (
        <span className={cn('flex w-full min-w-0 items-center gap-1.5 pl-[26px] text-[12px] leading-4', active ? 'text-soft' : 'text-dim')}>
          {sub.flatMap((node, index) => index === 0 ? [node] : [<span key={`sep-${index}`} aria-hidden="true" className="text-faint">·</span>, node])}
        </span>
      )}
    </RowShell>
  )
})

export const SidebarSessionRow = memo(function SidebarSessionRow({ pin, full, group, machineName, now, active, expanded, onToggle, scoped, onToggleScope, onNavigate }: {
  pin: number
  full: boolean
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
      className="gap-0.5 py-2 pl-2 pr-2.5"
      leading={totalChildren > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} tasks in ${name}`}
          title={expanded ? 'Collapse tasks' : 'Expand tasks'}
          className="absolute bottom-1.5 right-1.5 z-20 grid size-5 rounded-ui-xs place-items-center text-dim hover:bg-overlay hover:text-fg focus-visible:outline focus-visible:outline-accent"
          onClick={() => onToggle(task.id)}
        >
          <SidebarGlyph icon="expand" size={13} className={cn('transition-transform duration-[120ms] motion-reduce:transition-none', expanded && 'rotate-90')} />
        </button>
      )}
      actions={<>
        {task.settledAt === undefined && <button type="button" disabled={!pin && full}
          aria-label={(pin ? 'Unpin ' : 'Pin ') + name}
          title={pin ? 'Unpin session' : full ? 'Unpin a session first' : 'Pin session for keyboard access'}
          onClick={() => useSessionPins.getState().toggle(task, useStore.getState().tasks)}
          className="h-6 rounded-ui-sm border border-line-strong bg-overlay px-1.5 text-xs text-dim hover:text-fg disabled:text-faint">
          {pin ? 'Unpin' : 'Pin'}
        </button>}
        {totalChildren > 0 && (
          <button
            type="button"
            aria-pressed={scoped}
            aria-label={scoped ? 'Show all tasks on the board' : `Show tasks started by ${name} on the board`}
            title={scoped ? 'Show all tasks on the board' : 'Show this session\'s tasks on the board'}
            className={cn(
              'grid size-6 place-items-center rounded-ui-sm border border-line-strong bg-overlay text-dim hover:border-accent/60 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent',
              scoped && 'border-accent/60 text-fg'
            )}
            onClick={() => onToggleScope(task.id)}
          >
            <SidebarGlyph icon="board" size={14} />
          </button>
        )}
      </>}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        {pin > 0 && <span className="font-mono text-xs text-accent">#{pin}</span>}
        <span role="img" aria-label={`Session · ${TASK_STATUS[status].label}`} title={`Session · ${TASK_STATUS[status].label}`}
          className={cn('relative mt-0.5 -mb-5 shrink-0 self-start', landing && 'brightness-125')}>
          <SessionSwatch id={task.id} size={28} />
          {status !== 'idle' && <span aria-hidden="true" className="absolute -bottom-1 -right-1 grid size-3.5 place-items-center rounded-full bg-void">
            <span className={cn('size-2 rounded-full bg-current', TASK_STATUS[status].text, status === 'running' && 'motion-safe:animate-breathe')} />
          </span>}
        </span>
        <span className={cn('min-w-0 flex-1 truncate text-[14px] leading-5', 'font-semibold text-fg')}>
          <SessionTitle task={task} />
        </span>
        {badge ? (
          <span
            data-attention-badge
            title={badge.map((child) => `${taskName(child.task)}: ${TASK_STATUS[child.status].label}`).join('\n')}
            aria-label={`${badge.length} ${badge.length === 1 ? 'task needs' : 'tasks need'} you`}
            className={cn('flex h-[18px] shrink-0 items-center rounded-ui-xs px-1.5 font-mono text-[11px] font-semibold tabular-nums transition-opacity', TASK_STATUS[badge[0].status].tint, TASK_STATUS[badge[0].status].text, 'group-hover:opacity-0 group-focus-within:opacity-0')}
          >
            {badge.length}
          </span>
        ) : <RowTime task={task} now={now} active={active} />}
      </span>
      <span className={cn('flex w-full min-w-0 items-center gap-1.5 pl-9 pr-6 text-[12px] leading-4', active ? 'text-soft' : 'text-dim')}>
        {sub}
      </span>
    </RowShell>
  )
})
