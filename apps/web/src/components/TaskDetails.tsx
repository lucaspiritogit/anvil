import type { JSX, ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import type { Issue, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { CopyableText } from './CopyableText'
import { CheckpointHistory } from './CheckpointHistory'
import { FactoryTimeline } from './FactoryTimeline'
import { RunSummary } from './RunSummary'
import { TaskDependencies } from './TaskDependencies'
import { Icon } from '../icons'
import { formatCost, formatDuration, formatTokensCompact } from '../format'
import { useStore } from '../state/store'
import { useModelLabel } from '../state/agent-models'
import { useMachineNames } from '../hooks/use-machine-names'
import { taskName } from '../task-name'
import { cn, ISSUE_STATUS, toolbar } from '../ui'
import { StatusGlyph } from './StatusGlyph'
import { TASK_STATUS, taskStatusKind } from './task-status'
import { checkoutLabel, inputMix, patchFileStats, planProgress, tokenShares, usageByStage, type PatchFileStat } from './task-details'

function TurnBreakdown({ task }: { task: Task }): JSX.Element | null {
  const [rows, setRows] = useState<ReturnType<typeof usageByStage>>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!task.totalTokens) return
    let live = true
    const timer = window.setTimeout(() => {
      void window.anvil.tasks.usageTurns(task.id).then((turns) => {
        if (live) {
          setRows(usageByStage(turns))
          setFailed(false)
        }
      }).catch(() => { if (live) setFailed(true) })
    }, 250)
    return () => { live = false; window.clearTimeout(timer) }
  }, [task.id, task.totalTokens])
  if (failed) return <p className="mt-2 text-xs text-dim">Turn usage unavailable.</p>
  if (!rows.length) return null
  const turns = rows.reduce((sum, row) => sum + row.turns, 0)
  return <details className="mt-3 border-t border-line pt-2 text-xs text-soft">
    <summary className="cursor-pointer">{turns} recorded {turns === 1 ? 'turn' : 'turns'} · Usage by stage</summary>
    {rows.map(row => <div key={row.name} className="mt-2 flex gap-2 tabular-nums">
      <span className="min-w-0 flex-1 truncate" title={row.name}>{row.name}</span>
      <span>{formatTokensCompact(row.total)} tokens</span>
      {row.cost !== null && <span>{formatCost(row.cost)}</span>}
    </div>)}
    <p className="mt-2 text-dim">Only recorded turns and reported costs are included.</p>
  </details>
}

const SHARE_COLOR: Record<string, string> = { input: 'bg-run', output: 'bg-accent', cached: 'bg-line-strong' }
const FILE_TONE: Record<PatchFileStat['status'], string> = { A: 'text-ok', M: 'text-warn', D: 'text-danger', R: 'text-run' }
const MAX_FILES = 40

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section aria-label={title} className="border-b border-line px-4 py-3.5 last:border-b-0">
      <h3 className="mb-2 flex items-center text-[11.5px] font-semibold uppercase tracking-[0.06em] text-dim">
        {title}
        {aside !== undefined && <span className="ml-auto font-mono text-[12px] font-normal normal-case tracking-normal tabular-nums text-dim">{aside}</span>}
      </h3>
      {children}
    </section>
  )
}

function PlanItem({ issue, current }: { issue: Issue; current: boolean }): JSX.Element {
  const glyph = issue.status === 'complete' ? 'done' : issue.status === 'blocked' ? 'failed' : issue.status === 'working' ? 'running' : 'queued'
  return (
    <li className={cn('flex items-start gap-2 py-1 text-[13px] leading-snug', issue.status === 'complete' ? 'text-dim' : current ? 'text-fg' : 'text-soft')}>
      <span className={cn('mt-px w-3.5 shrink-0 text-center', ISSUE_STATUS[issue.status].tone)} title={ISSUE_STATUS[issue.status].label}>
        <StatusGlyph glyph={glyph} className="text-[12px]" />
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
        <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-[3px]', style.bg)} />
        <span className="min-w-0 flex-1 truncate">{taskName(task)}</span>
        <span className="sr-only">{style.label}</span>
      </button>
    </li>
  )
}

function Row({ label, children, title }: { label: string; children: ReactNode; title?: string }): JSX.Element {
  return (
    <>
      <dt className="text-dim">{label}</dt>
      <dd className="min-w-0 truncate text-right font-mono text-[12px] text-soft" title={title}>{children}</dd>
    </>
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

export function TaskDetails({ task, snapshot, docked, onClose, onOpenChanges }: {
  task: Task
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
  const shares = tokenShares(task)
  const { cacheShare } = inputMix(task.inputTokens, task.cachedTokens, task.outputTokens, task.totalTokens)
  const shareTotal = shares.reduce((sum, share) => sum + share.tokens, 0)

  return (
    <aside id="task-details" aria-label="Task details"
      className={cn('flex min-h-0 w-[320px] shrink-0 flex-col border-l border-line bg-canvas',
        docked ? 'relative' : 'absolute inset-y-0 right-0 z-30 overflow-hidden rounded-l-ui-lg w-[min(340px,88%)] shadow-[-18px_0_40px_rgba(0,0,0,0.35)] motion-safe:animate-slide-in-right')}>
      <div className="flex h-11 shrink-0 items-center border-b border-line pl-4 pr-2">
        <h2 className="text-[13.5px] font-semibold">Details</h2>
        <button type="button" className={cn(toolbar.icon, 'ml-auto size-7 rounded-ui-md!')} aria-label="Close details" title="Close details (Esc)" onClick={onClose}>
          <Icon icon="p-x" size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {(task.factoryRun || task.parentTaskId) && <RunSummary task={task} event={following ? events?.at(-1) : undefined} />}
        {task.factoryRun && <FactoryTimeline task={task} events={events} />}
        {task.factoryRun && <TaskDependencies task={task} />}
        {plan && (
          <Section title="Plan" aside={`${plan.done}/${plan.total}`}>
            <ul>{issues.map((issue) => <PlanItem key={issue.id} issue={issue} current={snapshot?.execution?.currentIssueId === issue.id} />)}</ul>
          </Section>
        )}
        {children.length > 0 && (
          <Section title={task.kind === 'session' ? 'Tasks in this session' : 'Child tasks'} aside={children.length}>
            <ul>{children.map((child) => <ChildTask key={child.id} task={child} />)}</ul>
          </Section>
        )}
        {(files.length > 0 || task.filesChanged > 0) && (
          <Section title="Files touched" aside={files.length || task.filesChanged}>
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
          </Section>
        )}
        <Section title={task.kind === 'session' ? 'Lead usage' : 'Usage'} aside={task.costUsd === null ? undefined : formatCost(task.costUsd)}>
          <p className="text-xs tabular-nums text-soft">{task.totalTokens.toLocaleString()} tokens</p>
          {shareTotal > 0 && (
            <div aria-hidden="true" className="mb-2.5 mt-1 flex h-1.5 overflow-hidden rounded-ui-xs bg-raised">
              {shares.map((share) => share.tokens > 0 && <i key={share.key} className={cn('block h-full', SHARE_COLOR[share.key])} style={{ width: `${(share.tokens / shareTotal) * 100}%` }} />)}
            </div>
          )}
          <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 text-[12.5px]">
            {shares.map((share) => (
              <div key={share.key} className="contents">
                <span aria-hidden="true" className={cn('size-2 rounded-[2px]', SHARE_COLOR[share.key])} />
                <dt className="text-soft">{share.label}</dt>
                <dd className="text-right font-mono text-[12px] tabular-nums text-fg" title={share.tokens.toLocaleString('en')}>{formatTokensCompact(share.tokens)}</dd>
              </div>
            ))}
            {task.contextUsed != null && task.contextSize != null && task.contextSize > 0 && (
              <div className="contents">
                <span />
                <dt className="text-soft">Context</dt>
                <dd className="text-right font-mono text-[12px] tabular-nums text-fg">{Math.round((task.contextUsed / task.contextSize) * 100)}%</dd>
              </div>
            )}
          </dl>
          {cacheShare !== null && <p className="mt-2 text-xs text-dim" title="May include both cache reads and writes.">Cache share of input · {Math.round(cacheShare * 100)}%</p>}
          <TurnBreakdown key={task.id} task={task} />
        </Section>
        <Section title="Checkpoints">
          <CheckpointHistory key={task.id} task={task} />
        </Section>
        <Section title="Run">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <Row label="Model" title={task.model ? `${task.agentLabel} · ${task.model}` : task.agentLabel}>{modelLabel || task.agentLabel}</Row>
            <Row label="Checkout" title={checkoutLabel(task)}>{checkoutLabel(task)}</Row>
            {task.branchName && <Row label="Branch"><CopyableText label="branch name" value={task.branchName} /></Row>}
            <Row label="ID"><CopyableText label="task ID" value={task.id} /></Row>
            <Row label="Machine">{machineName(task.machineId)}</Row>
            <Row label="Started" title={new Date(task.startedAt).toLocaleString()}>{formatClock(task.startedAt)}</Row>
            {task.endedAt !== undefined && task.workingStartedAt === undefined && <Row label="Ended" title={new Date(task.endedAt).toLocaleString()}>{formatClock(task.endedAt)}</Row>}
            <Row label="Working">{formatDuration(task, now)}</Row>
            {task.sessionTurns !== undefined && <Row label="Turns">{task.sessionTurns}</Row>}
          </dl>
        </Section>
      </div>
    </aside>
  )
}
