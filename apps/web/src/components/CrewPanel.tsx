import { useState, type JSX } from 'react'
import {
  AVAILABLE_CREW_PATTERNS, CREW_PATTERN_LABEL, REVIEW_LENS_LABEL,
  type CrewFindingSet, type CrewItem, type CrewPattern, type CrewProposal, type CrewResult, type CrewScore, type CrewSnapshot, type CrewTriage,
  type CrewVerdict, type CrewVote, type CrewWorker, type CrewWorkerStatus, type ReviewLens
} from '@anvil/protocol/crews'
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

function lensLabel(lens: string): string {
  return REVIEW_LENS_LABEL[lens as ReviewLens] ?? lens
}

function latest<T>(results: CrewResult[], kind: CrewResult['kind'], workerId?: string): T | undefined {
  return [...results].reverse().find((result) => result.kind === kind && (workerId === undefined || result.workerId === workerId))?.payload as T | undefined
}

function Findings({ findings }: { findings: CrewVerdict['findings'] }): JSX.Element {
  return (
    <ul className="mt-1 space-y-1">
      {findings.map((finding, index) => (
        <li key={index} className="whitespace-pre-wrap">
          <span className={cn('font-mono uppercase', finding.severity === 'high' ? 'text-danger' : finding.severity === 'medium' ? 'text-warn' : 'text-dim')}>{finding.severity}</span>
          {finding.file && <span className="font-mono text-fg"> {finding.file}{finding.line ? `:${finding.line}` : ''}</span>}
          {' '}{finding.body}
        </li>
      ))}
    </ul>
  )
}

function WorkerBadge({ worker, results }: { worker: CrewWorker; results: CrewResult[] }): JSX.Element | null {
  const verdict = latest<CrewVerdict>(results, 'verdict', worker.id)
  if (verdict) return <span className={cn('shrink-0 px-1.5 font-mono text-[11px] uppercase', verdict.verdict === 'pass' ? 'bg-ok-tint text-ok-text' : 'bg-danger-tint text-danger-text')}>{verdict.verdict}</span>
  const findings = latest<CrewFindingSet>(results, 'finding', worker.id)
  if (findings) {
    const blocking = findings.findings.filter((finding) => finding.severity !== 'low').length
    return <span className={cn('shrink-0 px-1.5 font-mono text-[11px]', blocking ? 'bg-danger-tint text-danger-text' : 'bg-ok-tint text-ok-text')}>{findings.findings.length} found</span>
  }
  const score = latest<CrewScore>(results, 'score', worker.id)
  if (score) return <span className={cn('shrink-0 px-1.5 font-mono text-[11px] uppercase', score.winner ? 'bg-ok-tint text-ok-text' : 'text-dim')}>{score.winner ? 'kept' : score.checkPassed === false ? 'checks failed' : score.changed ? 'scored' : 'no change'}</span>
  const proposal = latest<CrewProposal>(results, 'proposal', worker.id)
  if (proposal) return <span className="shrink-0 px-1.5 font-mono text-[11px] text-dim">{proposal.synthesis ? 'plan' : proposal.label ? `proposal ${proposal.label}` : 'proposal'}</span>
  if (latest<CrewVote>(results, 'vote', worker.id)) return <span className="shrink-0 px-1.5 font-mono text-[11px] text-dim">voted</span>
  return null
}

function WorkerRow({ worker, results, selected, onSelect, onFilterOutput }: {
  worker: CrewWorker
  results: CrewResult[]
  selected: boolean
  onSelect: () => void
  onFilterOutput?: (workerId: string) => void
}): JSX.Element {
  const model = useCrewModelName(worker)
  const verdict = latest<CrewVerdict>(results, 'verdict', worker.id)
  const findings = latest<CrewFindingSet>(results, 'finding', worker.id)
  const proposal = latest<CrewProposal>(results, 'proposal', worker.id)
  const vote = latest<CrewVote>(results, 'vote', worker.id)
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
        <WorkerBadge worker={worker} results={results} />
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
        {verdict && <div>
          <p className={SECTION}>Verdict · {verdict.verdict}</p>
          <p className="mt-1 whitespace-pre-wrap text-fg">{verdict.summary}</p>
          {verdict.findings.length > 0 && <Findings findings={verdict.findings} />}
        </div>}
        {findings && <div>
          <p className={SECTION}>{lensLabel(findings.lens)} review</p>
          <p className="mt-1 whitespace-pre-wrap text-fg">{findings.summary}</p>
          {findings.findings.length > 0 && <Findings findings={findings.findings} />}
        </div>}
        {proposal && <div>
          <p className={SECTION}>{proposal.synthesis ? 'Plan for the builder' : `Proposal${proposal.label ? ` ${proposal.label}` : ''}`}</p>
          <p className="mt-1 font-medium text-fg">{proposal.title}</p>
          <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap">{proposal.body}</p>
        </div>}
        {vote && <div>
          <p className={SECTION}>Ranking</p>
          <p className="mt-1 font-mono text-fg">{vote.ranking.join(' > ')}</p>
          <p className="mt-1 whitespace-pre-wrap">{vote.rationale}</p>
        </div>}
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
          {item.body && <details className="mt-0.5 text-xs text-dim">
            <summary className="cursor-pointer select-none">Details</summary>
            <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words">{item.body}</p>
          </details>}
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

function PatternSwitch({ taskId, current, label }: { taskId: string; current: CrewPattern; label: string }): JSX.Element {
  const [pattern, setPattern] = useState<CrewPattern>(current)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => {
      event.preventDefault()
      setBusy(true)
      setError(null)
      window.anvil.crews.choose({ taskId, pattern }).catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure))).finally(() => setBusy(false))
    }}>
      <select aria-label="Crew pattern" value={pattern} onChange={(event) => setPattern(event.target.value as CrewPattern)} className={cn(field.control, 'px-2 py-1 text-xs')}>
        {AVAILABLE_CREW_PATTERNS.map((value) => <option key={value} value={value}>{CREW_PATTERN_LABEL[value]}</option>)}
      </select>
      <button type="submit" disabled={busy} className={cn(btn.ghost, 'px-2.5 py-1 text-xs')}>{busy ? 'Starting…' : label}</button>
      {error && <p role="alert" className="w-full text-xs text-danger">{error}</p>}
    </form>
  )
}

function TriageCard({ snapshot }: { snapshot: CrewSnapshot }): JSX.Element | null {
  const { crew, results } = snapshot
  const triage = latest<CrewTriage>(results, 'triage')
  const stopped = crew.status === 'complete' || crew.status === 'blocked' || crew.status === 'cancelled'
  if (!triage && !stopped) return null
  return (
    <div className="mb-3 border border-line bg-raised p-3 text-xs">
      {triage && <>
        <p className={SECTION}>Triage</p>
        <p className="mt-1 text-[13px]">
          <span className="font-mono">{triage.complexity}</span> → <span className="font-medium">{CREW_PATTERN_LABEL[triage.pattern]}</span>
          {triage.reviewers && <span className="text-dim"> + reviewers</span>}
        </p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-dim">{triage.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        {triage.adjusted && <p className="mt-1 text-warn">{triage.adjusted}</p>}
      </>}
      {crew.stage === 'Confirm' && triage && <PatternSwitch taskId={crew.taskId} current={triage.pattern} label="Start this pattern" />}
      {stopped && <>
        <p className={cn(SECTION, triage && 'mt-3')}>Try another pattern</p>
        <p className="mt-1 text-dim">Runs on the current work in this task's worktree.</p>
        <PatternSwitch taskId={crew.taskId} current={crew.pattern} label="Switch" />
      </>}
    </div>
  )
}

function CandidateScores({ snapshot }: { snapshot: CrewSnapshot }): JSX.Element | null {
  const { crew, workers, results } = snapshot
  const scores = results.filter((result) => result.kind === 'score' && result.workerId && result.round === Math.max(...results.filter((entry) => entry.kind === 'score' && entry.workerId).map((entry) => entry.round)))
  const [error, setError] = useState<string | null>(null)
  if (!scores.length) return null
  const running = crew.status === 'running'
  return (
    <div className="mb-3 border border-line bg-raised text-xs">
      <p className={cn(SECTION, 'px-3 pt-2')}>Candidates</p>
      <table className="mt-1 w-full">
        <tbody>
          {scores.map((result) => {
            const score = result.payload as CrewScore
            const worker = workers.find((entry) => entry.id === result.workerId)
            return (
              <tr key={result.id} className="border-t border-line">
                <td className="px-3 py-1.5">{worker?.label.replace(/ · round \d+$/, '') ?? 'Candidate'}{score.winner && <span className="ml-1.5 bg-ok-tint px-1 font-mono text-[10px] uppercase text-ok-text">kept</span>}</td>
                <td className="px-2 py-1.5 font-mono">{score.checkPassed === undefined ? '—' : score.checkPassed ? 'checks ✓' : 'checks ✗'}{score.evalPassed !== undefined && (score.evalPassed ? ' · eval ✓' : ' · eval ✗')}</td>
                <td className="px-2 py-1.5 font-mono tabular-nums text-dim">{score.changed ? `+${score.additions} −${score.deletions}` : 'no change'}</td>
                <td className="px-3 py-1.5 text-right">
                  {!score.winner && score.changed && !running && (
                    <button type="button" className={btn.text} onClick={() => {
                      setError(null)
                      window.anvil.crews.pick({ taskId: crew.taskId, workerId: score.workerId }).catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)))
                    }}>Keep this</button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {error && <p role="alert" className="px-3 pb-2 text-danger">{error}</p>}
    </div>
  )
}

function CouncilTally({ snapshot }: { snapshot: CrewSnapshot }): JSX.Element | null {
  const tally = latest<{ tally: { label: string; points: number }[]; votes: number }>(snapshot.results.filter((result) => !result.workerId), 'score')
  if (!tally?.tally?.length) return null
  const proposals = snapshot.results.filter((result) => result.kind === 'proposal' && (result.payload as CrewProposal).label)
  return (
    <div className="mb-3 border border-line bg-raised p-3 text-xs">
      <p className={SECTION}>Council vote · {tally.votes} juror{tally.votes === 1 ? '' : 's'}</p>
      <ol className="mt-1 space-y-0.5">
        {tally.tally.map((entry) => {
          const proposal = proposals.find((result) => (result.payload as CrewProposal).label === entry.label)
          const author = snapshot.workers.find((worker) => worker.id === proposal?.workerId)
          return <li key={entry.label} className="flex gap-2">
            <span className="w-4 font-mono">{entry.label}</span>
            <span className="min-w-0 flex-1 truncate">{(proposal?.payload as CrewProposal | undefined)?.title}</span>
            <span className="text-dim">{author?.label.replace(/ · round \d+$/, '')}</span>
            <span className="w-10 text-right font-mono tabular-nums">{entry.points} pt</span>
          </li>
        })}
      </ol>
    </div>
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
  const { crew, workers, messages, items, results } = snapshot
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
            <span className="ml-auto normal-case tracking-normal text-faint">{crew.workflow.auto ? 'Auto' : CREW_PATTERN_LABEL[crew.pattern]}</span>
          </h2>
          <TriageCard snapshot={snapshot} />
          <CandidateScores snapshot={snapshot} />
          <CouncilTally snapshot={snapshot} />
          <ul className="mt-2 border border-line bg-raised">
            {workers.map((worker) => <WorkerRow key={worker.id} worker={worker} results={results} selected={selectedWorker === worker.id}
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
