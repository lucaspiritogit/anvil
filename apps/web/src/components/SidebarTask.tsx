import type { JSX, MouseEvent, ReactNode } from 'react'
import { memo, useEffect, useState } from 'react'
import { SidebarGlyph } from './SidebarGlyph'
import { ProjectAvatar } from './ProjectAvatar'
import { SelectionDither } from './SessionArt'
import type { MachineTag } from '../hooks/use-machine-names'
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
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { openTaskContextMenu } from './TaskContextMenu'
import { StatusGlyph } from './StatusGlyph'
import { sessionRunState } from './session-runs'
import { describeModel } from '../model-options'
import { needsAttention, TASK_STATUS, type TaskStatusKind } from './task-status'
import { relativeAge, sidebarSessionStatus, taskRowMeta, type SidebarTreeSession, type SidebarTreeTask } from './sidebar-grouping'

const MARKER_TONE: Partial<Record<TaskStatusKind, string>> = { done: 'text-dim', idle: 'text-faint' }

function taskBadge(task: Task, shipping: boolean, snapshot?: TaskIssueSnapshot | null): string | undefined {
  if (shipping) return 'Shipping'
  if (task.deliveryStatus === 'merge_conflict') return 'Resolving conflicts'
  if (task.deliveryStatus === 'reviewable' && task.pullRequest) return 'Open PR'
  if (task.deliveryStatus === 'approved') return 'Shipped'
  if (taskIssuePresentation(task, snapshot)?.status === 'blocked') return 'Blocked'
  return undefined
}

const STATUS_TEXT: Partial<Record<TaskStatusKind, string>> = {
  running: 'Working', 'needs-input': 'Needs input', review: 'Review', failed: 'Failed'
}

function RowStatus({ status, label, text = STATUS_TEXT[status], unseen, foldable }: {
  status: TaskStatusKind
  label: string
  text?: string
  unseen: boolean
  foldable?: boolean
}): JSX.Element {
  return (
    <span className={cn('flex min-w-6 shrink-0 items-center justify-end gap-1.5 text-[12px] transition-opacity duration-100 [@media(hover:hover)]:group-hover:opacity-0 group-has-focus-visible:opacity-0',
      foldable ? '[@media(hover:none)]:mr-14' : '[@media(hover:none)]:mr-7', MARKER_TONE[status] ?? TASK_STATUS[status].text)}>
      {unseen && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />}
      <span role="img" aria-label={label} title={label} className="flex items-center gap-1">
        <StatusGlyph glyph={TASK_STATUS[status].glyph} size={13} />
        {text}
      </span>
    </span>
  )
}

function RowAvatar({ project }: { project?: Project }): JSX.Element {
  return (
    <span className="grid size-6 shrink-0 place-items-center text-dim">
      {project ? <ProjectAvatar project={project} size={24} /> : <Icon icon={FEATURE_ICON.project} size={16} aria-hidden="true" />}
    </span>
  )
}

function RowMachine({ machine }: { machine: MachineTag }): JSX.Element {
  return (
    <span data-row-machine title={`Runs on ${machine.label}${machine.offline ? ', which is offline' : ''}`}
      className={cn('ml-1 flex max-w-[128px] shrink-0 items-center gap-1', machine.offline && 'text-faint')}>
      <Icon icon={machine.local ? FEATURE_ICON.machine : 'server'} size={12} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate">{machine.label}</span>
      {machine.offline && <span className="shrink-0">offline</span>}
    </span>
  )
}

function RowMeta({ task, active, checkoutBranch, machine, now, children }: {
  task: Task
  active: boolean
  checkoutBranch?: string
  machine?: MachineTag
  now: number
  children?: ReactNode
}): JSX.Element {
  const local = task.checkoutMode === 'local' || !task.projectId
  const branch = !task.projectId ? 'No project' : local ? checkoutBranch || 'Current checkout' : task.branchName ?? 'Worktree'
  const wake = task.triage?.snoozedUntil
  return (
    <span className={cn('flex h-4 min-w-0 items-center gap-1 text-[12px] leading-4', active ? 'text-soft' : 'text-dim')}>
      {task.projectId && <Icon icon={local ? FEATURE_ICON.branch : FEATURE_ICON.worktree} size={12} aria-hidden="true" className="shrink-0" />}
      <span data-row-branch title={`${local ? 'Current checkout' : 'Worktree'}: ${branch}`} className="min-w-0 flex-1 truncate">{branch}</span>
      {machine && <RowMachine machine={machine} />}
      {children}
      {wake && wake > now
        ? <span title={`Snoozed until ${new Date(wake).toLocaleString()}`} className="ml-1 flex shrink-0 items-center gap-1">
          <SidebarGlyph icon="snoozed" size={12} />{new Date(wake).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </span>
        : <time dateTime={new Date(task.startedAt).toISOString()} title={`Created ${new Date(task.startedAt).toLocaleString()}`} className="ml-1 shrink-0 tabular-nums">
          {relativeAge(task.startedAt, now)}
        </time>}
    </span>
  )
}

function useUnseen(task: Task, active: boolean): boolean {
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  return isTaskFinishedUnseen(task, seenAt) && (!active || task.triage?.seenAt === 0)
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
      {active && <span data-motion-active aria-hidden="true" className="absolute inset-0 -z-10 overflow-hidden rounded-ui-sm bg-selected"><SelectionDither id={task.id} /></span>}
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
          'absolute right-1 top-[5px] grid size-6 place-items-center rounded-ui-sm text-dim transition-opacity duration-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent group-hover:opacity-100 group-has-focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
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

const CHILD_BADGE = 'ml-1 flex shrink-0 items-center gap-1 tabular-nums'

export const SidebarTaskRow = memo(function SidebarTaskRow({ item, machineName, machine, checkoutBranch, snapshot, now, active, standalone = false, onNavigate }: {
  item: SidebarTreeTask
  machineName: string
  machine?: MachineTag
  checkoutBranch?: string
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
  const unseen = useUnseen(task, active)
  return (
    <RowShell
      task={task}
      noun={task.kind === 'session' ? 'session' : 'task'}
      active={active}
      machineName={machineName}
      project={project}
      details={[...(badge ? [badge] : []), ...(meta ? [meta.label] : [])]}
      onNavigate={onNavigate}
      className={standalone ? undefined : 'pl-6'}
    >
      <span className="flex w-full min-w-0 items-center gap-2.5 py-[7px]">
        <RowAvatar project={project} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex h-5 min-w-0 items-center gap-1">
            <span className={cn('fade-end min-w-0 flex-1 text-[13px] leading-5', active || needsAttention(status) || status === 'running' ? 'text-fg' : 'text-soft group-hover:text-fg')}>
              <SessionTitle task={task} />
            </span>
            <RowStatus status={marker} text={badge} unseen={unseen}
              label={`${task.kind === 'session' ? 'Session' : standalone ? 'Standalone task' : 'Task'} · ${badge ?? TASK_STATUS[marker].label}`} />
          </span>
          <RowMeta task={task} active={active} checkoutBranch={checkoutBranch} machine={machine} now={now} />
        </span>
      </span>
    </RowShell>
  )
})

export const SidebarSessionRow = memo(function SidebarSessionRow({ pin, group, machineName, machine, checkoutBranch, now, active, expanded, onToggle, onNavigate }: {
  pin: number
  group: SidebarTreeSession
  machineName: string
  machine?: MachineTag
  checkoutBranch?: string
  now: number
  active: boolean
  expanded: boolean
  onToggle: (sessionId: string) => void
  onNavigate?: () => void
}): JSX.Element {
  const { session: task, project, status, totalChildren, runningChildren, waitingChildren, current } = group
  const attention = group.attention.filter((child) => child.status !== 'needs-input')
  const shown = sidebarSessionStatus(group)
  const [lead] = expanded ? [] : current
  const asks = task.status !== 'running' && sessionAsksQuestion(task)
  const name = taskName(task)
  const unseen = useUnseen(task, active)
  return (
    <RowShell
      task={task}
      noun="session"
      active={active}
      machineName={machineName}
      project={project}
      details={[`${totalChildren || 'No'} ${totalChildren === 1 ? 'task' : 'tasks'}${runningChildren ? `, ${runningChildren} running` : ''}${waitingChildren ? `, ${waitingChildren} waiting for you` : ''}`]}
      onNavigate={onNavigate}
      leading={totalChildren > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} tasks in ${name}`}
          title={expanded ? 'Collapse tasks' : 'Expand tasks'}
          data-fold
          className="absolute -left-2 top-[7px] z-10 flex h-9 w-4 items-center justify-end rounded-ui-sm text-dim hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent [@media(hover:none)]:left-auto [@media(hover:none)]:right-8 [@media(hover:none)]:top-[5px] [@media(hover:none)]:size-6 [@media(hover:none)]:justify-center"
          onClick={() => onToggle(task.id)}
        >
          <SidebarGlyph icon="expand" size={12} className={cn('transition-transform duration-200 motion-reduce:transition-none', expanded && 'rotate-90')} />
        </button>
      )}
    >
      <span className="flex w-full min-w-0 items-center gap-2.5 py-[7px]">
        <RowAvatar project={project} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex h-5 min-w-0 items-center gap-1">
            <span className="fade-end min-w-0 flex-1 text-[13px] font-medium leading-5 text-fg">
              <SessionTitle task={task} />
            </span>
            {pin > 0 && <span title={`Pinned session ${pin}`} className="shrink-0 text-[12px] tabular-nums text-dim">#{pin}</span>}
            <RowStatus status={shown.status} text={shown.text} label={`Session · ${shown.text ? `${shown.text}${waitingChildren ? ' for you' : ''}` : TASK_STATUS[status].label}`} unseen={unseen} foldable={totalChildren > 0} />
          </span>
          <RowMeta task={task} active={active} checkoutBranch={checkoutBranch} machine={machine} now={now}>
            {!expanded && attention.length > 0 ? (
              <span
                data-attention-badge
                title={attention.map((child) => `${taskName(child.task)}: ${TASK_STATUS[child.status].label}`).join('\n')}
                aria-label={`${attention.length} ${attention.length === 1 ? 'task needs' : 'tasks need'} you`}
                className={CHILD_BADGE}
              >
                <StatusGlyph glyph={TASK_STATUS[attention[0].status].glyph} size={12} className={TASK_STATUS[attention[0].status].text} />
                {attention.length}
              </span>
            ) : !expanded && runningChildren > 0 && shown.status !== 'running' && (
              <span aria-label={`${runningChildren} running`} title={`${runningChildren} running`} className={CHILD_BADGE}>
                <StatusGlyph glyph="running" size={12} className={TASK_STATUS.running.text} />
                {runningChildren}
              </span>
            )}
          </RowMeta>
        </span>
      </span>
      {lead && (
        <span data-current-task className="-mt-1 flex min-w-0 items-center gap-1.5 pb-2 pl-[34px] text-[12px] leading-4">
          <StatusGlyph glyph={TASK_STATUS[lead.status].glyph} size={12} className={cn('shrink-0', TASK_STATUS[lead.status].text)} />
          <span className="min-w-0 truncate text-soft">{taskName(lead.task)}</span>
          <span className={cn('shrink-0', TASK_STATUS[lead.status].text)}>{sessionRunState(lead.task).label}</span>
          {current.length > 1 && <span className="ml-auto shrink-0 tabular-nums text-dim">+{current.length - 1}</span>}
        </span>
      )}
      {asks && <span data-session-line className="-mt-1 truncate pb-2 pl-[34px] text-[12px] leading-4 text-dim">{task.lastMessage}</span>}
    </RowShell>
  )
})
