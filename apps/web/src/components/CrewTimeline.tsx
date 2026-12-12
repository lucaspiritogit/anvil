import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import {
  REVIEW_LENS_LABEL, crewIssues,
  type CrewFindingSet, type CrewProposal, type CrewResult, type CrewScore, type CrewSnapshot, type CrewVerdict, type CrewVote, type CrewWorker,
  type CrewWorkerStatus, type ReviewLens
} from '@anvil/protocol/crews'
import type { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { Task } from '@anvil/protocol/types'
import { btn, cn } from '../ui'
import { formatCost, formatDurationMs, formatTokens } from '../format'
import { StatusGlyph, type StatusGlyphName } from './StatusGlyph'
import { CrewWorkerLogo, useCrewModelName } from './CrewWorkerChip'
import { TaskOutput } from './TaskOutput'

export const WORKER_GLYPH: Record<CrewWorkerStatus, StatusGlyphName> = {
  queued: 'queued', running: 'running', succeeded: 'done', failed: 'failed', cancelled: 'cancelled', blocked: 'warn'
}
export const WORKER_TONE: Record<CrewWorkerStatus, string> = {
  queued: 'text-dim', running: 'text-run', succeeded: 'text-ok', failed: 'text-danger', cancelled: 'text-dim', blocked: 'text-warn'
}
export const WORKER_WORD: Record<CrewWorkerStatus, string> = {
  queued: 'queued', running: 'working', succeeded: 'done', failed: 'failed', cancelled: 'stopped', blocked: 'blocked'
}
export const CAP = 'font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-dim'
export const TAG = 'shrink-0 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.08em]'
export const CARD = 'border border-line bg-raised'
export const SMALL = cn(btn.ghost, 'bg-transparent px-2.5 py-1 text-xs')
export const BLK = 'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border px-3 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed'
export const BLK_DEFAULT = cn(BLK, 'border-line-strong bg-canvas text-fg enabled:hover:bg-hover disabled:text-dim')
export const BLK_PRIMARY = cn(BLK, 'border-accent bg-accent text-canvas enabled:hover:brightness-110 disabled:border-line-strong disabled:bg-canvas disabled:text-dim')
export const BLK_GHOST = cn(BLK, 'border-transparent bg-transparent text-dim enabled:hover:bg-hover enabled:hover:text-fg disabled:text-faint')
export const DOT_EMBER = 'bg-[radial-gradient(rgb(255_106_31/.55)_.7px,transparent_.9px)] bg-[length:4px_4px]'
const DOT_LINE = { background: 'radial-gradient(var(--color-line-strong) .7px, transparent .9px) 0 0/4px 4px' }

export function SectionHead({ title, count, children }: { title: string; count?: number; children?: ReactNode }): JSX.Element {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2.5">
      <h3 className="flex items-baseline gap-2.5 font-mono text-[11px] font-semibold uppercase leading-4 tracking-[0.14em] text-soft">
        {title}{count !== undefined && <span className="font-normal text-dim">{count}</span>}
      </h3>
      <span aria-hidden="true" className="h-2 min-w-6 flex-1" style={DOT_LINE} />
      {children}
    </div>
  )
}

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds % 3600 / 60)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`
}

const BAR_COLOR = {
  done: 'var(--color-ok)',
  running: 'var(--color-run)',
  failed: 'var(--color-danger)',
  stopped: 'var(--color-line-strong)'
}
const SQUARE: Record<CrewWorkerStatus, string> = {
  queued: 'bg-line-strong', running: 'bg-run', succeeded: 'bg-ok', failed: 'bg-danger', cancelled: 'bg-line-strong', blocked: 'bg-warn'
}
const LABEL_WIDTH = 224
const TICK_STEPS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000, 14_400_000, 28_800_000, 86_400_000]
const ROW = 'grid grid-cols-[224px_minmax(0,1fr)]'

export function shortLabel(worker: CrewWorker): string {
  return worker.label.replace(/ · round \d+$/, '')
}

export function latest<T>(results: CrewResult[], kind: CrewResult['kind'], workerId?: string): T | undefined {
  return [...results].reverse().find((result) => result.kind === kind && (workerId === undefined || result.workerId === workerId))?.payload as T | undefined
}

export function WorkerBadge({ worker, results }: { worker: CrewWorker; results: CrewResult[] }): JSX.Element {
  const verdict = latest<CrewVerdict>(results, 'verdict', worker.id)
  if (verdict) return <span className={cn(TAG, verdict.verdict === 'pass' ? 'bg-ok-tint text-ok-text' : 'bg-danger-tint text-danger-text')}>{verdict.verdict}</span>
  const findings = latest<CrewFindingSet>(results, 'finding', worker.id)
  if (findings) return <span className={cn(TAG, findings.findings.length ? 'bg-warn-tint text-warn-text' : 'bg-ok-tint text-ok-text')}>{findings.findings.length ? `${findings.findings.length} found` : 'clean'}</span>
  const score = latest<CrewScore>(results, 'score', worker.id)
  if (score) return <span className={cn(TAG, score.winner ? 'bg-ember-800 text-ember-300' : 'bg-hover text-soft')}>{score.winner ? 'kept' : score.checkPassed === false ? 'checks failed' : score.changed ? 'scored' : 'no change'}</span>
  const proposal = latest<CrewProposal>(results, 'proposal', worker.id)
  if (proposal) return <span className={cn(TAG, 'bg-hover text-soft')}>{proposal.synthesis ? 'plan' : proposal.label ? `proposal ${proposal.label}` : 'proposal'}</span>
  if (latest<CrewVote>(results, 'vote', worker.id)) return <span className={cn(TAG, 'bg-hover text-soft')}>voted</span>
  return <span className={cn(TAG, 'bg-hover', WORKER_TONE[worker.status])}>{WORKER_WORD[worker.status]}</span>
}

interface Span { start: number; end: number }
interface Turn extends Span { tone: keyof typeof BAR_COLOR; label: string; short: string }
interface Scale { total: number; compressed: boolean; map: (time: number) => number; breaks: { at: number; idle: number }[] }

function workerTurns(worker: CrewWorker, now: number): Turn[] {
  const recorded = worker.turns?.length ? worker.turns : worker.startedAt ? [{ startedAt: worker.startedAt, endedAt: worker.endedAt }] : []
  return recorded.map((turn, index) => {
    const last = index === recorded.length - 1
    const open = turn.endedAt === undefined && last && worker.status === 'running'
    const end = turn.endedAt ?? (open ? now : worker.endedAt ?? turn.startedAt)
    const tone = open ? 'running' : !last || worker.status === 'succeeded' ? 'done' : worker.status === 'failed' ? 'failed' : worker.status === 'running' ? 'done' : 'stopped'
    const duration = formatDurationMs(Math.max(0, end - turn.startedAt))
    const short = clock(end - turn.startedAt)
    return {
      start: turn.startedAt, end, tone,
      label: open ? `Working · ${duration}` : last && tone !== 'done' ? `${WORKER_WORD[worker.status]} · ${duration}` : duration,
      short: last && tone !== 'done' && !open ? `${WORKER_WORD[worker.status]} · ${short}` : short
    }
  })
}

function waits(snapshot: CrewSnapshot, workerId: string, now: number): (Span & { open: boolean })[] {
  return snapshot.items.flatMap((item): (Span & { open: boolean })[] => {
    if (item.workerId !== workerId) return []
    if (item.kind === 'question') return [{ start: item.createdAt, end: now, open: true }]
    return item.kind === 'answer' && item.reply !== undefined && item.resolvedAt ? [{ start: item.createdAt, end: item.resolvedAt, open: false }] : []
  })
}

/** Maps time to a position, shortening long stretches where no agent ran so a later follow-up does not flatten the rest. */
function buildScale(spans: Span[], tailTo?: number): Scale {
  const merged: Span[] = []
  for (const span of spans.filter((entry) => entry.end > entry.start).sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1)
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end)
    else merged.push({ ...span })
  }
  if (!merged.length) return { total: 1, compressed: false, map: () => 0, breaks: [] }
  const busy = merged.reduce((sum, span) => sum + span.end - span.start, 0)
  const cap = Math.max(60_000, busy * 0.25)
  const breaks: Scale['breaks'] = []
  const segments = merged.map((span) => ({ ...span, offset: 0 }))
  let cursor = 0
  segments.forEach((segment, index) => {
    segment.offset = cursor
    cursor += segment.end - segment.start
    const next = segments[index + 1]
    if (!next) return
    const gap = next.start - segment.end
    if (gap > cap) breaks.push({ at: cursor + cap / 2, idle: gap })
    cursor += Math.min(gap, cap)
  })
  if (tailTo !== undefined) cursor += Math.max(0, Math.min(tailTo - segments.at(-1)!.end, cap))
  const map = (time: number): number => {
    let position = 0
    for (const segment of segments) {
      if (time <= segment.start) return position
      if (time <= segment.end) return segment.offset + time - segment.start
      position = segment.offset + segment.end - segment.start + Math.min(time - segment.end, cap)
    }
    return Math.min(position, cursor)
  }
  return { total: cursor, compressed: breaks.length > 0, map, breaks }
}

function tickLabel(ms: number): string {
  if (ms === 0) return '0'
  if (ms < 60_000) return `${ms / 1000}s`
  if (ms < 3_600_000) return `${ms / 60_000}m`
  return `${Math.floor(ms / 3_600_000)}h${ms % 3_600_000 ? ` ${(ms % 3_600_000) / 60_000}m` : ''}`
}

function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [ticking])
  return now
}

function Bar({ color, left, width, label, title, faded, dashed }: {
  color: string
  left: number
  width: number
  label?: string
  title: string
  faded?: boolean
  dashed?: boolean
}): JSX.Element {
  if (dashed) {
    return <span title={title} className="absolute inset-y-2 right-0 flex items-center border border-dashed border-line-strong px-1.5 font-mono text-[11px] text-dim" style={{ left: `${left}%` }}>{label}</span>
  }
  return (
    <span title={title} className="absolute inset-y-2 flex min-w-1.5 items-center overflow-hidden whitespace-nowrap"
      style={{
        left: `${left}%`, width: `${width}%`, opacity: faded ? 0.55 : 1,
        background: `linear-gradient(90deg, ${color} calc(100% - 36px), transparent 0), conic-gradient(${color} 25%, transparent 0) right top/4px 4px`
      }}>
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-6 w-3" style={{ background: `conic-gradient(transparent 25%, ${color} 0 75%, transparent 0) 0 0/4px 4px` }} />
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 w-3" style={{ background: `conic-gradient(transparent 50%, ${color} 0 75%, transparent 0) 0 0/4px 4px` }} />
      {label && <span className="relative z-[1] ml-1.5 font-mono text-[11px] font-bold leading-[14px] text-[#0a0a0a]">{label}</span>}
    </span>
  )
}

function Track({ ticks, children, dashed }: { ticks: number[]; children: ReactNode; dashed?: boolean }): JSX.Element {
  return (
    <div className={cn('relative h-[34px] min-w-0 overflow-hidden bg-void', dashed && 'border border-dashed border-line')}>
      {ticks.map((left) => <span key={left} aria-hidden="true" className="absolute inset-y-0 w-px bg-line" style={{ left: `${left}%` }} />)}
      {children}
    </div>
  )
}

function TimelineRow({ worker, snapshot, scale, width, now, ticks, issueCount, onOpen }: {
  worker: CrewWorker
  snapshot: CrewSnapshot
  scale: Scale
  width: number
  now: number
  ticks: number[]
  issueCount: number
  onOpen: () => void
}): JSX.Element {
  const model = useCrewModelName(worker)
  const at = (time: number): number => scale.map(time) / scale.total * width
  const turns = workerTurns(worker, now)
  const pauses = waits(snapshot, worker.id, now)
  const waiting = pauses.some((pause) => pause.open)
  return (
    <li className={ROW}>
      <button type="button" onClick={onOpen} aria-haspopup="dialog" title={`Open ${worker.label}'s output`}
        className="group flex h-[34px] min-w-0 items-center gap-2 pr-3 text-left font-mono text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        <span aria-hidden="true" className={cn('size-2.5 shrink-0', waiting ? 'bg-warn' : SQUARE[worker.status])} />
        <span className="shrink-0 text-soft"><CrewWorkerLogo worker={worker} size={14} /></span>
        <span className="flex min-w-0 flex-1 flex-col gap-px leading-tight">
          <span className="truncate font-semibold group-hover:text-accent">{shortLabel(worker)}</span>
          <span className="truncate text-[11px] text-dim">{model}</span>
        </span>
        <span className="sr-only">{waiting ? 'waiting on you' : WORKER_WORD[worker.status]}</span>
        {waiting ? <span className="shrink-0 text-warn">wait</span>
          : issueCount > 0 && <span className="shrink-0 text-warn" title={`${issueCount} issue${issueCount === 1 ? '' : 's'}`}>{issueCount}</span>}
      </button>
      <Track ticks={ticks}>
        {turns.map((turn) => {
          const span = Math.max(0, at(turn.end) - at(turn.start))
          return <Bar key={turn.start} color={BAR_COLOR[turn.tone]} left={at(turn.start)} width={span} title={turn.label} label={span >= 4 ? turn.short : undefined} />
        })}
        {pauses.map((pause) => {
          const span = Math.max(0, at(pause.end) - at(pause.start))
          const duration = pause.end - pause.start
          return <Bar key={pause.start} color="var(--color-accent)" left={at(pause.start)} width={span} faded={!pause.open}
            title={`${pause.open ? 'Waiting on you' : 'Waited on you'} · ${formatDurationMs(Math.max(0, duration))}`} label={span >= 4 ? `you · ${clock(duration)}` : undefined} />
        })}
        {worker.status === 'queued' && <Bar dashed color="" left={width} width={0} title="Queued" label="Queued" />}
      </Track>
    </li>
  )
}

/** Every agent as a row and time left to right: who ran when, what ran in parallel, and what waited on the human. */
export function CrewTimeline({ snapshot, upcoming, onOpen }: {
  snapshot: CrewSnapshot
  upcoming: { label: string; detail: string }[]
  onOpen: (workerId: string) => void
}): JSX.Element {
  const { crew, workers } = snapshot
  const running = crew.status === 'running'
  const now = useNow(running || snapshot.items.some((item) => item.kind === 'question' && item.workerId))
  const spans = workers.flatMap((worker) => workerTurns(worker, now))
  const waiting = snapshot.items.some((item) => item.kind === 'question' && item.workerId)
  const scale = buildScale(spans, waiting ? now : undefined)
  const reserve = upcoming.length > 0 || workers.some((worker) => worker.status === 'queued')
  const width = reserve ? 88 : 100
  const step = TICK_STEPS.find((candidate) => scale.total / candidate <= 6) ?? TICK_STEPS.at(-1)!
  const ticks = scale.compressed ? [] : Array.from({ length: Math.floor(scale.total / step) + 1 }, (_, index) => index * step).filter((tick) => tick <= scale.total * 0.94 || !running)
  const lines = ticks.filter((tick) => tick > 0).map((tick) => tick / scale.total * width)
  const nowAt = scale.map(now) / scale.total * width
  const live = running && spans.length > 0
  const issues = crewIssues(snapshot.results).filter((issue) => issue.state === 'open')
  const column = (fraction: number): string => `calc(${LABEL_WIDTH}px + (100% - ${LABEL_WIDTH}px) * ${fraction})`
  return (
    <section aria-label="Agents" className="shrink-0">
      <SectionHead title="Agents" count={workers.length} />
      <div className="overflow-x-auto">
        <div className="relative flex min-w-[560px] flex-col gap-1">
          <div className={ROW}>
            <span />
            <div className="relative h-4 font-mono text-[11px] leading-4 text-dim">
              {ticks.map((tick) => <span key={tick} className="absolute" style={{ left: `${tick / scale.total * width}%` }}>{tickLabel(tick)}</span>)}
              {scale.breaks.map((gap) => <span key={gap.at} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${gap.at / scale.total * width}%` }}>
                idle {formatDurationMs(gap.idle)}
              </span>)}
              {live && <span className="absolute -translate-x-1/2 whitespace-nowrap bg-canvas px-1 text-ember-300" style={{ left: `${nowAt}%` }}>now</span>}
            </div>
          </div>
          <ul className="flex flex-col gap-1">
            {workers.map((worker) => <TimelineRow key={worker.id} worker={worker} snapshot={snapshot} scale={scale} width={width} now={now} ticks={lines}
              issueCount={issues.filter((issue) => issue.workerIds.includes(worker.id)).length} onOpen={() => onOpen(worker.id)} />)}
            {upcoming.map((step) => (
              <li key={step.label} className={ROW}>
                <span className="flex h-[34px] min-w-0 flex-col justify-center gap-px pl-[18px] pr-3 font-mono text-xs leading-tight">
                  <span className="truncate font-semibold text-soft">{step.label}</span>
                  <span className="truncate text-[11px] text-dim">{step.detail}</span>
                </span>
                <Track ticks={[]} dashed><Bar dashed color="" left={width} width={0} title={step.detail} label="Queued" /></Track>
              </li>
            ))}
            {workers.length === 0 && upcoming.length === 0 && <li className="py-2 font-mono text-xs text-dim">No agents started yet.</li>}
          </ul>
          {scale.breaks.map((gap) => (
            <div key={gap.at} aria-hidden="true" className="pointer-events-none absolute bottom-0 top-5 border-l border-dashed border-line-strong"
              style={{ left: column(gap.at / scale.total * width / 100) }} />
          ))}
          {live && <div aria-hidden="true" className="pointer-events-none absolute bottom-0 top-5 w-px bg-ember-400" style={{ left: column(nowAt / 100) }} />}
        </div>
      </div>
    </section>
  )
}

/** One agent's session in a dialog: its output, with its brief and results a click away. */
export function CrewWorkerModal({ task, presentation, snapshot, workerId, issueCount, onSelect, onShowIssues, onOpenChanges, onClose }: {
  task: Task
  presentation: ReturnType<typeof taskIssuePresentation>
  snapshot: CrewSnapshot
  workerId: string
  issueCount: number
  onSelect: (workerId: string) => void
  onShowIssues: () => void
  onOpenChanges?: () => void
  onClose: () => void
}): JSX.Element | null {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const previousFocus = useRef(document.activeElement)
  const [briefOpen, setBriefOpen] = useState(false)
  const index = snapshot.workers.findIndex((entry) => entry.id === workerId)
  const worker = snapshot.workers[index] as CrewWorker | undefined
  const model = useCrewModelName(worker ?? { agentId: '' })
  const now = useNow(worker?.status === 'running')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    return () => {
      dialog.close()
      const element = previousFocus.current
      if (element instanceof HTMLElement && element.isConnected) element.focus()
    }
  }, [])

  if (!worker) return null
  const { results } = snapshot
  const { assignment } = worker
  const verdict = latest<CrewVerdict>(results, 'verdict', worker.id)
  const findings = latest<CrewFindingSet>(results, 'finding', worker.id)
  const proposal = latest<CrewProposal>(results, 'proposal', worker.id)
  const vote = latest<CrewVote>(results, 'vote', worker.id)
  const hasBrief = Boolean(assignment.quotes.length || assignment.summary || assignment.scope?.length || verdict || findings || proposal || vote)
  const worked = workerTurns(worker, now).reduce((sum, turn) => sum + Math.max(0, turn.end - turn.start), 0)
  const previous = snapshot.workers[index - 1]
  const next = snapshot.workers[index + 1]
  return (
    <dialog ref={dialogRef} aria-labelledby="crew-worker-title"
      className="m-auto h-[min(880px,90vh)] w-[min(1180px,94vw)] flex-col border border-line-strong bg-canvas p-0 text-fg backdrop:bg-black/60 open:flex"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-raised px-5 py-3">
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1">
          <h2 id="crew-worker-title" className="flex min-w-0 items-center gap-2 text-base font-semibold">
            <StatusGlyph glyph={WORKER_GLYPH[worker.status]} className={WORKER_TONE[worker.status]} />
            <CrewWorkerLogo worker={worker} />
            <span className="min-w-0 truncate">{worker.label}</span>
            <WorkerBadge worker={worker} results={results} />
          </h2>
          <p className="truncate font-mono text-xs text-dim">
            {model}{worked > 0 && ` · ${formatDurationMs(worked)}`} · {formatTokens(worker.totalTokens)}{worker.costUsd !== null && ` · ${formatCost(worker.costUsd)}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {issueCount > 0 && <button type="button" className={SMALL} onClick={onShowIssues}>Show its {issueCount} issue{issueCount === 1 ? '' : 's'}</button>}
          {hasBrief && <button type="button" className={SMALL} aria-expanded={briefOpen} onClick={() => setBriefOpen(!briefOpen)}>{briefOpen ? 'Hide brief' : 'Brief'}</button>}
          <button type="button" className={SMALL} disabled={!previous} onClick={() => previous && onSelect(previous.id)}>Previous agent</button>
          <button type="button" className={SMALL} disabled={!next} onClick={() => next && onSelect(next.id)}>Next agent</button>
          <button type="button" className={SMALL} onClick={onClose}>Close</button>
        </div>
        {worker.error && <p role="alert" className="w-full break-words text-xs text-danger">{worker.error}</p>}
      </header>
      {briefOpen && <div className="max-h-[38%] shrink-0 space-y-3 overflow-y-auto border-b border-line px-5 py-3 text-xs text-dim">
        {assignment.quotes.length > 0 && <div>
          <p className={CAP}>Quoted from your request</p>
          {assignment.quotes.map((quote) => <p key={quote} className="mt-1 whitespace-pre-wrap border border-line bg-raised px-2 py-1 font-mono text-fg">{quote}</p>)}
        </div>}
        {assignment.summary && <div>
          <p className={CAP}>Orchestrator summary · not your words</p>
          <p className="mt-1 whitespace-pre-wrap">{assignment.summary}</p>
        </div>}
        {assignment.scope?.length ? <p className="break-all font-mono">Scope: {assignment.scope.join(', ')}</p> : null}
        {verdict && <div>
          <p className={CAP}>Verdict · {verdict.verdict}</p>
          <p className="mt-1 whitespace-pre-wrap text-fg">{verdict.summary}</p>
        </div>}
        {findings && <div>
          <p className={CAP}>{REVIEW_LENS_LABEL[findings.lens as ReviewLens] ?? findings.lens} review</p>
          <p className="mt-1 whitespace-pre-wrap text-fg">{findings.summary}</p>
        </div>}
        {proposal && <div>
          <p className={CAP}>{proposal.synthesis ? 'Plan for the builder' : `Proposal${proposal.label ? ` ${proposal.label}` : ''}`}</p>
          <p className="mt-1 font-medium text-fg">{proposal.title}</p>
          <p className="mt-1 whitespace-pre-wrap">{proposal.body}</p>
        </div>}
        {vote && <div>
          <p className={CAP}>Ranking</p>
          <p className="mt-1 font-mono text-fg">{vote.ranking.join(' > ')}</p>
          <p className="mt-1 whitespace-pre-wrap">{vote.rationale}</p>
        </div>}
      </div>}
      <div className="flex min-h-0 flex-1">
        <TaskOutput key={worker.id} task={task} visible embedded presentation={presentation} onOpenChanges={onOpenChanges}
          crew={{ workers: snapshot.workers, workerId: worker.id, onChange: () => {} }} />
      </div>
    </dialog>
  )
}
