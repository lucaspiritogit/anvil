import { useEffect, useState } from 'react'
import type { FactoryAttempt, FactoryPipeline } from '@anvil/protocol/factories'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { btn, cn } from '../ui'
import { canRetryStage, retryStage } from './retry-stage'

function duration(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
}

function Part({ title, text }: { title: string; text?: string }) {
  if (!text) return null
  return <details>
    <summary className="cursor-pointer text-dim hover:text-fg">{title}</summary>
    <pre className="my-1 whitespace-pre-wrap break-words rounded-ui-sm bg-raised p-2">{text}</pre>
  </details>
}

export function FactoryTimeline({ task, events = [] }: { task: Task; events?: TaskEvent[] }) {
  const run = task.factoryRun!
  const [pipeline, setPipeline] = useState<FactoryPipeline | null>(null)
  const [selected, select] = useState<string>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let active = true
    setError('')
    window.anvil.tasks.pipeline(task.id).then(result => {
      if (active) setPipeline(result)
    }).catch(cause => {
      if (active) setError(String(cause))
    })
    return () => { active = false }
  }, [task.id, task.status, run.stage, run.attemptCount, run.iterations, task.endedAt])
  useEffect(() => {
    if (task.status !== 'running') return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [task.status])
  const stage = pipeline?.stages.find(item => item.id === selected)
  const elapsed = (attempt: FactoryAttempt) => (attempt.endedAt ?? task.endedAt ?? now) - attempt.startedAt
  const attempts = pipeline?.attempts ?? []
  const stageTokens = attempts.reduce((sum, turn) => sum + (turn.tokens ?? Math.max(0, task.totalTokens - turn.initialTokens)), 0)
  const otherTokens = task.totalTokens - stageTokens
  const order = new Set([...attempts.map(item => item.stage), run.stage, ...(pipeline?.stages.map(item => item.id) ?? [])])
  const stages = [...order].flatMap(id => pipeline?.stages.filter(stage => stage.id === id) ?? [])

  return <section aria-label="Factory pipeline" className="shrink-0 border-b border-line px-5 py-1.5 text-xs text-soft">
    <div className="flex flex-wrap items-center gap-1">
      {stages.map(item => {
        const current = item.id === run.stage
        const turns = attempts.filter(attempt => attempt.stage === item.id)
        const failed = turns.at(-1)?.failed || (current && canRetryStage(task))
        const done = !current && !failed && Boolean(turns.length)
        return <button key={item.id} aria-expanded={item === stage} onClick={() => select(item === stage ? undefined : item.id)}
          className={cn('flex shrink-0 items-center gap-1.5 rounded-ui-md border px-2 py-1 hover:bg-raised',
            current ? 'border-accent text-fg' : 'border-transparent text-dim', item === stage && 'bg-overlay text-fg')}>
          <span className={cn(failed ? 'text-danger-text' : current ? 'text-run' : done && 'text-accent')}>
            {failed ? '!' : done ? '✓' : current ? '●' : '○'}
          </span>
          {item.label}
          {turns.length > 1 && <span>×{turns.length}</span>}
          {turns.length > 0 && <span className="tabular-nums text-dim">{duration(turns.reduce((total, attempt) => total + elapsed(attempt), 0))}</span>}
        </button>
      })}
      {canRetryStage(task) && <button type="button" disabled={busy} className={cn(btn.ghost, 'ml-auto shrink-0')}
        onClick={() => {
          setBusy(true)
          retryStage(task).catch(cause => setError(String(cause))).finally(() => setBusy(false))
        }}>Retry stage</button>}
    </div>
    {pipeline && stage && otherTokens > 0 && <p className="mt-1 text-dim" title="Includes follow-ups, commit message generation and usage before timing was available.">
      {stageTokens.toLocaleString()} tokens in recorded stages · {otherTokens.toLocaleString()} outside recorded stages
    </p>}
    {error && <p role="alert" className="text-danger-text">{error}</p>}
    {stage && pipeline && <div key={stage.id} className="mt-2 select-text space-y-2 pb-2 [overflow-wrap:anywhere]">
      <p className="font-medium text-fg">{[stage.worker, stage.agent, stage.model].filter(Boolean).join(' · ')}</p>
      <p className="whitespace-pre-wrap">{stage.prompt}</p>
      <Part title="Worker instructions" text={pipeline.workers?.[stage.worker]} />
      {!task.parentTaskId && <Part title="Original request" text={task.prompt} />}
      <Part title="Shared context" text={pipeline.sharedContext} />
      <Part title="Expected inputs" text={stage.inputs} />
      <Part title="Expected outputs" text={stage.outputs} />
      {attempts.map((attempt, index) => {
        if (attempt.stage !== stage.id) return null
        const next = attempts[index + 1]
        const tools = events.filter(event => event.category === 'tool_use' && event.ts >= attempt.startedAt &&
          event.ts <= (attempt.endedAt ?? now) && (!next || event.ts < next.startedAt))
        const tokens = attempt.tokens ?? Math.max(0, task.totalTokens - attempt.initialTokens)
        return <div key={index} className="space-y-1 border-t border-line pt-2">
          <p className="text-fg">Turn {index + 1} · {attempt.model || attempt.agent} · {duration(elapsed(attempt))} · {tokens.toLocaleString()} tokens {attempt.failed && '· Failed'}</p>
          <Part title="Earlier handoffs and decisions" text={pipeline.history.slice(0, attempt.historyIndex).join('\n\n')} />
          <Part title={'Tools in loaded output (' + tools.length + ')'} text={tools.map(event => event.text).join('\n\n')} />
          <Part title="Result and follow-up decisions" text={pipeline.history.slice(attempt.historyIndex, next?.historyIndex).join('\n\n')} />
        </div>
      })}
      {!attempts.length && <Part title="Run history" text={pipeline.history.join('\n\n')} />}
    </div>}
  </section>
}
