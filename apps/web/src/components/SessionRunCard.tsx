import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { useEffect, useState } from 'react'
import type { Task } from '@anvil/protocol/types'
import { describeModel } from '../model-options'
import { formatDuration } from '../format'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { showToast } from '../state/toasts'
import { btn, cn } from '../ui'
import {
  activeSessionRuns, currentSessionRuns, factorySelectionLabel, isActiveRun, isWaitingRun, liveRunTarget, sameRunTarget, sessionRunState,
  workerActivity, workerProgress, type WorkerActivity
} from './session-runs'
import { TaskDependencies } from './TaskDependencies'
import { FactoryGate } from './FactoryGate'
import { StatusGlyph } from './StatusGlyph'

function RunProgress({ task }: { task: Task }) {
  const [snapshot, setSnapshot] = useState(() => ({ now: Date.now(), activity: { observedAt: Date.now() } as WorkerActivity }))
  useEffect(() => {
    let activity: WorkerActivity = { observedAt: Date.now() }
    const update = () => setSnapshot({ now: Date.now(), activity })
    const unsubscribe = window.anvil.tasks.onEvent(event => {
      if (event.taskId !== task.id) return
      const next = workerActivity(activity, event, Date.now())
      const changed = activity.correction !== next.correction || activity.latest?.label !== next.latest?.label
      activity = next
      if (changed) update()
    })
    const timer = window.setInterval(update, 1000)
    return () => {
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [task.id])
  const { progress, receipt } = workerProgress(task, snapshot.activity, snapshot.now)
  return <span className="mt-0.5 flex flex-wrap gap-x-2 tabular-nums text-dim">
    <span>{progress}</span>
    {(task.workingStartedAt !== undefined || task.workingTimeMs !== undefined) && <span>{formatDuration(task, snapshot.now)} worked</span>}
    {receipt && <span role="status" className={snapshot.activity.correction?.failed ? 'text-danger-text' : 'text-soft'}>{receipt}</span>}
  </span>
}

export function SessionRunCard({ task, pinned = false, compact = false }: { task: Task; pinned?: boolean; compact?: boolean }) {
  const openTask = useStore(state => state.openTask)
  const project = useStore(state => state.projects.find(project => project.id === task.projectId)?.name)
  const { question, hasDiff, style, label } = sessionRunState(task)
  const title = taskName(task)
  const factory = task.factoryRun
  const supportsSteering = useStore(state => agentCapabilities(state.agents.find(agent => agent.id === task.agentId)).steering)
  const steerTask = useStore(state => state.steerTask)
  const [target, setTarget] = useState<ReturnType<typeof liveRunTarget>>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const current = pinned && supportsSteering ? liveRunTarget(task) : undefined
  const stale = Boolean(target && !sameRunTarget(target, current))
  const send = async () => {
    if (!target || !message.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await steerTask(task.id, message.trim(), 'steer', { runTarget: target })
      setMessage('')
      setTarget(undefined)
      showToast({ id: 'steered-' + task.id, title: 'Message sent', body: title })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  if (!pinned && isActiveRun(task)) {
    return <button type="button" title={title} onClick={() => void openTask(task.id)}
      className={cn('flex max-w-full items-center gap-2 rounded-ui-sm px-1 py-1 text-xs text-dim hover:bg-hover hover:text-fg', compact ? 'w-full' : 'my-2')}>
      <StatusGlyph glyph={style.glyph} className={style.text} />
      <span className={cn('min-w-0 text-left', compact && 'flex-1')}>
        <span className="block truncate text-fg">{title}</span>
        {factory && <span className="block truncate">{[factorySelectionLabel(factory), factory.stage !== 'end' && factory.stage].filter(Boolean).join(' · ')}</span>}
      </span>
      <span className={cn('shrink-0', isWaitingRun(task) && style.text)}>{label}</span>
      <Icon icon="chevron-right" size={13} aria-hidden="true" />
    </button>
  }
  return <article aria-label={title} className={cn('overflow-hidden rounded-ui-lg text-xs', pinned ? '-mx-2' : 'my-2 bg-raised')}>
    <div className="flex flex-wrap items-center gap-1 pr-2">
      <button type="button" className={cn('min-w-[min(100%,17rem)] flex-1 py-2 text-left hover:bg-hover focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent', pinned ? 'rounded-ui-md px-2' : 'px-3')}
        onClick={() => void openTask(task.id)} title={title}>
        <span className={cn('flex min-w-0 items-center gap-x-2 gap-y-0.5', !pinned && 'flex-wrap')}>
          <span className="inline-flex shrink-0 items-center gap-1.5 text-dim">
            <StatusGlyph glyph={task.status === 'cancelled' ? 'cancelled' : style.glyph} className={style.text} />{label}
          </span>
          <span className="min-w-0 flex-1 basis-16 truncate font-medium text-fg">{title}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1 text-soft">
            {!pinned && 'Open task'}<Icon icon="chevron-right" size={13} aria-hidden="true" />
          </span>
        </span>
        {(pinned || factory) && <span className="mt-0.5 block truncate text-dim">{[factory && factorySelectionLabel(factory), factory?.stage === 'end' ? undefined : factory?.stage, project, task.status === 'running' && (task.model ? describeModel(task.model, task.agentId).name : task.agentLabel)].filter(Boolean).join(' · ')}</span>}
        {factory?.routingSource === 'auto' && factory.routingReason && <span className="mt-0.5 block break-words text-soft">{factory.routingReason}</span>}
        {pinned && task.status === 'running' && task.deliveryStatus !== 'preparing' && <RunProgress key={JSON.stringify([task.id, factory?.stage, task.sessionId])} task={task} />}
      </button>
      {current && !target && <button type="button" className={cn(btn.ghost, 'text-xs')} aria-label={'Steer ' + title}
        onClick={() => { setError(''); setTarget(current) }}>Steer</button>}
      {hasDiff && <button type="button" aria-label={`View changes for ${title}`} onClick={() => void openTask(task.id, 'changes')}
        className="ml-auto flex shrink-0 items-center gap-1 rounded-ui-sm px-2 py-1.5 text-soft hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent">
        <Icon icon="p-diff" size={14} aria-hidden="true" />Changes
        {task.filesChanged > 0 && <>
          <span className="font-mono text-ok-text">+{task.additions}</span>
          <span className="font-mono text-danger-text">−{task.deletions}</span>
        </>}
      </button>}
    </div>
    <TaskDependencies task={task} />
    {target && <form className="px-3 pb-2" onSubmit={event => { event.preventDefault(); void send() }}>
      <label className="block text-soft">
        <span className="mb-1 block truncate">Steer {title} · {target.stage}</span>
        <textarea autoFocus rows={1} value={message} disabled={busy} placeholder="Send a correction to this worker…"
          className="max-h-28 w-full resize-none rounded-ui-sm bg-canvas px-2 py-1.5 text-sm text-fg field-sizing-content"
          onChange={event => { setMessage(event.target.value); setError('') }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (!event.repeat) void send()
            }
          }} />
      </label>
      {stale && !busy && <p role="status" className="mt-1 text-warn-text">The run moved on{factory ? ' to ' + factory.stage : ''}. Your message goes to its current worker.</p>}
      {error && <p role="alert" className="mt-1 text-danger-text">{error}</p>}
      <div className="mt-1 flex flex-wrap justify-end gap-2">
        <button type="button" className={btn.ghost} disabled={busy} onClick={() => { setTarget(undefined); setMessage('') }}>Cancel</button>
        <button type="submit" className={btn.primary} disabled={busy || !message.trim()}>{busy ? 'Sending…' : 'Send correction'}</button>
      </div>
    </form>}
    {pinned && question && factory?.gateKind !== 'approval' && <FactoryGate key={task.endedAt} task={task} />}
  </article>
}

export function SessionRunsButton({ sessionId, open, onToggle }: { sessionId: string; open: boolean; onToggle: () => void }) {
  const tasks = useStore(state => state.tasks)
  const runs = activeSessionRuns(sessionId, tasks)
  const current = currentSessionRuns(sessionId, tasks).length
  const waiting = runs.filter(isWaitingRun).length
  const reviews = runs.length - current
  return <button type="button" aria-expanded={open} aria-label={'Session overview · ' + current + ' active' + (waiting ? ', ' + waiting + ' waiting for you' : '') + (reviews ? ', ' + reviews + ' to review' : '')}
    title="Show runs, tasks and memory" onClick={onToggle}
    className={cn('flex h-7 shrink-0 items-center gap-1.5 rounded-ui-md px-2 text-[12.5px] hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent', waiting ? 'text-warn-text' : 'text-soft')}>
    <Icon icon={FEATURE_ICON.sessionOverview} size={15} aria-hidden="true" />
    {waiting ? waiting + ' waiting' : current ? current + ' active' : reviews ? reviews + ' to review' : 'Overview'}
  </button>
}

const STRIP_RUNS = 2

export function CurrentSessionRuns({ sessionId, onShowAll }: { sessionId: string; onShowAll: () => void }) {
  const tasks = useStore(state => state.tasks)
  const runs = currentSessionRuns(sessionId, tasks)
  if (!runs.length) return null
  return <section aria-label="Current tasks" className="shrink-0 border-b border-line px-3 py-1">
    {runs.slice(0, STRIP_RUNS).map(task => <SessionRunCard key={task.id} task={task} compact />)}
    {runs.length > STRIP_RUNS && <button type="button" className="rounded-ui-sm px-1 py-1 text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
      onClick={onShowAll}>{runs.length - STRIP_RUNS} more</button>}
  </section>
}

export function ActiveSessionRuns({ sessionId }: { sessionId: string }) {
  const tasks = useStore(state => state.tasks)
  const runs = activeSessionRuns(sessionId, tasks)
  return <div className="flex flex-col gap-2">{runs.map(task => <SessionRunCard key={task.id} task={task} pinned />)}</div>
}
