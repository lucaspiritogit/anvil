import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type JSX } from 'react'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { taskActivityAt } from '@anvil/protocol/task-review'
import { taskRiskFlags } from '@anvil/protocol/task-risk'
import type { SessionQuestion } from '@anvil/protocol/task-sessions'
import type { Task } from '@anvil/protocol/types'
import { Icon, type IconName } from '../icons'
import { useStore } from '../state/store'
import { useTaskComposerDraft } from '../state/task-composer-drafts'
import { taskName } from '../task-name'
import { btn, cn } from '../ui'
import { FactoryGate } from './FactoryGate'
import { MessageMarkdown } from './MessageMarkdown'
import { OpenPullRequestModal } from './OpenPullRequestModal'
import { canRetryStage, retryStage } from './retry-stage'
import { BudgetPause } from './RunBudget'
import { sessionRequests, sessionRunState, type SessionRequest } from './session-runs'
import { ShipButton } from './ShipButton'
import { ShipChecks } from './ShipChecks'
import { BLOCKING_RISKS, readyForBatch } from './ShipQueue'
import { StatusGlyph } from './StatusGlyph'
import { TaskSteeringComposer } from './TaskSteeringComposer'

const KIND_LABEL: Record<SessionRequest['kind'], string> = {
  decision: 'Needs a decision', approval: 'Approve the plan', question: 'Has a question', failed: 'Failed', held: 'On hold', ship: 'Ready to ship'
}

interface ReviewState {
  reviewing: boolean
  reviewed: boolean
  onReview: (open: boolean) => void
  onRequestChanges: () => void
}

function ShipRequest({ task, reviewing, reviewed, onReview, onRequestChanges }: ReviewState & { task: Task }): JSX.Element {
  const diff = useStore((state) => state.diffsByTask[task.id])
  const diffError = useStore((state) => state.diffErrorsByTask[task.id])
  const loadTaskDiff = useStore((state) => state.loadTaskDiff)
  const [pullRequest, setPullRequest] = useState(false)
  useEffect(() => {
    if (!diff && !diffError) void loadTaskDiff(task.id)
  }, [diff, diffError, loadTaskDiff, task.id, task.headCommit, task.baseCommit])
  const flags = useMemo(() => diff && taskRiskFlags(diff.patch, task.expectedFiles), [diff, task.expectedFiles])
  const canShip = reviewed || readyForBatch(task, flags)
  return <div className="px-4 pb-3">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dim">
      <span className="tabular-nums">{task.filesChanged} file{task.filesChanged === 1 ? '' : 's'} <span className="text-ok-text">+{task.additions}</span> <span className="text-danger-text">−{task.deletions}</span></span>
      {flags?.map((flag) => <span key={flag.kind} title={flag.files.join('\n')} className={BLOCKING_RISKS.has(flag.kind) ? 'text-warn-text' : undefined}>{flag.label}</span>)}
    </div>
    {task.deliveryError && <p className="mt-1.5 text-xs text-danger-text [overflow-wrap:anywhere]">{task.deliveryError}</p>}
    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
      <button type="button" aria-pressed={reviewing} className={canShip ? btn.ghost : btn.primary} onClick={() => onReview(!reviewing)}>{reviewing ? 'Hide changes' : 'Review changes'}</button>
      <button type="button" className={btn.ghost} onClick={onRequestChanges}>Request changes</button>
      <span className="ml-auto flex flex-wrap items-center gap-2">
        <ShipChecks task={task} />
        <ShipButton task={task} menuAbove disabled={!diff || !canShip} disabledReason={canShip ? undefined : 'Review the changes first'}
          onOpenPullRequest={isLocalTask(task) ? undefined : () => setPullRequest(true)} />
      </span>
    </div>
    {pullRequest && <OpenPullRequestModal task={task} onClose={() => setPullRequest(false)} />}
  </div>
}

function DecisionRequest({ session, decision, busy, onAnswer }: {
  session: Task
  decision: SessionQuestion
  busy: boolean
  onAnswer: (answer: string) => void
}): JSX.Element {
  return <div className="max-h-[40vh] overflow-y-auto px-4 pb-3">
    {decision.context && <div className="mb-2 text-[13px] leading-relaxed text-soft [overflow-wrap:anywhere]"><MessageMarkdown text={decision.context} cwd={session.cwd} /></div>}
    {decision.options && <ol aria-label="Options" className="-mx-2 flex flex-col">
      {decision.options.map((option, index) => <li key={option.label}>
        <button type="button" disabled={busy} onClick={() => onAnswer(option.label)}
          className="flex w-full items-baseline gap-2.5 rounded-ui-md px-2 py-1.5 text-left text-[13px] hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:opacity-60">
          <span className="shrink-0 tabular-nums text-dim">{index + 1}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="font-medium text-fg">{option.label}</span>
            {decision.recommended === index && <span className="ml-2 text-xs text-ok-text">Recommended</span>}
            {option.description && <span className="block text-xs text-dim">{option.description}</span>}
          </span>
        </button>
      </li>)}
    </ol>}
  </div>
}

function snoozeUntilTomorrow(task: Task): Promise<unknown> {
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(9, 0, 0, 0)
  return window.anvil.tasks.triage({ taskId: task.id, activityAt: taskActivityAt(task), snoozedUntil: tomorrow.getTime() })
}

function HeaderButton({ icon, label, onClick, disabled }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean }): JSX.Element {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
    className="grid size-7 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint disabled:hover:bg-transparent">
    <Icon icon={icon} size={14} aria-hidden="true" />
  </button>
}

function RequestCard({ request: { task, kind, decision }, position, count, onMove, onClose, review }: {
  request: SessionRequest
  review: ReviewState
  position: number
  count: number
  onMove: (step: number) => void
  onClose: () => void
}): JSX.Element {
  const openTask = useStore((state) => state.openTask)
  const steerTask = useStore((state) => state.steerTask)
  const subject = useStore((state) => decision ? state.tasks.find((entry) => entry.id === decision.taskId) : task)
  const project = useStore((state) => state.projects.find((entry) => entry.id === subject?.projectId)?.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  const { style } = sessionRunState(task)
  const reason = task.error || task.deliveryError
  return <section aria-label="Needs you" className="px-5 pb-2 @max-[760px]:px-2.5">
    <div className="pointer-events-auto mx-auto max-w-[832px] rounded-ui-xl border border-line-strong bg-raised shadow-[0_8px_24px_var(--float-shadow)]">
      <div className="flex items-center gap-1 pt-1.5 pr-2 pl-4 text-xs text-dim">
        <span className="mr-auto min-w-0 truncate"><span className="font-medium text-warn-text">Needs you</span>{count > 1 && ` ${position} of ${count}`}</span>
        {count > 1 && <>
          <HeaderButton icon="chevron-left" label="Previous request" onClick={() => onMove(-1)} />
          <HeaderButton icon="chevron-right" label="Next request" onClick={() => onMove(1)} />
        </>}
        {decision
          ? <button type="button" disabled={busy} className="h-7 shrink-0 rounded-ui-sm px-2 hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => void act(() => window.anvil.tasks.dismissQuestion({ taskId: task.id, questionId: decision.id }))}>Dismiss</button>
          : <HeaderButton icon="alarm-clock" label="Snooze until tomorrow" disabled={busy} onClick={() => void act(() => snoozeUntilTomorrow(task))} />}
        <HeaderButton icon="p-x" label="Close requests" onClick={onClose} />
      </div>
      <div className="flex min-w-0 items-center gap-2 px-4 pb-2 text-[13px]">
        <StatusGlyph glyph={decision ? 'warn' : style.glyph} className={decision ? 'text-warn-text' : style.text} />
        <h2 className={cn('min-w-0 font-medium text-fg', decision ? '[overflow-wrap:anywhere]' : 'truncate')} title={decision?.title ?? taskName(task)}>{decision?.title ?? taskName(task)}</h2>
        <span className="min-w-0 shrink-[2] truncate text-xs text-dim">{[decision ? subject && taskName(subject) : KIND_LABEL[kind], project].filter(Boolean).join(' · ')}</span>
        {subject && <button type="button" onClick={() => void openTask(subject.id)}
          className="ml-auto shrink-0 rounded-ui-sm text-xs text-dim hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">Open full task</button>}
      </div>
      {decision ? <DecisionRequest session={task} decision={decision} busy={busy}
        onAnswer={(answer) => void act(() => steerTask(task.id, answer, task.status === 'running' ? 'queue' : undefined, { questionId: decision.id }))} />
        : kind === 'ship' ? <ShipRequest task={task} {...review} /> : <div className={cn('max-h-[40vh] overflow-y-auto rounded-b-ui-xl', kind === 'approval' ? 'px-4' : kind === 'question' && 'px-1')}>
        {kind === 'approval' || kind === 'question'
          ? <FactoryGate key={task.endedAt} task={task} composer />
          : <div className="px-4 pb-3">
            <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-soft [overflow-wrap:anywhere]">{reason || 'The task stopped without an error message.'}</p>
            {canRetryStage(task) && <button type="button" className={cn(btn.primary, 'mt-2 text-xs')} disabled={busy}
              onClick={() => void act(() => retryStage(task))}>{busy ? 'Retrying…' : 'Retry stage'}</button>}
          </div>}
      </div>}
      {kind === 'held' && <BudgetPause task={task} />}
      {error && <p role="alert" className="px-4 pb-2 text-xs text-danger-text">{error}</p>}
    </div>
  </section>
}

const reviewKey = (task: Task): string => `${task.id}:${task.headCommit ?? task.endedAt}`

export function SessionComposer({ reviewing, onReview, requested, ...props }: ComponentProps<typeof TaskSteeringComposer> & {
  reviewing?: string
  onReview: (taskId: string | undefined) => void
  requested?: { id: string }
}): JSX.Element {
  const { task: session } = props
  const tasks = useStore((state) => state.tasks)
  const requests = sessionRequests(session, tasks)
  const { prompt } = useTaskComposerDraft(`steer:${session.id}`)
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [changing, setChanging] = useState<string>()
  const [reviewed, setReviewed] = useState<readonly string[]>([])
  const index = Math.max(0, requests.findIndex((request) => request.id === selected))
  const current = requests.at(index)
  if (current?.id !== selected) setSelected(current?.id)
  const waiting = requests.length > 0
  const composing = (): boolean => Boolean(prompt) || Boolean(root.current?.contains(document.activeElement))
  useLayoutEffect(() => {
    setOpen(waiting && !composing())
  }, [waiting])
  useLayoutEffect(() => {
    if (!requested) return
    setSelected(requested.id)
    setOpen(true)
  }, [requested])
  const comments = useStore((state) => current ? state.commentsByTask[current.task.id] : undefined)
  const loadComments = useStore((state) => state.loadComments)
  const removeComment = useStore((state) => state.removeComment)
  const notes = useMemo(() => comments?.filter((comment) => comment.sentAt === null) ?? [], [comments])
  const shipId = current?.kind === 'ship' ? current.task.id : undefined
  const blocker = requests.find((request) => request.kind !== 'ship')?.id
  useLayoutEffect(() => {
    if (blocker && shipId && reviewing !== shipId && changing !== shipId && !composing()) setSelected(blocker)
  }, [blocker])
  useEffect(() => {
    if (shipId && notes.length) setChanging(shipId)
  }, [shipId, notes.length])
  useEffect(() => {
    if (changing) root.current?.querySelector('textarea')?.focus()
  }, [changing])
  const review = (task: Task, show: boolean): void => {
    if (show) setReviewed((keys) => [...keys, reviewKey(task)])
    onReview(show ? task.id : undefined)
  }
  const move = (step: number): void => {
    const next = requests[(index + step + requests.length) % requests.length]
    setSelected(next.id)
    if (reviewing) review(next.task, next.kind === 'ship')
  }
  const close = (): void => setOpen(false)
  const answering = open && current && current.kind !== 'held' && (!shipId || changing === shipId) ? current.task : undefined

  return <div ref={root} className="contents">
    {current && (open
      ? <RequestCard key={`request-${current.id}`} request={current} position={index + 1} count={requests.length} onMove={move} onClose={close}
        review={{
          reviewing: reviewing === current.task.id, reviewed: reviewed.includes(reviewKey(current.task)),
          onReview: (show) => review(current.task, show), onRequestChanges: () => setChanging(current.task.id)
        }} />
      : <div className="flex justify-center px-5 pb-2">
        <button type="button" onClick={() => setOpen(true)}
          className="pointer-events-auto flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full border border-line-strong bg-overlay px-3 text-[12.5px] text-soft hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
          <span className="shrink-0 font-medium text-warn-text">{requests.length} {requests.length === 1 ? 'needs' : 'need'} you</span>
          <span className="truncate">{current.decision?.title ?? taskName(current.task)}</span>
        </button>
      </div>)}
    {answering && current?.decision
      ? <TaskSteeringComposer key={current.id} task={answering} decision={current.decision} onLeave={close} />
      : answering
      ? <TaskSteeringComposer key={answering.id} task={answering} onLeave={shipId ? () => setChanging(undefined) : close}
        notes={notes} onRemoveNote={(id) => void removeComment(answering.id, id)} onSent={() => { setChanging(undefined); void loadComments(answering.id) }} />
      : <TaskSteeringComposer key={session.id} {...props} />}
  </div>
}
