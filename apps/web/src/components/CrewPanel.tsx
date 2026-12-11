import { useState, type JSX } from 'react'
import type { CrewItem, CrewSnapshot, CrewWorker, CrewWorkerStatus } from '@anvil/protocol/crews'
import { btn, cn, field } from '../ui'
import { formatCost, formatTokens } from '../format'
import { StatusGlyph, type StatusGlyphName } from './StatusGlyph'
import { CrewWorkerLogo, useCrewModelName } from './CrewWorkerChip'

const WORKER_GLYPH: Record<CrewWorkerStatus, StatusGlyphName> = {
  queued: 'queued', running: 'running', succeeded: 'done', failed: 'failed', cancelled: 'cancelled', blocked: 'warn'
}
const WORKER_TONE: Record<CrewWorkerStatus, string> = {
  queued: 'text-dim', running: 'text-run', succeeded: 'text-ok', failed: 'text-danger', cancelled: 'text-faint', blocked: 'text-warn'
}
const ITEM_GLYPH: Record<CrewItem['kind'], { glyph: string; tone: string; label: string }> = {
  done: { glyph: '✓', tone: 'text-ok', label: 'Done' },
  in_progress: { glyph: '◐', tone: 'text-warn', label: 'In progress' },
  answer: { glyph: '◆', tone: 'text-run', label: 'Answer' },
  question: { glyph: '?', tone: 'text-review', label: 'Question' }
}
const ITEM_ORDER: CrewItem['kind'][] = ['question', 'in_progress', 'answer', 'done']
const SECTION = 'font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-dim'

function highlightQuotes(text: string, quotes: string[]): (string | JSX.Element)[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  const ranges = quotes.flatMap((quote) => {
    const start = normalized.indexOf(quote)
    return start < 0 ? [] : [[start, start + quote.length] as const]
  }).sort((a, b) => a[0] - b[0])
  const parts: (string | JSX.Element)[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start < cursor) continue
    parts.push(normalized.slice(cursor, start))
    parts.push(<mark key={start} className="bg-accent/20 text-fg">{normalized.slice(start, end)}</mark>)
    cursor = end
  }
  parts.push(normalized.slice(cursor))
  return parts
}

function WorkerRow({ worker, selected, onSelect, onFilterOutput }: {
  worker: CrewWorker
  selected: boolean
  onSelect: () => void
  onFilterOutput?: (workerId: string) => void
}): JSX.Element {
  const model = useCrewModelName(worker)
  return (
    <li className={cn('border-b border-line last:border-b-0', selected && 'bg-hover')}>
      <button type="button" aria-expanded={selected} onClick={onSelect}
        className="flex w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent">
        <StatusGlyph glyph={WORKER_GLYPH[worker.status]} className={WORKER_TONE[worker.status]} />
        <CrewWorkerLogo worker={worker} />
        <span className="min-w-0 flex-1 truncate text-[13px]">
          <span className="font-medium">{worker.label}</span>
          <span className="text-dim"> · {model}</span>
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-dim">
          {formatTokens(worker.totalTokens)}{worker.costUsd !== null && ` · ${formatCost(worker.costUsd)}`}
        </span>
      </button>
      {selected && <div className="space-y-2 px-3 pb-3 pl-[42px] text-xs text-dim">
        {worker.error && <p className="text-danger">{worker.error}</p>}
        {worker.assignment.quotes.length > 0 && <div>
          <p className={SECTION}>Quoted from the request</p>
          {worker.assignment.quotes.map((quote) => <blockquote key={quote} className="mt-1 whitespace-pre-wrap border-l-2 border-accent/60 pl-2 text-fg">{quote}</blockquote>)}
        </div>}
        {worker.assignment.summary && <div>
          <p className={SECTION}>Orchestrator summary · not the user's words</p>
          <p className="mt-1 whitespace-pre-wrap">{worker.assignment.summary}</p>
        </div>}
        {worker.assignment.scope?.length ? <p className="font-mono">Scope: {worker.assignment.scope.join(', ')}</p> : null}
        {onFilterOutput && <button type="button" className={btn.text} onClick={() => onFilterOutput(worker.id)}>Show this worker's output</button>}
      </div>}
    </li>
  )
}

function ChecklistItem({ item, worker, onAnswer }: { item: CrewItem; worker?: CrewWorker; onAnswer: (reply: string) => Promise<void> }): JSX.Element {
  const [reply, setReply] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const style = ITEM_GLYPH[item.kind]
  return (
    <li className="border-b border-line px-3 py-2 last:border-b-0">
      <div className="flex items-start gap-2">
        <span aria-label={style.label} className={cn('w-3 shrink-0 font-mono text-xs leading-5', style.tone)}>{style.glyph}</span>
        <div className="min-w-0 flex-1 text-[13px]">
          <p className="whitespace-pre-wrap break-words">{item.title}</p>
          {worker && <p className="mt-0.5 flex items-center gap-1 text-[11px] text-dim"><CrewWorkerLogo worker={worker} size={11} />{worker.label}</p>}
          {item.reply && <p className="mt-1 whitespace-pre-wrap border-l-2 border-line-strong pl-2 text-dim">{item.reply}</p>}
        </div>
      </div>
      {item.kind === 'question' && <form className="mt-2 flex gap-2 pl-5" onSubmit={(event) => {
        event.preventDefault()
        if (!reply.trim() || sending) return
        setSending(true)
        setError(null)
        onAnswer(reply).then(() => setReply(''), (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)))
          .finally(() => setSending(false))
      }}>
        <input value={reply} onChange={(event) => setReply(event.target.value)} aria-label={`Reply to: ${item.title}`}
          placeholder="Reply (sent word for word)" className={cn(field.control, 'min-w-0 flex-1 px-2 py-1 text-xs')} />
        <button type="submit" className={cn(btn.ghost, 'px-2.5 py-1 text-xs')} disabled={!reply.trim() || sending}>{sending ? 'Sending…' : 'Reply'}</button>
      </form>}
      {error && <p role="alert" className="mt-1 pl-5 text-xs text-danger">{error}</p>}
    </li>
  )
}

/** A crew at a glance: the verbatim request, every agent session, and one checklist for the human. */
export function CrewPanel({ snapshot, error, active, onFilterOutput }: {
  snapshot: CrewSnapshot | null
  error: string | null
  active: boolean
  onFilterOutput?: (workerId: string) => void
}): JSX.Element {
  const [selectedWorker, setSelectedWorker] = useState<string | null>(null)
  if (!active) return <section id="task-panel-crew" hidden />
  if (error) return <section id="task-panel-crew" role="alert" className="flex-1 p-5 text-sm text-danger">{error}</section>
  if (!snapshot) return <section id="task-panel-crew" className="flex-1 p-5 text-sm text-dim">Loading crew…</section>
  const { crew, workers, messages, items } = snapshot
  const quotes = workers.find((worker) => worker.id === selectedWorker)?.assignment.quotes ?? []
  const byId = new Map(workers.map((worker) => [worker.id, worker]))
  const sortedItems = [...items].sort((a, b) => ITEM_ORDER.indexOf(a.kind) - ITEM_ORDER.indexOf(b.kind) || b.createdAt - a.createdAt)
  const answer = (item: CrewItem) => (reply: string) => window.anvil.crews.answer({ taskId: crew.taskId, itemId: item.id, reply })

  return (
    <section id="task-panel-crew" aria-label="Crew" className="@container/crew flex min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="grid w-full content-start gap-4 p-4 @min-[900px]/crew:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <h2 className={SECTION}>User request · verbatim</h2>
          <div className="corner-marks mt-2 border border-line bg-raised p-3">
            <p className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed">{highlightQuotes(crew.userRequest, quotes)}</p>
          </div>
          {messages.length > 0 && <details className="mt-2 text-xs" open>
            <summary className="cursor-pointer select-none text-dim">Follow-ups ({messages.length})</summary>
            <ol className="mt-1 space-y-1.5">
              {messages.map((message) => <li key={message.id} className="border-l-2 border-line-strong pl-2">
                <p className="whitespace-pre-wrap break-words font-mono">{message.text}</p>
                <p className="mt-0.5 text-[11px] text-faint">{message.targets.length ? `to ${message.targets.map((id) => byId.get(id)?.label ?? 'worker').join(', ')}` : 'to every worker'}</p>
              </li>)}
            </ol>
          </details>}
        </div>

        <div className="min-w-0">
          <h2 className={cn(SECTION, 'flex items-center gap-2')}>
            <span>{crew.stage}</span>
            {crew.round > 0 && <span className="text-faint">· round {crew.round}/{Math.max(crew.workflow.maxRounds, crew.round)}</span>}
            <span className="ml-auto normal-case tracking-normal text-faint">{crew.pattern}</span>
          </h2>
          <ul className="mt-2 border border-line bg-raised">
            {workers.map((worker) => <WorkerRow key={worker.id} worker={worker} selected={selectedWorker === worker.id}
              onSelect={() => setSelectedWorker((current) => current === worker.id ? null : worker.id)} onFilterOutput={onFilterOutput} />)}
            {workers.length === 0 && <li className="px-3 py-2 text-xs text-dim">No agents started yet.</li>}
          </ul>
        </div>

        <div className="min-w-0">
          <h2 className={SECTION}>For human review</h2>
          <ul className="mt-2 border border-line bg-raised">
            {sortedItems.map((item) => <ChecklistItem key={item.id} item={item} worker={item.workerId ? byId.get(item.workerId) : undefined} onAnswer={answer(item)} />)}
            {sortedItems.length === 0 && <li className="px-3 py-2 text-xs text-dim">Questions and progress from the agents appear here.</li>}
          </ul>
        </div>
      </div>
    </section>
  )
}
