import type { JSX, ReactNode } from 'react'
import { useState } from 'react'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import type { Task } from '@anvil/protocol/types'
import { isTaskSettled } from '@anvil/protocol/task-settlement'
import { FEATURE_ICON } from '../feature-icons'
import { Icon, type IconName } from '../icons'
import { useStore, type TaskMenuItem, type TaskPanel } from '../state/store'
import { useToasts } from '../state/toasts'
import { cn, toolbar } from '../ui'
import { taskName } from '../task-name'
import { AnimatedNumber } from './AnimatedNumber'
import { BranchDialog } from './ConversationBranch'
import { MemoryDialog } from './SessionMemory'
import { SessionTitle } from './SessionTitle'
import { StatusGlyph } from './StatusGlyph'
import { openTaskContextMenu } from './TaskContextMenu'
import { currentSessionRuns, isRunningRun, isWaitingRun } from './session-runs'
import { sidebarSessionStatus } from './sidebar-grouping'
import { TASK_STATUS, taskStatusKind } from './task-status'
import { taskBreadcrumb } from './task-header'
import { planProgressLabel, type PlanProgress } from './task-details'

const headerIcon = cn(toolbar.icon, 'size-7 rounded-ui-md! aria-expanded:bg-hover aria-expanded:text-fg aria-pressed:bg-hover aria-pressed:text-fg')

function Breadcrumb({ task, projectName, workspaceName }: { task: Task; projectName: string; workspaceName: string }): JSX.Element {
  const tasks = useStore((state) => state.tasks)
  const openTask = useStore((state) => state.openTask)
  const { project, tail } = taskBreadcrumb(task, tasks, projectName)
  const slash = <span aria-hidden="true" className="shrink-0 text-faint">/</span>
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 max-w-[45%] shrink-[3] items-center gap-2 text-dim @max-[820px]:hidden">
      <span className="min-w-0 truncate" title={`${workspaceName} / ${project}`}>{project}</span>
      {slash}
      {tail.kind === 'session' && <>
        <button type="button" className="min-w-0 truncate rounded-ui-xs hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
          title={`Open session: ${tail.title}`} onClick={() => void openTask(tail.id)}>{tail.title}</button>
        {slash}
      </>}
    </nav>
  )
}

function TaskStatus({ task, status }: { task: Task; status?: ReactNode }): JSX.Element {
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const session = isSessionTask(task)
  const waitingChildren = useStore((state) => session ? currentSessionRuns(task.id, state.tasks).filter(isWaitingRun).length : 0)
  const runningChildren = useStore((state) => session ? currentSessionRuns(task.id, state.tasks).filter(isRunningRun).length : 0)
  const { status: kind, text } = sidebarSessionStatus({ status: taskStatusKind(task, seenAt), waitingChildren, runningChildren })
  const style = TASK_STATUS[kind]
  return (
    <span aria-label="Task status" title={text ?? style.label} className="flex min-w-4 shrink-[2] items-center gap-1.5 text-[12.5px] whitespace-nowrap text-dim">
      {kind === 'running'
        ? <StatusGlyph glyph="running" size={13} className={style.text} />
        : <span aria-hidden="true" className={cn('mx-0.5 size-[7px] shrink-0 rounded-full', style.bg)} />}
      <span className="min-w-0 truncate @max-[620px]:sr-only">{status ?? text ?? style.label}</span>
    </span>
  )
}

export interface TaskTab {
  panel: TaskPanel
  attention?: number
  loading?: boolean
}

const TAB: Record<TaskPanel, { label: string; icon: IconName }> = {
  output: { label: 'Output', icon: 'messages-square' },
  changes: { label: 'Changes', icon: 'file-diff' },
  issues: { label: 'Issues', icon: 'square-kanban' },
  crew: { label: 'Crew', icon: 'users' }
}

export function TaskTabs({ task, tabs, selected, onSelect }: { task: Task; tabs: readonly TaskTab[]; selected: TaskPanel; onSelect: (panel: TaskPanel) => void }): JSX.Element {
  return (
    <div role="tablist" aria-label="Task panels" className="flex shrink-0 items-center gap-0.5">
      {tabs.map(({ panel, attention, loading }) => {
        const active = panel === selected
        const { label, icon } = TAB[panel]
        return (
          <button key={panel} type="button" role="tab" id={`task-tab-${panel}`} aria-controls={`task-panel-${panel}`} aria-selected={active} title={label}
            className={cn('flex h-7 items-center gap-1.5 rounded-ui-md px-2.5 text-[13px] focus-visible:outline-2 focus-visible:outline-accent @max-[760px]:px-2',
              active ? 'bg-hover text-fg' : 'text-dim hover:text-fg')}
            onClick={() => onSelect(panel)}>
            {!active && <Icon icon={icon} size={15} aria-hidden="true" className="hidden @max-[760px]:block" />}
            <span className={active ? undefined : '@max-[760px]:sr-only'}>{label}</span>
            {panel === 'crew' && Boolean(attention) && <>{' '}<span className="text-[12px] tabular-nums text-warn-text">{attention}</span></>}
            {panel === 'changes' && <>
              {' '}<span className={cn('text-[12px] tabular-nums text-dim', !loading && !task.filesChanged && 'sr-only')}>{loading ? 'Loading…' : task.filesChanged}</span>
              {!loading && task.filesChanged > 0 && <>{' '}<span className="flex gap-1 text-[12px] @max-[620px]:hidden">
                <AnimatedNumber value={`+${task.additions}`} className="text-ok-text" /> <AnimatedNumber value={`−${task.deletions}`} className="text-danger-text" />
              </span></>}
            </>}
          </button>
        )
      })}
    </div>
  )
}

export function HeaderToggle({ icon, label, pressed, badge, onClick }: { icon: IconName; label: string; pressed: boolean; badge?: boolean; onClick: () => void }): JSX.Element {
  return (
    <button type="button" className={cn(headerIcon, 'relative')} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
      <Icon icon={icon} size={16} aria-hidden="true" />
      {badge && <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-run ring-2 ring-canvas" />}
    </button>
  )
}

export interface TaskDetailsToggle {
  open: boolean
  plan: PlanProgress | null
  onToggle: () => void
}

function DetailsButton({ details: { open, plan, onToggle }, task }: { details: TaskDetailsToggle; task: Task }): JSX.Element {
  const factory = task.factoryRun
  const name = factory ? [factory.name, factory.stage !== 'end' && factory.stage].filter(Boolean).join(' · ') : task.parentTaskId ? 'Task input' : null
  const label = name ? `Run details · ${name}` : planProgressLabel(plan)
  const text = name ?? (plan && `${plan.done}/${plan.total}`)
  return (
    <button type="button" className={cn(headerIcon, text && 'w-auto! gap-1.5 px-2 text-[12.5px] tabular-nums')}
      aria-expanded={open} aria-controls={open ? 'task-details' : undefined} aria-label={label} title={name ? `${name} · Show task input and run details` : open ? 'Hide details' : 'Show details'} onClick={onToggle}>
      <Icon icon="table-of-contents" size={16} aria-hidden="true" className="shrink-0" />
      {text && <span className="max-w-[18cqw] truncate @max-[620px]:hidden">{text}</span>}
    </button>
  )
}

function HeaderMenu({ task, browser }: { task: Task; browser?: { shown: boolean; onToggle: () => void } }): JSX.Element {
  const parent = useStore((state) => state.tasks.find((item) => item.id === task.parentTaskId))
  const openTask = useStore((state) => state.openTask)
  const [dialog, setDialog] = useState<'fork' | 'memory' | null>(null)
  const pullRequest = task.pullRequest
  const report = (title: string) => (cause: unknown): void => {
    useToasts.getState().show({ id: `header-${task.id}`, title, body: cause instanceof Error ? cause.message : String(cause) })
  }
  const items: TaskMenuItem[] = [
    { icon: 'git-branch', label: 'Fork…', onSelect: () => setDialog('fork') },
    ...(task.kind === 'session' ? [{ icon: FEATURE_ICON.sessionMemory, label: 'Session memory', onSelect: () => setDialog('memory') }] : []),
    ...(parent && !isTaskSettled(parent) ? [{ icon: FEATURE_ICON.sessionOverview, label: 'Open session', onSelect: () => void openTask(parent.id) }] : []),
    ...(pullRequest ? [{ icon: 'git-pull-request' as const, label: 'Open pull request', onSelect: () => void window.anvil.github.openUrl(pullRequest.url).catch(report('Could not open the pull request')) }] : []),
    ...(browser ? [{ icon: FEATURE_ICON.browser, label: browser.shown ? 'Hide browser' : 'Show browser', onSelect: browser.onToggle }] : []),
    { icon: 'copy', label: 'Copy task ID', onSelect: () => void navigator.clipboard.writeText(task.id).catch(report('Could not copy the task ID')) }
  ]
  return <>
    <button type="button" className={headerIcon} aria-label="More actions" title="More actions" aria-haspopup="menu" onClick={(event) => openTaskContextMenu(event, task.id, undefined, items)}>
      <Icon icon="ellipsis" size={16} aria-hidden="true" />
    </button>
    {dialog === 'fork' && <BranchDialog task={task} close={() => setDialog(null)} />}
    {dialog === 'memory' && <MemoryDialog task={task} close={() => setDialog(null)} />}
  </>
}

export function TaskHeader({ task, projectName, workspaceName, status, actions, tabs, tools, context, details, browser }: {
  task: Task
  projectName: string
  workspaceName: string
  status?: ReactNode
  actions?: ReactNode
  tabs: ReactNode
  tools?: ReactNode
  context: ReactNode
  details: TaskDetailsToggle
  browser?: { shown: boolean; onToggle: () => void }
}): JSX.Element {
  return (
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-line pr-2.5 pl-5 text-[13.5px] @max-[760px]:gap-2 @max-[760px]:pl-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Breadcrumb task={task} projectName={projectName} workspaceName={workspaceName} />
        <h1 className="min-w-[min(7ch,50%)] truncate font-medium" title={`${projectName} / ${taskName(task)}`}>
          <SessionTitle key={task.id} task={task} />
        </h1>
        <TaskStatus task={task} status={status} />
      </div>
      {actions && <span className="flex shrink-0 items-center gap-1.5 text-xs @max-[620px]:[&_[data-ship-label]]:sr-only">{actions}</span>}
      {tabs}
      <div className="flex shrink-0 items-center gap-0.5">
        {tools}
        <DetailsButton details={details} task={task} />
        {context}
        <HeaderMenu key={task.id} task={task} browser={browser} />
      </div>
    </header>
  )
}
