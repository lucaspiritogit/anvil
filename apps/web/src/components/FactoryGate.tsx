import { useMemo, useState } from 'react'
import type { Task } from '@anvil/protocol/types'
import { useStore } from '../state/store'
import { btn, cn } from '../ui'
import { leftOutOfPlan, type GateDecision } from '@anvil/protocol/factories'
import { MessageMarkdown } from './MessageMarkdown'
import { planChanges } from './plan-changes'
import { factoryGateReply } from './session-runs'

function PlanPreview({ task }: { task: Task }) {
  const revision = task.factoryRun?.planRevision
  const plan = task.factoryRun?.waitingFor ?? ''
  const [view, setView] = useState<'original' | 'previous' | 'plan'>(revision?.previous ? 'previous' : 'original')
  const baseline = view === 'plan' ? undefined : revision?.[view]
  const changes = useMemo(() => baseline && baseline !== plan ? planChanges(baseline, plan) : undefined, [baseline, plan])
  const rewritten = changes?.length === 2 && changes[0].removed && changes[1].added
  return <>
    {revision && <div role="group" aria-label="Plan preview" className="mb-1 flex flex-wrap items-center gap-1">
      {(['plan', 'original', 'previous'] as const).map(option => {
        if (option === 'previous' && !revision.previous) return null
        return <button type="button" key={option} aria-pressed={view === option} onClick={() => setView(option)}
          className={cn('rounded-ui-sm px-2 py-1 focus-visible:outline-accent', view === option ? 'bg-hover text-fg' : 'text-dim hover:text-fg')}>
          {option === 'plan' ? 'Revised plan' : option === 'original' ? 'Changes from original' : 'Changes from previous'}
        </button>
      })}
    </div>}
    <div key={view} className={cn('mb-2 break-words text-sm leading-relaxed [overflow-wrap:anywhere]',
      task.factoryRun?.gateKind === 'approval' ? 'text-fg' : 'max-h-[min(15vh,12rem)] overflow-auto text-soft')}>
      {baseline === plan && <p className="text-xs text-warn-text">No changes to the plan.</p>}
      {rewritten && baseline ? <div className="grid gap-2 sm:grid-cols-2">
        <div className="min-w-0 border-l-2 border-danger-text pl-2">
          <strong className="text-xs text-danger-text">{view === 'original' ? 'Original' : 'Previous'}</strong>
          <MessageMarkdown text={baseline} cwd={task.cwd} />
        </div>
        <div className="min-w-0 border-l-2 border-ok-text pl-2">
          <strong className="text-xs text-ok-text">Revised</strong>
          <MessageMarkdown text={plan} cwd={task.cwd} />
        </div>
      </div> : changes ? <div className="whitespace-pre-wrap">{changes.map((part, index) => {
        if ('block' in part && part.block) {
          return <div key={index} className={cn('border-l-2 px-2 py-1', part.removed ? 'border-danger-text bg-danger-tint' : part.added ? 'border-ok-text bg-ok-tint' : 'border-transparent')}>
            {(part.removed || part.added) && <strong className={cn('text-xs', part.removed ? 'text-danger-text' : 'text-ok-text')}>{part.removed ? 'Removed' : 'Added'}</strong>}
            <MessageMarkdown text={part.value} cwd={task.cwd} />
          </div>
        }
        if (part.removed) return <del key={index} className="bg-danger-tint text-danger-text">{part.value}</del>
        if (part.added) return <ins key={index} className="bg-ok-tint text-ok-text">{part.value}</ins>
        return part.value
      })}</div> : <MessageMarkdown text={plan} cwd={task.cwd} />}
    </div>
  </>
}

function SliceCoverage({ task }: { task: Task }) {
  const plan = task.factoryRun?.slicePlan
  if (!plan) return null
  const built = task.factoryRun?.slices?.filter(slice => slice.status === 'done').length ?? 0
  const leftOut = leftOutOfPlan(task.factoryRun!)
  const replaced = plan === 'unstated' ? undefined : plan.replaced
  const covered = built + (plan === 'unstated' ? 0 : plan.included.length)
  const total = covered + leftOut.length
  if (plan !== 'unstated' && total === 1 && !replaced) return null
  return <div className="mb-2 break-words [overflow-wrap:anywhere]">
    <p className={cn('font-medium', leftOut.length || plan === 'unstated' ? 'text-warn-text' : 'text-dim')}>
      {plan === 'unstated' ? 'Slice coverage not stated' : leftOut.length ? `Covers ${covered} of ${total} slices` : total === 1 ? 'Covers 1 slice' : `Covers all ${total} slices`}
      {plan !== 'unstated' && built > 0 && `, ${built} already built`}
    </p>
    {leftOut.length > 0 && <p className="mt-0.5 text-soft">Left out: {leftOut.join(', ')}</p>}
    {replaced?.map(entry => <p key={entry.title} className="mt-0.5 text-soft">Replaced: {entry.title} → {entry.by.join(', ')}</p>)}
  </div>
}

export function FactoryGate({ task, composer = false }: { task: Task; composer?: boolean }) {
  const steer = useStore(state => state.steerTask)
  const [reply, setReply] = useState('')
  const [revising, setRevising] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const approval = task.factoryRun?.gateKind === 'approval'
  const send = async (decision?: GateDecision) => {
    const response = factoryGateReply(task, reply, decision)
    if (!response || busy) return
    setBusy(true)
    setError('')
    try {
      await steer(task.id, response.message, undefined, response.settings)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }
  const submit = () => void send(revising ? 'revise' : undefined)
  return <section aria-label={approval ? 'Review plan' : 'Factory question'} className={cn('text-xs', approval ? 'font-sans' : 'px-3 pb-2')}>
    <SliceCoverage task={task} />
    <PlanPreview task={task} />
    {approval && !revising ? <div className={cn('mt-3 flex flex-wrap gap-2 border-t border-line pt-3', composer && 'sticky bottom-0 bg-raised pb-3')}>
      <button type="button" className={btn.primary} disabled={busy} onClick={() => void send('approve')}>Approve plan</button>
      {!composer && <button type="button" className={btn.ghost} disabled={busy} onClick={() => setRevising(true)}>Request changes</button>}
      <button type="button" className={cn(btn.danger, 'ml-auto')} disabled={busy} onClick={() => void send('stop')}>Stop</button>
    </div> : composer ? null : <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); submit() }}>
      <textarea className="max-h-28 min-w-36 flex-1 resize-none rounded-ui-sm bg-canvas px-2 py-1.5 text-sm text-fg field-sizing-content"
        rows={1} autoFocus={revising} aria-label={revising ? 'Revision feedback' : 'Reply to factory'}
        placeholder={revising ? 'What should change?' : 'Reply to this run…'} value={reply} disabled={busy}
        onChange={event => setReply(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (!event.repeat) submit()
          }
        }} />
      {revising && <button type="button" className={btn.ghost} disabled={busy} onClick={() => setRevising(false)}>Back</button>}
      <button type="submit" className={btn.primary} disabled={!reply.trim() || busy}>{revising ? 'Send feedback' : 'Send reply'}</button>
    </form>}
    {error && <p role="alert" className="mt-1 text-danger-text">{error}</p>}
  </section>
}
