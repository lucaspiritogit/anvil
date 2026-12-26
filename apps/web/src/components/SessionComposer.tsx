import { useLayoutEffect, useRef, useState, type ComponentProps, type JSX } from 'react'
import { taskActivityAt } from '@anvil/protocol/task-review'
import type { Task } from '@anvil/protocol/types'
import { Icon, type IconName } from '../icons'
import { useStore } from '../state/store'
import { useTaskComposerDraft } from '../state/task-composer-drafts'
import { taskName } from '../task-name'
import { btn, cn } from '../ui'
import { FactoryGate } from './FactoryGate'
import { canRetryStage, retryStage } from './retry-stage'
import { BudgetPause } from './RunBudget'
import { sessionRequests, sessionRunState, type SessionRequest } from './session-runs'
import { StatusGlyph } from './StatusGlyph'
import { TaskSteeringComposer } from './TaskSteeringComposer'

const KIND_LABEL: Record<SessionRequest['kind'], string> = {
  approval: 'Approve the plan', question: 'Has a question', failed: 'Failed', held: 'On hold'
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

function RequestCard({ request: { task, kind }, position, count, onMove, onClose }: {
  request: SessionRequest
  position: number
  count: number
  onMove: (step: number) => void
  onClose: () => void
}): JSX.Element {
  const openTask = useStore((state) => state.openTask)
  const project = useStore((state) => state.projects.find((entry) => entry.id === task.projectId)?.name)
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
    <div className="pointer-events-auto mx-auto max-w-[832px] overflow-hidden rounded-ui-xl border border-line-strong bg-raised shadow-[0_8px_24px_var(--float-shadow)]">
      <div className="flex items-center gap-1 pt-1.5 pr-2 pl-4 text-xs text-dim">
        <span className="mr-auto min-w-0 truncate"><span className="font-medium text-warn-text">Needs you</span>{count > 1 && ` ${position} of ${count}`}</span>
        {count > 1 && <>
          <HeaderButton icon="chevron-left" label="Previous request" onClick={() => onMove(-1)} />
          <HeaderButton icon="chevron-right" label="Next request" onClick={() => onMove(1)} />
        </>}
        <HeaderButton icon="alarm-clock" label="Snooze until tomorrow" disabled={busy} onClick={() => void act(() => snoozeUntilTomorrow(task))} />
        <HeaderButton icon="p-x" label="Close requests" onClick={onClose} />
      </div>
      <div className="flex min-w-0 items-center gap-2 px-4 pb-2 text-[13px]">
        <StatusGlyph glyph={style.glyph} className={style.text} />
        <h2 className="min-w-0 truncate font-medium text-fg" title={taskName(task)}>{taskName(task)}</h2>
        <span className="min-w-0 shrink-[2] truncate text-xs text-dim">{[KIND_LABEL[kind], project].filter(Boolean).join(' · ')}</span>
        <button type="button" onClick={() => void openTask(task.id)}
          className="ml-auto shrink-0 rounded-ui-sm text-xs text-dim hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">Open full task</button>
      </div>
      <div className={cn('max-h-[40vh] overflow-y-auto', kind === 'approval' ? 'px-4' : kind === 'question' && 'px-1')}>
        {kind === 'approval' || kind === 'question'
          ? <FactoryGate key={task.endedAt} task={task} composer />
          : <div className="px-4 pb-3">
            <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-soft [overflow-wrap:anywhere]">{reason || 'The task stopped without an error message.'}</p>
            {canRetryStage(task) && <button type="button" className={cn(btn.primary, 'mt-2 text-xs')} disabled={busy}
              onClick={() => void act(() => retryStage(task))}>{busy ? 'Retrying…' : 'Retry stage'}</button>}
          </div>}
      </div>
      {kind === 'held' && <BudgetPause task={task} />}
      {error && <p role="alert" className="px-4 pb-2 text-xs text-danger-text">{error}</p>}
    </div>
  </section>
}

export function SessionComposer(props: ComponentProps<typeof TaskSteeringComposer>): JSX.Element {
  const { task: session } = props
  const tasks = useStore((state) => state.tasks)
  const requests = sessionRequests(session.id, tasks)
  const { prompt } = useTaskComposerDraft(`steer:${session.id}`)
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const index = Math.max(0, requests.findIndex((request) => request.task.id === selected))
  const current = requests.at(index)
  if (current?.task.id !== selected) setSelected(current?.task.id)
  const waiting = requests.length > 0
  useLayoutEffect(() => {
    setOpen(waiting && !prompt && !root.current?.contains(document.activeElement))
  }, [waiting])
  const move = (step: number): void => setSelected(requests[(index + step + requests.length) % requests.length].task.id)
  const close = (): void => setOpen(false)
  const answering = open && current && current.kind !== 'held' ? current.task : undefined

  return <div ref={root} className="contents">
    {current && (open
      ? <RequestCard key={`request-${current.task.id}`} request={current} position={index + 1} count={requests.length} onMove={move} onClose={close} />
      : <div className="flex justify-center px-5 pb-2">
        <button type="button" onClick={() => setOpen(true)}
          className="pointer-events-auto flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full border border-line-strong bg-overlay px-3 text-[12.5px] text-soft hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
          <span className="shrink-0 font-medium text-warn-text">{requests.length} {requests.length === 1 ? 'needs' : 'need'} you</span>
          <span className="truncate">{taskName(current.task)}</span>
        </button>
      </div>)}
    {answering
      ? <TaskSteeringComposer key={answering.id} task={answering} onLeave={close} />
      : <TaskSteeringComposer key={session.id} {...props} />}
  </div>
}
