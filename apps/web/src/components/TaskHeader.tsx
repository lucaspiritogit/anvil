import type { JSX, MouseEvent, ReactNode } from 'react'
import { useEffect, useState } from 'react'
import type { Task } from '@anvil/protocol/types'
import { canSettleTask } from '@anvil/protocol/task-settlement'
import { Icon, type IconName } from '../icons'
import { formatCost, formatDuration, formatTokensCompact, taskTokenTotal, tokenBreakdown } from '../format'
import { useStore } from '../state/store'
import { useModelLabel } from '../state/agent-models'
import { cn, toolbar } from '../ui'
import { taskName } from '../task-name'
import { AgentIcon } from './AgentIcon'
import { CopyableText } from './CopyableText'
import { SessionUsage } from './RunBudget'
import { SessionMemory } from './SessionMemory'
import { SessionCover, SessionSwatch } from './SessionArt'
import { SessionTitle } from './SessionTitle'
import { StatusGlyph } from './StatusGlyph'
import { openTaskContextMenu } from './TaskContextMenu'
import { TASK_STATUS, taskStatusKind } from './task-status'
import { taskBreadcrumb } from './task-header'
import { planProgressLabel, type PlanProgress } from './task-details'

function useTaskClock(task: Task): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (task.workingStartedAt === undefined) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [task.id, task.workingStartedAt])
  return now
}

function Breadcrumb({ task, projectName, workspaceName }: { task: Task; projectName: string; workspaceName: string }): JSX.Element {
  const tasks = useStore((state) => state.tasks)
  const openTask = useStore((state) => state.openTask)
  const crumb = taskBreadcrumb(task, tasks, projectName)
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-dim">
      <span className="min-w-0 truncate" title={`${workspaceName} / ${crumb.project}`}>{crumb.project}</span>
      {crumb.tail.kind !== 'none' && <Icon icon="p-chev" size={14} aria-hidden="true" className="shrink-0 text-faint" />}
      {crumb.tail.kind === 'session' && (
        <button
          type="button"
          className="min-w-0 truncate hover:text-fg focus-visible:outline focus-visible:outline-accent"
          title={`Open session: ${crumb.tail.title}`}
          onClick={() => crumb.tail.kind === 'session' && void openTask(crumb.tail.id)}
        >
          {crumb.tail.title}
        </button>
      )}
      {crumb.tail.kind === 'standalone' && <span className="shrink-0">Standalone task</span>}
    </nav>
  )
}

export function TaskStatusPill({ task }: { task: Task }): JSX.Element {
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const kind = taskStatusKind(task, seenAt)
  const style = TASK_STATUS[kind]
  return (
    <span title={style.label} className={cn('inline-flex h-[22px] min-w-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium', style.tint, style.text)}>
      {kind === 'running'
        ? <StatusGlyph glyph="running" className="shrink-0 text-[12px]" />
        : <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', style.bg)} />}
      <span className="min-w-0 truncate">{style.label}</span>
    </span>
  )
}

function MetaItem({ icon, label, title, children }: { icon?: IconName; label?: string; title?: string; children: ReactNode }): JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap" title={title}>
      {icon && <Icon icon={icon} size={14} aria-hidden="true" className="shrink-0 text-faint" />}
      {label && <span className="text-dim">{label}</span>}
      <span className="min-w-0 truncate tabular-nums text-fg">{children}</span>
    </span>
  )
}

function TaskMeta({ task }: { task: Task }): JSX.Element {
  const modelLabel = useModelLabel(task.agentId, task.model)
  const now = useTaskClock(task)
  const total = taskTokenTotal(task)
  return (
    <div aria-label="Task statistics" role="group" className="flex min-w-0 items-center gap-x-5 overflow-x-auto whitespace-nowrap pr-6 text-[12.5px] [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] [scrollbar-width:none] @max-[560px]:gap-x-4 [&::-webkit-scrollbar]:hidden">
      <span className="flex min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap" title={task.model ? `${task.agentLabel} · ${task.model}` : task.agentLabel}>
        <AgentIcon agentId={task.agentId} label={task.agentLabel} size={13} />
        <span className="min-w-0 truncate text-fg">{modelLabel || task.agentLabel}</span>
      </span>
      <MetaItem icon="p-clock" title="Working time">{formatDuration(task, now)}</MetaItem>
      <MetaItem label="Tokens" title={`${total.toLocaleString('en')} tokens. ${tokenBreakdown(task)}`}>{formatTokensCompact(total)}</MetaItem>
      <MetaItem label="Cost">{formatCost(task.costUsd)}</MetaItem>
      {task.branchName && (
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-dim">
          <Icon icon="p-branch" size={14} aria-hidden="true" className="shrink-0 text-faint" />
          {task.baseBranch && <span className="shrink-0 @max-[560px]:hidden" title={task.baseBranch}>{task.baseBranch} ←</span>}
          <CopyableText label="branch name" value={task.branchName} />
        </span>
      )}
      <span className="flex shrink-0 items-center gap-1.5 font-mono text-dim @max-[640px]:hidden">
        <span className="shrink-0">ID</span>
        <CopyableText label="task ID" value={task.id} />
      </span>
    </div>
  )
}

function HeaderIconButton({ icon, label, disabled, onClick }: { icon: IconName; label: string; disabled?: boolean; onClick: (event: MouseEvent<HTMLButtonElement>) => void }): JSX.Element {
  return (
    <button type="button" className={cn(toolbar.icon, 'size-7 rounded-ui-md!')} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon icon={icon} size={15} aria-hidden="true" />
    </button>
  )
}

function HeaderActions({ task }: { task: Task }): JSX.Element {
  const settleTask = useStore((state) => state.settleTask)
  const [archiving, setArchiving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pullRequest = task.pullRequest
  const archive = async (): Promise<void> => {
    setArchiving(true)
    setError(null)
    try { await settleTask(task.id) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setArchiving(false) }
  }
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      {pullRequest && <HeaderIconButton icon="p-pr" label="Open pull request" onClick={() => {
        void window.anvil.github.openUrl(pullRequest.url).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      }} />}
      {canSettleTask(task) && <HeaderIconButton icon="archive" label={`Archive ${taskName(task)}`} disabled={archiving} onClick={() => void archive()} />}
      <HeaderIconButton icon="ellipsis" label="More actions" onClick={(event) => openTaskContextMenu(event, task.id)} />
      {error && <span role="alert" className="sr-only">{error}</span>}
    </span>
  )
}

export interface TaskDetailsToggle {
  open: boolean
  plan: PlanProgress | null
  onToggle: () => void
}

function DetailsButton({ details, task }: { details: TaskDetailsToggle; task: Task }): JSX.Element {
  const factory = task.factoryRun
  if (factory || task.parentTaskId) {
    const name = factory ? [factory.name, factory.stage !== 'end' && factory.stage].filter(Boolean).join(' · ') : 'Task input'
    return <button type="button" className={cn(toolbar.action, 'h-7 max-w-[28cqw] rounded-ui-md! border border-line px-2 text-xs')}
      aria-expanded={details.open} aria-controls={details.open ? 'task-details' : undefined}
      aria-label={'Run details · ' + name} title={name + ' · Show task input and run details'} onClick={details.onToggle}>
      <span className="truncate">{name}</span>
      <Icon icon="chevron-right" size={13} className={cn('shrink-0', details.open && 'rotate-90')} />
    </button>
  }
  const label = planProgressLabel(details.plan)
  return (
    <button type="button" className={cn(toolbar.action, 'h-7 rounded-ui-md! border border-line text-[12.5px]', details.plan ? 'px-2.5 @max-[640px]:px-2 @max-[480px]:w-7 @max-[480px]:px-0' : 'w-7 px-0')} aria-expanded={details.open}
      aria-controls={details.open ? 'task-details' : undefined} aria-label={label} title={details.open ? 'Hide details' : 'Show details'} onClick={details.onToggle}>
      {details.plan
        ? <><Icon icon="p-todo" size={14} aria-hidden="true" /><span className="@max-[640px]:hidden">Plan</span><span className="font-mono tabular-nums text-fg @max-[480px]:hidden">{details.plan.done}/{details.plan.total}</span></>
        : <Icon icon="p-todo" size={15} aria-hidden="true" />}
    </button>
  )
}

export function TaskHeader({ task, projectName, workspaceName, status, actions, details }: {
  task: Task
  projectName: string
  workspaceName: string
  status?: ReactNode
  actions?: ReactNode
  details?: TaskDetailsToggle
}): JSX.Element {
  return (
    <header className="shrink-0">
      {task.kind === 'session' && <SessionCover id={task.id} className="h-16 [@media(max-height:760px)]:hidden" />}
      <div className="px-5 pt-3 pb-2.5 @max-[760px]:px-4 @max-[760px]:pt-2">
      <Breadcrumb task={task} projectName={projectName} workspaceName={workspaceName} />
      <div className="mt-1 flex min-w-0 items-center gap-3 @max-[480px]:gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-3 @max-[480px]:gap-2">
          {task.kind === 'session' && <SessionSwatch id={task.id} size={24} className="@max-[480px]:hidden" />}
          <h1 className="min-w-[min(11ch,40%)] shrink truncate text-[17px] font-semibold leading-snug tracking-[-0.01em]" title={taskName(task)}>
            <SessionTitle key={task.id} task={task} />
          </h1>
          <span aria-label="Task status" className="flex min-w-[34px] flex-[1_1_auto] items-center gap-2 whitespace-nowrap text-[12.5px]">
            <TaskStatusPill task={task} />
            {status && <span className="flex min-w-0 flex-1 items-center overflow-hidden whitespace-nowrap [contain:inline-size] [&>*]:min-w-0 [&>*]:truncate @max-[480px]:hidden">{status}</span>}
          </span>
        </div>
        <span className="flex shrink-0 items-center gap-2 text-xs @max-[480px]:gap-1.5 @max-[480px]:[&_[data-ship-label]]:hidden">
          {actions}
          {task.kind === 'session' && <SessionUsage task={task} />}
          {task.kind === 'session' && <SessionMemory key={task.id} task={task} />}
          {details && <DetailsButton details={details} task={task} />}
          <HeaderActions task={task} />
        </span>
      </div>
      {task.kind !== 'session' && !task.factoryRun && !task.parentTaskId && <div className="mt-2">
        <TaskMeta task={task} />
      </div>}
      </div>
    </header>
  )
}
