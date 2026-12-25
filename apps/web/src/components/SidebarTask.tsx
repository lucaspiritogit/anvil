import type { JSX, MouseEvent, ReactNode } from 'react'
import { memo, useEffect, useState } from 'react'
import { SidebarGlyph } from './SidebarGlyph'
import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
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
import { describeModel } from '../model-options'
import { needsAttention, TASK_STATUS, type TaskStatusKind } from './task-status'
import { taskRelativeTime, taskRowMeta, type SidebarTreeSession, type SidebarTreeTask } from './sidebar-grouping'

const MARKER_TONE: Partial<Record<TaskStatusKind, string>> = { done: 'text-dim', idle: 'text-faint' }

function taskBadge(task: Task, shipping: boolean, snapshot?: TaskIssueSnapshot | null): string | undefined {
  if (shipping) return 'Shipping'
  if (task.deliveryStatus === 'merge_conflict') return 'Resolving conflicts'
  if (task.deliveryStatus === 'reviewable' && task.pullRequest) return 'Open PR'
  if (task.deliveryStatus === 'approved') return 'Shipped'
  if (taskIssuePresentation(task, snapshot)?.status === 'blocked') return 'Blocked'
  return undefined
}

function StatusMarker({ status, label, className }: { status: TaskStatusKind; label: string; className?: string }): JSX.Element {
  return (
    <span role="img" aria-label={label} title={label} className={cn('grid size-4 shrink-0 place-items-center', className)}>
      <StatusGlyph glyph={TASK_STATUS[status].glyph} size={14} className={MARKER_TONE[status] ?? TASK_STATUS[status].text} />
    </span>
  )
}

function RowShell({ task, noun, active, machineName, project, details = [], className = 'pl-2', leading, onNavigate, children }: {
  task: Task
  noun: 'session' | 'task'
  active: boolean
  machineName: string
  project?: Project
  details?: string[]
  className?: string
  leading?: ReactNode
  onNavigate?: () => void
  children: ReactNode
}): JSX.Element {
  const openTask = useStore((state) => state.openTask)
  const menuOpen = useStore((state) => state.taskMenu?.taskId === task.id)
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const markTaskSeen = useStore((state) => state.markTaskSeen)
  const finishedUnseen = isTaskFinishedUnseen(task, seenAt)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (active && finishedUnseen && task.triage?.seenAt !== 0) markTaskSeen(task.id)
  }, [active, finishedUnseen, markTaskSeen, task.id, task.triage?.seenAt])

  const model = task.model ? `${task.agentLabel} · ${describeModel(task.model, task.agentId).name}` : task.agentLabel
  const title = [
    `Server: ${machineName}`,
    model,
    ...(project ? [project.name] : []),
    ...details,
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
      className={cn('group relative rounded-ui-sm', !active && 'hover:bg-selected/50', menuOpen && !active && 'bg-selected/50')}
    >
      {active && <span data-motion-active aria-hidden="true" className="absolute inset-0 -z-10 rounded-ui-sm bg-selected" />}
      {leading}
      <button
        aria-label={`Open ${noun}: ${taskName(task)}`}
        aria-current={active ? 'page' : undefined}
        className={cn('flex w-full min-w-0 flex-col rounded-ui-sm pr-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', className)}
        onClick={open}
        onPointerEnter={active ? undefined : () => intendToOpenTask(task.id)}
        onPointerLeave={cancelTaskIntent}
        onFocus={active ? undefined : () => intendToOpenTask(task.id)}
        onContextMenu={(event) => openTaskContextMenu(event, task.id, onNavigate)}
        title={title}
      >
        {children}
      </button>
      <button
        type="button"
        aria-label={`Actions for ${taskName(task)}`}
        title="Actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-row-actions
        className={cn(
          'absolute right-1 top-[3px] grid size-6 place-items-center rounded-ui-sm text-dim transition-opacity duration-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent group-hover:opacity-100 group-has-focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
          menuOpen ? 'bg-hover text-fg opacity-100' : 'opacity-0'
        )}
        onClick={(event) => openTaskContextMenu(event, task.id, onNavigate)}
      >
        <SidebarGlyph icon="more" size={15} />
      </button>
      {error && (
        <p role="alert" className="px-2 pb-1.5 text-xs text-danger-text">
          {error}
        </p>
      )}
    </article>
  )
}

const TRAILING = 'flex min-w-6 shrink-0 items-center justify-end gap-1.5 text-[12px] tabular-nums text-dim transition-opacity duration-100 group-hover:opacity-0 group-has-focus-visible:opacity-0 [@media(hover:none)]:opacity-0'

function RowTime({ task, now, active }: { task: Task; now: number; active: boolean }): JSX.Element {
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const unseen = isTaskFinishedUnseen(task, seenAt) && (!active || task.triage?.seenAt === 0)
  const wake = task.triage?.snoozedUntil
  return (
    <span className={TRAILING}>
      {unseen && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />}
      {wake && wake > now
        ? <span title={`Snoozed until ${new Date(wake).toLocaleString()}`} className="flex items-center gap-1">
          <SidebarGlyph icon="snoozed" size={12} />{new Date(wake).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </span>
        : taskRelativeTime(task, now)}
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
  const meta = taskRowMeta(task, snapshot?.children.length)
  const badge = taskBadge(task, shipping, snapshot)
  const marker = shipping ? 'running' : status
  return (
    <RowShell
      task={task}
      noun="task"
      active={active}
      machineName={machineName}
      project={project}
      details={[...(badge ? [badge] : []), ...(meta ? [meta.label] : [])]}
      onNavigate={onNavigate}
      className={standalone ? undefined : 'pl-6'}
    >
      <span className="flex h-[30px] w-full min-w-0 items-center gap-2">
        <StatusMarker status={marker} label={`${standalone ? 'Standalone task' : 'Task'} · ${badge ?? TASK_STATUS[marker].label}`} />
        <span className="flex h-5 min-w-0 flex-1 flex-wrap overflow-hidden text-[13px] leading-5">
          <span className={cn('fade-end max-w-full', active || needsAttention(status) || status === 'running' ? 'text-fg' : 'text-soft group-hover:text-fg')}>
            <SessionTitle task={task} />
          </span>
          {standalone && project && <span className="-ml-2 max-w-24 truncate text-[12px] text-faint">{project.name}</span>}
        </span>
        {badge && badge !== 'Shipped' ? <span className={TRAILING}>{badge}</span> : <RowTime task={task} now={now} active={active} />}
      </span>
    </RowShell>
  )
})

export const SidebarSessionRow = memo(function SidebarSessionRow({ pin, group, machineName, now, active, expanded, onToggle, onNavigate }: {
  pin: number
  group: SidebarTreeSession
  machineName: string
  now: number
  active: boolean
  expanded: boolean
  onToggle: (sessionId: string) => void
  onNavigate?: () => void
}): JSX.Element {
  const { session: task, project, status, totalChildren, runningChildren, attention } = group
  const asks = task.status !== 'running' && sessionAsksQuestion(task)
  const name = taskName(task)
  return (
    <RowShell
      task={task}
      noun="session"
      active={active}
      machineName={machineName}
      project={project}
      details={[`${totalChildren || 'No'} ${totalChildren === 1 ? 'task' : 'tasks'}${runningChildren ? `, ${runningChildren} running` : ''}`]}
      onNavigate={onNavigate}
      leading={totalChildren > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} tasks in ${name}`}
          title={expanded ? 'Collapse tasks' : 'Expand tasks'}
          data-fold
          className="absolute left-1 top-[3px] z-10 grid size-6 place-items-center rounded-ui-sm text-dim opacity-0 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent group-hover:opacity-100 [@media(hover:none)]:left-auto [@media(hover:none)]:right-8 [@media(hover:none)]:opacity-100"
          onClick={() => onToggle(task.id)}
        >
          <SidebarGlyph icon="expand" size={14} className={cn('transition-transform duration-200 motion-reduce:transition-none', expanded && 'rotate-90')} />
        </button>
      )}
    >
      <span className="flex h-[30px] w-full min-w-0 items-center gap-2">
        <StatusMarker status={status} label={`Session · ${TASK_STATUS[status].label}`}
          className={cn(totalChildren > 0 && '[@media(hover:hover)]:group-hover:opacity-0 group-has-[[data-fold]:focus-visible]:opacity-0')} />
        <span className={cn('fade-end min-w-0 flex-1 text-[13px] font-medium leading-5 text-fg', totalChildren > 0 && '[@media(hover:none)]:mr-6')}>
          <SessionTitle task={task} />
        </span>
        {pin > 0 && <span title={`Pinned session ${pin}`} className="shrink-0 text-[12px] tabular-nums text-faint">#{pin}</span>}
        {!expanded && attention.length > 0 ? (
          <span
            data-attention-badge
            title={attention.map((child) => `${taskName(child.task)}: ${TASK_STATUS[child.status].label}`).join('\n')}
            aria-label={`${attention.length} ${attention.length === 1 ? 'task needs' : 'tasks need'} you`}
            className={TRAILING}
          >
            <StatusGlyph glyph={TASK_STATUS[attention[0].status].glyph} size={13} className={TASK_STATUS[attention[0].status].text} />
            {attention.length}
          </span>
        ) : !expanded && runningChildren > 0 ? (
          <span aria-label={`${runningChildren} running`} title={`${runningChildren} running`} className={TRAILING}>
            <StatusGlyph glyph="running" size={13} className={TASK_STATUS.running.text} />
            {runningChildren}
          </span>
        ) : <RowTime task={task} now={now} active={active} />}
      </span>
      {asks && <span data-session-line className="-mt-1 truncate pb-1.5 pl-6 text-[12px] leading-4 text-dim">{task.lastMessage}</span>}
    </RowShell>
  )
})
