import type { JSX } from 'react'
import { useEffect, useMemo, useState } from 'react'
import type { Issue, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { CopyableText } from './CopyableText'
import { CheckpointHistory } from './CheckpointHistory'
import { FactoryTimeline } from './FactoryTimeline'
import { RunSummary } from './RunSummary'
import { TaskDependencies } from './TaskDependencies'
import { formatCost, formatDuration, formatTokensCompact, tokenBreakdown } from '../format'
import { useStore } from '../state/store'
import { useModelLabel } from '../state/agent-models'
import { useMachineNames } from '../hooks/use-machine-names'
import { taskName } from '../task-name'
import { cn, ISSUE_STATUS } from '../ui'
import { AgentIcon } from './AgentIcon'
import { AnimatedNumber } from './AnimatedNumber'
import { PanelRow, PanelRows, PanelSection, SidePanel } from './SidePanel'
import { StatusGlyph } from './StatusGlyph'
import { TASK_STATUS, taskStatusKind } from './task-status'
import { checkoutLabel, patchFileStats, planProgress, type PatchFileStat } from './task-details'

const FILE_TONE: Record<PatchFileStat['status'], string> = { A: 'text-ok', M: 'text-warn', D: 'text-danger', R: 'text-run' }
const MAX_FILES = 40

function PlanItem({ issue, current }: { issue: Issue; current: boolean }): JSX.Element {
  const glyph = issue.status === 'complete' ? 'done' : issue.status === 'blocked' ? 'failed' : issue.status === 'working' ? 'running' : 'queued'
  return (
    <li className={cn('flex items-start gap-2 py-1 text-[13px] leading-snug', issue.status === 'complete' ? 'text-dim' : current ? 'text-fg' : 'text-soft')}>
      <span className={cn('mt-px w-4 shrink-0', ISSUE_STATUS[issue.status].tone)} title={ISSUE_STATUS[issue.status].label}>
        <StatusGlyph glyph={glyph} size={15} />
      </span>
      <span className="min-w-0 break-words">{issue.title}</span>
    </li>
  )
}

function ChildTask({ task }: { task: Task }): JSX.Element {
  const openTask = useStore((state) => state.openTask)
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  const style = TASK_STATUS[taskStatusKind(task, seenAt)]
  return (
    <li>
      <button type="button" className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-ui-md px-2 py-1 text-left text-[13px] text-soft hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent"
        title={`${taskName(task)} · ${style.label}`} onClick={() => void openTask(task.id)}>
        <span aria-hidden="true" className={cn('mx-1 size-[7px] shrink-0 rounded-full', style.bg)} />
        <span className="min-w-0 flex-1 truncate">{taskName(task)}</span>
        <span className="sr-only">{style.label}</span>
      </button>
    </li>
  )
}

function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  return now
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function TaskDetails({ task, projectName, snapshot, docked, onClose, onOpenChanges }: {
  task: Task
  projectName: string
  snapshot: TaskIssueSnapshot | null | undefined
  docked: boolean
  onClose: () => void
  onOpenChanges?: () => void
}): JSX.Element {
  const tasks = useStore((state) => state.tasks)
  const events = useStore(state => state.eventsByTask[task.id])
  const following = useStore(state => state.taskEventHistory?.followingLatest)
  const diff = useStore((state) => state.diffsByTask[task.id])
  const modelLabel = useModelLabel(task.agentId, task.model)
  const { machineName } = useMachineNames()
  const now = useNow(task.workingStartedAt !== undefined)
  const children = useMemo(() => tasks.filter((item) => item.parentTaskId === task.id), [tasks, task.id])
  const files = useMemo(() => diff ? patchFileStats(diff.patch) : [], [diff])
  const issues = snapshot?.children ?? []
  const plan = planProgress(issues)

  return (
    <SidePanel id="task-details" label="Task details" title="Details" docked={docked} closeLabel="Close details" onClose={onClose}>
        {(task.factoryRun || task.parentTaskId) && <RunSummary task={task} event={following ? events?.at(-1) : undefined} />}
        {task.factoryRun && <FactoryTimeline task={task} events={events} />}
        {task.factoryRun && <TaskDependencies task={task} />}
        {plan && (
          <PanelSection title="Plan" aside={`${plan.done}/${plan.total}`}>
            <ul>{issues.map((issue) => <PlanItem key={issue.id} issue={issue} current={snapshot?.execution?.currentIssueId === issue.id} />)}</ul>
          </PanelSection>
        )}
        {children.length > 0 && (
          <PanelSection title={task.kind === 'session' ? 'Tasks in this session' : 'Child tasks'} aside={children.length}>
            <ul>{children.map((child) => <ChildTask key={child.id} task={child} />)}</ul>
          </PanelSection>
        )}
        {(files.length > 0 || task.filesChanged > 0) && (
          <PanelSection title="Files touched" aside={files.length || task.filesChanged}>
            {files.length > 0 ? (
              <ul>
                {files.slice(0, MAX_FILES).map((file) => (
                  <li key={file.path}>
                    <button type="button" disabled={!onOpenChanges} title={file.path} onClick={onOpenChanges}
                      className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-ui-md px-2 py-1 text-left enabled:hover:bg-hover focus-visible:outline focus-visible:outline-accent">
                      <span className={cn('w-3 shrink-0 text-center font-mono text-[11px] font-semibold', FILE_TONE[file.status])}>{file.status}</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-soft [direction:rtl] text-left">{file.path}</span>
                      <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
                        <span className="text-ok">+{file.additions}</span>{file.deletions > 0 && <> <span className="text-danger">−{file.deletions}</span></>}
                      </span>
                    </button>
                  </li>
                ))}
                {files.length > MAX_FILES && <li className="py-1 text-[12px] text-dim">+{files.length - MAX_FILES} more</li>}
              </ul>
            ) : (
              <p className="font-mono text-[12px] tabular-nums text-soft">
                {task.filesChanged} file{task.filesChanged === 1 ? '' : 's'} · <span className="text-ok">+{task.additions}</span> <span className="text-danger">−{task.deletions}</span>
              </p>
            )}
          </PanelSection>
        )}
        <PanelSection title={task.kind === 'session' ? 'Lead usage' : 'Usage'}>
          <div role="group" aria-label="Task statistics">
            <PanelRows>
              <PanelRow label="Model" title={task.model ? `${task.agentLabel} · ${task.model}` : task.agentLabel}>
                <span className="inline-flex max-w-full items-center gap-1.5 align-bottom"><AgentIcon agentId={task.agentId} label={task.agentLabel} size={13} /><span className="truncate">{modelLabel || task.agentLabel}</span></span>
              </PanelRow>
              <PanelRow label="Working time">{formatDuration(task, now)}</PanelRow>
              {task.sessionTurns !== undefined && <PanelRow label="Turns">{task.sessionTurns}</PanelRow>}
              <PanelRow label="Tokens" title={`${task.totalTokens.toLocaleString('en')} tokens. ${tokenBreakdown(task)}`}><AnimatedNumber value={formatTokensCompact(task.totalTokens)} /></PanelRow>
              <PanelRow label="Cost">{task.costUsd === null ? 'Not reported' : <AnimatedNumber value={formatCost(task.costUsd)} />}</PanelRow>
            </PanelRows>
          </div>
        </PanelSection>
        <PanelSection title="Run">
          <PanelRows>
            <PanelRow label="Project" title={projectName}>{projectName}</PanelRow>
            <PanelRow label="Checkout" title={checkoutLabel(task)}>{checkoutLabel(task)}</PanelRow>
            {task.branchName && <PanelRow label="Branch" mono><CopyableText label="branch name" value={task.branchName} /></PanelRow>}
            <PanelRow label="Machine">{machineName(task.machineId)}</PanelRow>
            <PanelRow label="Started" title={new Date(task.startedAt).toLocaleString()}>{formatClock(task.startedAt)}</PanelRow>
            {task.endedAt !== undefined && task.workingStartedAt === undefined && <PanelRow label="Ended" title={new Date(task.endedAt).toLocaleString()}>{formatClock(task.endedAt)}</PanelRow>}
            <PanelRow label="ID" mono><CopyableText label="task ID" value={task.id} /></PanelRow>
          </PanelRows>
        </PanelSection>
        <PanelSection title="Checkpoints">
          <CheckpointHistory key={task.id} task={task} />
        </PanelSection>
    </SidePanel>
  )
}
