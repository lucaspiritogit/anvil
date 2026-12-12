import { useState, type JSX, type ReactNode } from 'react'
import {
  AVAILABLE_CREW_PATTERNS, CREW_PATTERN_LABEL, REVIEW_LENS_LABEL, crewIssues, crewTotals,
  type CrewFindingSet, type CrewIssue, type CrewItem, type CrewLanePlan, type CrewPattern, type CrewProposal, type CrewResult, type CrewScore,
  type CrewSnapshot, type CrewTriage, type CrewVerdict, type CrewVote, type CrewWorker, type CrewWorkerStatus, type ReviewLens
} from '@anvil/protocol/crews'
import { btn, cn, field } from '../ui'
import { formatCost, formatTokens } from '../format'
import { useStore } from '../state/store'
import { StatusGlyph, type StatusGlyphName } from './StatusGlyph'
import { CrewWorkerLogo, useCrewModelName } from './CrewWorkerChip'

const WORKER_GLYPH: Record<CrewWorkerStatus, StatusGlyphName> = {
  queued: 'queued', running: 'running', succeeded: 'done', failed: 'failed', cancelled: 'cancelled', blocked: 'warn'
}
const WORKER_TONE: Record<CrewWorkerStatus, string> = {
  queued: 'text-dim', running: 'text-run', succeeded: 'text-ok', failed: 'text-danger', cancelled: 'text-faint', blocked: 'text-warn'
}
const WORKER_WORD: Record<CrewWorkerStatus, string> = {
  queued: 'queued', running: 'working', succeeded: 'done', failed: 'failed', cancelled: 'stopped', blocked: 'blocked'
}
const SEVERITY: Record<CrewIssue['severity'], { label: string; tone: string }> = {
  high: { label: 'High', tone: 'bg-danger-tint text-danger-text' },
  medium: { label: 'Medium', tone: 'bg-warn-tint text-warn-text' },
  low: { label: 'Low', tone: 'bg-hover text-soft' }
}
const PATTERN_HELP: Record<CrewPattern, { what: string; crew: string }> = {
  single: { what: 'One agent does the whole task. Best for small, low-risk changes.', crew: '1 builder' },
  'builder-verifier': { what: 'One agent builds, then a fresh agent checks the result against your request.', crew: '1 builder · verifiers' },
  lanes: { what: 'The task is split into parts that agents build side by side, then merged.', crew: '1 planner · lane builders' },
  'best-of-n': { what: 'Several agents build the same task separately. The best result is kept.', crew: '2 or more builders' },
  council: { what: 'Agents propose plans and vote. The winning plan goes to one builder.', crew: 'proposers · jurors · 1 builder' },
  'super-team': { what: 'A council plans, a builder builds, verifiers and reviewers check. For large tasks.', crew: 'council · builder · verifiers · reviewers' }
}
const RUNNING_HEADLINE: Record<string, string> = {
  Preparing: 'Setting up the worktree', Setup: 'Installing dependencies', Starting: 'Starting the crew', Triage: 'Sizing up the task',
  Proposals: 'The council is writing proposals', Vote: 'The council is voting', Synthesis: 'Writing the plan for the builder',
  Plan: 'Splitting the task into lanes', Build: 'Building the change', Fix: 'The builder is fixing what the verifier found',
  'Follow-up': 'Working on your follow-up', Integrate: 'Merging the lanes', Verify: 'Verifying the change', Score: 'Scoring the candidates',
  Review: 'Reviewers are reading the change', 'Review fix': 'The builder is fixing the issues'
}
const STAGE_STEP: Record<string, StepId> = {
  Triage: 'triage', Confirm: 'triage', Proposals: 'plan', Vote: 'plan', Synthesis: 'plan', Plan: 'plan', Build: 'build', Fix: 'build',
  'Follow-up': 'build', Integrate: 'build', Verify: 'check', Score: 'check', Review: 'review', 'Review fix': 'review', Done: 'done'
}
const CAP = 'font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-dim'
const TAG = 'shrink-0 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.08em]'
const CARD = 'border border-line bg-raised'
const SMALL = cn(btn.ghost, 'bg-transparent px-2.5 py-1 text-xs')

type StepId = 'triage' | 'plan' | 'build' | 'check' | 'review' | 'done'
type StepState = 'done' | 'running' | 'needs' | 'stopped' | 'upcoming'
interface Step { id: StepId; label: string; state: StepState; title: string; detail: string }

const STEP_WORD: Record<StepState, string> = { done: 'done', running: 'working', needs: 'waiting on you', stopped: 'stopped', upcoming: 'next' }
const STEP_TONE: Record<StepState, string> = { done: 'text-ok-text', running: 'text-run-text', needs: 'text-ember-300', stopped: 'text-danger-text', upcoming: 'text-dim' }

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function shortLabel(worker: CrewWorker): string {
  return worker.label.replace(/ · round \d+$/, '')
}

function latest<T>(results: CrewResult[], kind: CrewResult['kind'], workerId?: string): T | undefined {
  return [...results].reverse().find((result) => result.kind === kind && (workerId === undefined || result.workerId === workerId))?.payload as T | undefined
}

function useAction(): { busy: boolean; error: string | null; run: (action: () => Promise<unknown>) => void } {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return {
    busy,
    error,
    run: (action) => {
      setBusy(true)
      setError(null)
      action().catch((caught: unknown) => setError(failure(caught))).finally(() => setBusy(false))
    }
  }
}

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

function workerSummary(workers: CrewWorker[]): string {
  const counts = new Map<string, number>()
  for (const worker of workers) counts.set(WORKER_WORD[worker.status], (counts.get(WORKER_WORD[worker.status]) ?? 0) + 1)
  return [...counts].map(([word, count]) => `${count} ${word}`).join(' · ')
}

function buildSteps(snapshot: CrewSnapshot, issues: CrewIssue[]): Step[] {
  const { crew, workers, results } = snapshot
  const has = (role: CrewWorker['role']): boolean => workers.some((worker) => worker.role === role)
  const triage = latest<CrewTriage>(results, 'triage')
  const ids: StepId[] = []
  if (crew.workflow.auto || triage) ids.push('triage')
  if (crew.pattern === 'lanes' || crew.pattern === 'council' || crew.pattern === 'super-team') ids.push('plan')
  ids.push('build')
  if (crew.pattern === 'builder-verifier' || crew.pattern === 'super-team' || crew.pattern === 'best-of-n' || has('verifier')) ids.push('check')
  if (crew.workflow.roles.reviewer?.length || has('reviewer')) ids.push('review')
  ids.push('done')

  const blocking = issues.filter((issue) => issue.state === 'open' && issue.severity !== 'low').length
  const complete = crew.status === 'complete'
  let current: StepId = STAGE_STEP[crew.stage] ?? ids[0]
  if (!ids.includes(current)) current = ids[0]
  let currentState: StepState = crew.status === 'running' ? (crew.stage === 'Confirm' ? 'needs' : 'running') : crew.status === 'waiting' ? 'needs' : 'stopped'
  if (complete) {
    current = blocking ? (ids.includes('review') ? 'review' : ids.includes('check') ? 'check' : 'build') : 'done'
    currentState = blocking ? 'needs' : 'done'
  }
  const index = ids.indexOf(current)
  const builders = workers.filter((worker) => worker.role === 'builder' || worker.role === 'lane' || worker.role === 'candidate')
  const verdicts = workers.filter((worker) => worker.role === 'verifier' && (worker.assignment.round ?? 0) === crew.round)
    .map((worker) => latest<CrewVerdict>(results, 'verdict', worker.id)).filter((verdict): verdict is CrewVerdict => Boolean(verdict))
  const scores = results.filter((result) => result.kind === 'score' && result.workerId)
  const reviewers = workers.filter((worker) => worker.role === 'reviewer')
  const reviewed = results.filter((result) => result.kind === 'finding').length > 0
  const lanes = latest<CrewLanePlan>(results, 'lane_plan')?.lanes?.length
  const proposals = results.filter((result) => result.kind === 'proposal' && !(result.payload as CrewProposal).synthesis).length
  const votes = results.filter((result) => result.kind === 'vote').length

  const describe: Record<StepId, () => { label: string; title: string; detail: string }> = {
    triage: () => ({
      label: 'Triage',
      title: triage ? `${triage.complexity[0].toUpperCase()}${triage.complexity.slice(1)} task` : 'Sizing up the task',
      detail: triage ? `Picked ${CREW_PATTERN_LABEL[triage.pattern].toLowerCase()}${triage.reviewers ? ' + reviewers' : ''}` : 'Choosing a pattern'
    }),
    plan: () => crew.pattern === 'lanes'
      ? { label: 'Plan', title: lanes ? plural(lanes, 'lane') : 'Splitting the task', detail: 'Parts that can be built side by side' }
      : { label: 'Council', title: proposals ? plural(proposals, 'proposal') : 'Writing proposals', detail: votes ? `${plural(votes, 'vote')} cast` : 'Votes come next' },
    build: () => ({
      label: 'Build',
      title: builders.length ? plural(builders.length, 'builder') : 'Not started',
      detail: builders.length ? workerSummary(builders) : 'Starts after the steps before it'
    }),
    check: () => crew.pattern === 'best-of-n'
      ? { label: 'Score', title: scores.length ? `${plural(scores.length, 'candidate')} scored` : 'Not scored yet', detail: 'Checks pick the one to keep' }
      : {
        label: 'Verify',
        title: !verdicts.length ? 'Not verified yet' : verdicts.some((verdict) => verdict.verdict === 'fail') ? 'Verifier found problems' : 'Verified',
        detail: verdicts.length ? `${verdicts.filter((verdict) => verdict.verdict === 'pass').length} pass · ${verdicts.filter((verdict) => verdict.verdict === 'fail').length} fail` : 'A fresh agent checks the work'
      },
    review: () => ({
      label: 'Review',
      title: crew.stage === 'Review fix' && crew.status === 'running' ? 'Fixing issues' : reviewers.length ? `${plural(new Set(reviewers.map((worker) => worker.lens)).size, 'reviewer')}${reviewed ? ' ran' : ''}` : 'Reviewers join at the end',
      detail: reviewed ? plural(issues.filter((issue) => issue.sources.some((source) => source !== 'Verifier')).length, 'finding') : 'Each looks for one kind of problem'
    }),
    done: () => ({
      label: 'Done',
      title: complete && !blocking ? 'Ready to ship' : 'Not yet',
      detail: complete && !blocking ? 'Review the diff, then ship' : blocking ? 'After issues are fixed or dismissed' : 'When every step before it is done'
    })
  }
  return ids.map((id, position) => ({
    id, ...describe[id](),
    state: position < index ? 'done' : position === index ? currentState : 'upcoming'
  }))
}

function Pipeline({ steps }: { steps: Step[] }): JSX.Element {
  return (
    <ol aria-label="Pipeline" className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2">
      {steps.map((step, index) => (
        <li key={step.id} aria-current={step.state === 'running' || step.state === 'needs' ? 'step' : undefined}
          className={cn('flex min-w-0 flex-col gap-1 border px-3.5 py-3',
            step.state === 'needs' ? 'border-accent bg-ember-950' : step.state === 'running' ? 'border-run/50 bg-run-tint' : step.state === 'upcoming' ? 'border-dashed border-line-strong' : CARD)}>
          <p className={cn(CAP, STEP_TONE[step.state])}>{index + 1} · {step.label} · {STEP_WORD[step.state]}</p>
          <p className={cn('truncate text-sm font-semibold', step.state === 'upcoming' && 'text-soft')}>{step.title}</p>
          <p className="truncate text-[13px] text-dim">{step.detail}</p>
        </li>
      ))}
    </ol>
  )
}

function RequestBar({ snapshot, quotes }: { snapshot: CrewSnapshot; quotes: string[] }): JSX.Element {
  const { crew, messages, workers } = snapshot
  const [open, setOpen] = useState(false)
  const shown = open || quotes.length > 0
  const byId = new Map(workers.map((worker) => [worker.id, worker]))
  return (
    <section aria-label="Your request" className={cn(CARD, 'flex items-start gap-4 px-4 py-3')}>
      <p className={cn(CAP, 'shrink-0 pt-0.5')}>Your request</p>
      <div className="min-w-0 flex-1">
        <p className={cn('font-mono text-[12.5px] leading-relaxed text-soft', shown ? 'whitespace-pre-wrap break-words' : 'truncate')}>
          {shown ? highlightQuotes(crew.userRequest, quotes) : crew.userRequest.replace(/\s+/g, ' ')}
        </p>
        {shown && messages.length > 0 && <ol className="mt-2 space-y-1.5 text-xs">
          {messages.map((message) => <li key={message.id} className="border-l-2 border-line-strong pl-2">
            <p className="whitespace-pre-wrap break-words font-mono">{message.text}</p>
            <p className="mt-0.5 text-[11px] text-dim">Follow-up {message.targets.length ? `to ${message.targets.map((id) => byId.get(id)?.label ?? 'worker').join(', ')}` : 'to every worker'}</p>
          </li>)}
        </ol>}
      </div>
      <button type="button" className={cn(SMALL, 'shrink-0')} aria-expanded={shown} onClick={() => setOpen(!open)}>
        {open ? 'Collapse' : messages.length ? `Show all · ${plural(messages.length, 'follow-up')}` : 'Show all'}
      </button>
    </section>
  )
}

function IssueCard({ issue, selected, selectable, onSelect, onResolve, onOpenChanges }: {
  issue: CrewIssue
  selected: boolean
  selectable: boolean
  onSelect: (selected: boolean) => void
  onResolve: (state: 'open' | 'dismissed') => Promise<void>
  onOpenChanges?: () => void
}): JSX.Element {
  const long = issue.body.length > 140 || issue.body.includes('\n')
  const [open, setOpen] = useState(false)
  const action = useAction()
  const severity = SEVERITY[issue.severity]
  const id = `crew-issue-${issue.key}`
  return (
    <li className={cn(CARD, 'flex flex-wrap items-start gap-3 px-4 py-3.5', issue.state !== 'open' && 'opacity-60', selected && issue.state === 'open' && 'border-ember-800')}>
      <input type="checkbox" id={id} className="mt-0.5 size-[18px] shrink-0 accent-accent" checked={selected && issue.state === 'open'}
        disabled={!selectable || issue.state !== 'open'} onChange={(event) => onSelect(event.target.checked)} />
      <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-1.5">
        <div className="flex items-start gap-2">
          <span className={cn(TAG, severity.tone)}>{severity.label}</span>
          {issue.state === 'sent' && <span className={cn(TAG, 'bg-run-tint text-run-text')}>Sent to builder</span>}
          {issue.state === 'dismissed' && <span className={cn(TAG, 'bg-hover text-soft')}>Dismissed</span>}
          <label htmlFor={id} className={cn('min-w-0 flex-1 break-words text-[14.5px] font-semibold', open ? 'whitespace-pre-wrap' : 'line-clamp-2')}>{issue.body}</label>
        </div>
        <p className="break-all font-mono text-xs text-dim">
          {issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''} · ` : ''}found by {issue.sources.join(' + ')}
        </p>
        {action.error && <p role="alert" className="text-xs text-danger">{action.error}</p>}
      </div>
      <div className="flex shrink-0 gap-1.5">
        {long && <button type="button" className={SMALL} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Less' : 'Details'}</button>}
        {issue.file && onOpenChanges && <button type="button" className={SMALL} onClick={onOpenChanges}>Open changes</button>}
        {issue.state !== 'sent' && <button type="button" className={SMALL} disabled={action.busy}
          onClick={() => action.run(() => onResolve(issue.state === 'dismissed' ? 'open' : 'dismissed'))}>{issue.state === 'dismissed' ? 'Restore' : 'Dismiss'}</button>}
      </div>
    </li>
  )
}

function QuestionCard({ item, worker, onAnswer }: { item: CrewItem; worker?: CrewWorker; onAnswer: (reply: string) => Promise<void> }): JSX.Element {
  const [reply, setReply] = useState('')
  const action = useAction()
  return (
    <li className="flex flex-col gap-2.5 border border-review/30 bg-review-tint px-4 py-3.5">
      <p className={cn(CAP, 'text-review-text')}>Question{worker ? ` from ${shortLabel(worker)}` : ''}</p>
      <p className="whitespace-pre-wrap break-words text-[14.5px] font-semibold">{item.title}</p>
      {item.body && <p className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-[13px] text-soft">{item.body}</p>}
      {item.workerId && <form className="flex flex-wrap gap-2" onSubmit={(event) => {
        event.preventDefault()
        if (!reply.trim() || action.busy) return
        action.run(() => onAnswer(reply).then(() => setReply('')))
      }}>
        <input value={reply} onChange={(event) => setReply(event.target.value)} aria-label={`Reply to: ${item.title}`}
          placeholder="Type a reply, sent word for word" className={cn(field.control, 'min-w-0 flex-[1_1_220px] px-2.5 py-1.5 text-[13px]')} />
        <button type="submit" className={cn(btn.ghost, 'px-3 py-1.5 text-[13px]')} disabled={!reply.trim() || action.busy}>{action.busy ? 'Sending…' : 'Reply'}</button>
      </form>}
      {action.error && <p role="alert" className="text-xs text-danger">{action.error}</p>}
    </li>
  )
}

function Candidates({ snapshot }: { snapshot: CrewSnapshot }): JSX.Element | null {
  const { crew, workers, results } = snapshot
  const all = results.filter((result) => result.kind === 'score' && result.workerId)
  const round = Math.max(...all.map((entry) => entry.round))
  const scores = all.filter((result) => result.round === round)
  const action = useAction()
  if (!scores.length) return null
  const stopped = crew.status !== 'running'
  const largest = Math.max(1, ...scores.map((result) => (result.payload as CrewScore).additions + (result.payload as CrewScore).deletions))
  return (
    <section aria-label="Candidates" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold">Candidates</h3>
        <p className="text-[13px] text-dim">Anvil keeps the smallest change that passes the checks. Keep another if you prefer it.</p>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-3">
        {scores.map((result) => {
          const score = result.payload as CrewScore
          const worker = workers.find((entry) => entry.id === result.workerId)
          const failed = score.checkPassed === false || score.evalPassed === false
          const check = (passed: boolean | undefined): ReactNode =>
            passed === undefined ? <span className="text-dim">Not run</span> : passed ? <span className="text-ok-text">Pass</span> : <span className="text-danger-text">Fail</span>
          return (
            <li key={result.id} className={cn('flex flex-col gap-3 border p-4', score.winner ? 'border-accent bg-ember-950' : CARD)}>
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-[15px] font-semibold">{worker ? shortLabel(worker) : 'Candidate'}</p>
                <span className={cn(TAG, score.winner ? 'bg-ember-800 text-ember-300' : failed ? 'bg-danger-tint text-danger-text' : score.changed ? 'bg-ok-tint text-ok-text' : 'bg-hover text-soft')}>
                  {score.winner ? 'Kept' : failed ? 'Failed' : score.changed ? 'Passed' : 'No change'}
                </span>
              </div>
              <dl className="flex flex-col gap-1.5 text-[13px]">
                <div className="flex justify-between gap-2"><dt className="text-dim">Project checks</dt><dd className="font-mono text-xs">{check(score.checkPassed)}</dd></div>
                {crew.workflow.evalCommand && <div className="flex justify-between gap-2"><dt className="text-dim">Your eval command</dt><dd className="font-mono text-xs">{check(score.evalPassed)}</dd></div>}
                <div className="flex justify-between gap-2">
                  <dt className="text-dim">Size of change</dt>
                  <dd className="font-mono text-xs tabular-nums text-soft">{score.changed ? `+${score.additions} −${score.deletions} · ${plural(score.filesChanged, 'file')}` : 'No change'}</dd>
                </div>
              </dl>
              <div aria-hidden="true" className="flex h-1.5 bg-hover">
                <div className="bg-ok" style={{ width: `${score.additions / largest * 100}%` }} />
                <div className="bg-danger" style={{ width: `${score.deletions / largest * 100}%` }} />
              </div>
              <button type="button" aria-pressed={Boolean(score.winner)} disabled={Boolean(score.winner) || !score.changed || !stopped || action.busy}
                className={cn(btn.ghost, 'mt-auto text-[13px] font-semibold', score.winner && 'disabled:bg-fg disabled:text-canvas')}
                onClick={() => action.run(() => window.anvil.crews.pick({ taskId: crew.taskId, workerId: score.workerId }))}>
                {score.winner ? 'Kept' : !score.changed ? 'Nothing to keep' : stopped ? 'Keep this one' : 'Wait for the crew'}
              </button>
            </li>
          )
        })}
      </ul>
      {action.error && <p role="alert" className="text-xs text-danger">{action.error}</p>}
    </section>
  )
}

function CouncilTally({ snapshot }: { snapshot: CrewSnapshot }): JSX.Element | null {
  const tally = latest<{ tally: { label: string; points: number }[]; votes: number }>(snapshot.results.filter((result) => !result.workerId), 'score')
  if (!tally?.tally?.length) return null
  const proposals = snapshot.results.filter((result) => result.kind === 'proposal' && (result.payload as CrewProposal).label)
  const top = Math.max(1, ...tally.tally.map((entry) => entry.points))
  return (
    <section aria-label="Council vote" className="flex flex-col gap-3">
      <h3 className="text-base font-semibold">Council vote <span className="font-normal text-dim">· {plural(tally.votes, 'juror')}</span></h3>
      <ol className={cn(CARD, 'divide-y divide-line')}>
        {tally.tally.map((entry, index) => {
          const proposal = proposals.find((result) => (result.payload as CrewProposal).label === entry.label)
          const author = snapshot.workers.find((worker) => worker.id === proposal?.workerId)
          return <li key={entry.label} className="flex flex-col gap-1.5 px-4 py-2.5">
            <div className="flex items-baseline gap-2 text-[13px]">
              <span className="font-mono text-dim">{entry.label}</span>
              <span className="min-w-0 flex-1 truncate font-medium">{(proposal?.payload as CrewProposal | undefined)?.title}</span>
              {index === 0 && <span className={cn(TAG, 'bg-ember-800 text-ember-300')}>Winner</span>}
              <span className="shrink-0 text-dim">{author ? shortLabel(author) : ''}</span>
              <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums">{entry.points} pt</span>
            </div>
            <div aria-hidden="true" className="h-1 bg-hover"><div className={index === 0 ? 'h-full bg-accent' : 'h-full bg-idle'} style={{ width: `${entry.points / top * 100}%` }} /></div>
          </li>
        })}
      </ol>
    </section>
  )
}

function WorkerBadge({ worker, results }: { worker: CrewWorker; results: CrewResult[] }): JSX.Element {
  const verdict = latest<CrewVerdict>(results, 'verdict', worker.id)
  if (verdict) return <span className={cn(TAG, verdict.verdict === 'pass' ? 'bg-ok-tint text-ok-text' : 'bg-danger-tint text-danger-text')}>{verdict.verdict}</span>
  const findings = latest<CrewFindingSet>(results, 'finding', worker.id)
  if (findings) return <span className={cn(TAG, findings.findings.length ? 'bg-warn-tint text-warn-text' : 'bg-ok-tint text-ok-text')}>{findings.findings.length ? `${findings.findings.length} found` : 'clean'}</span>
  const score = latest<CrewScore>(results, 'score', worker.id)
  if (score) return <span className={cn(TAG, score.winner ? 'bg-ember-800 text-ember-300' : 'bg-hover text-soft')}>{score.winner ? 'kept' : score.checkPassed === false ? 'checks failed' : score.changed ? 'scored' : 'no change'}</span>
  const proposal = latest<CrewProposal>(results, 'proposal', worker.id)
  if (proposal) return <span className={cn(TAG, 'bg-hover text-soft')}>{proposal.synthesis ? 'plan' : proposal.label ? `proposal ${proposal.label}` : 'proposal'}</span>
  if (latest<CrewVote>(results, 'vote', worker.id)) return <span className={cn(TAG, 'bg-hover text-soft')}>voted</span>
  return <span className={cn(TAG, 'bg-hover', WORKER_TONE[worker.status] === 'text-faint' ? 'text-dim' : WORKER_TONE[worker.status])}>{WORKER_WORD[worker.status]}</span>
}

function AgentCard({ worker, results, issueCount, filtered, open, onToggle, onFilter, onFilterOutput }: {
  worker: CrewWorker
  results: CrewResult[]
  issueCount: number
  filtered: boolean
  open: boolean
  onToggle: () => void
  onFilter: () => void
  onFilterOutput?: (workerId: string) => void
}): JSX.Element {
  const model = useCrewModelName(worker)
  const verdict = latest<CrewVerdict>(results, 'verdict', worker.id)
  const findings = latest<CrewFindingSet>(results, 'finding', worker.id)
  const proposal = latest<CrewProposal>(results, 'proposal', worker.id)
  const vote = latest<CrewVote>(results, 'vote', worker.id)
  const { assignment } = worker
  const hasDetails = Boolean(assignment.quotes.length || assignment.summary || assignment.scope?.length || verdict || findings || proposal || vote)
  return (
    <li className={cn(CARD, 'flex flex-col gap-2 px-3.5 py-3', filtered && 'border-fg')}>
      <div className="flex min-w-0 items-center gap-2">
        <StatusGlyph glyph={WORKER_GLYPH[worker.status]} className={WORKER_TONE[worker.status]} />
        <CrewWorkerLogo worker={worker} />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{worker.label}</span>
        <WorkerBadge worker={worker} results={results} />
      </div>
      <p className="truncate font-mono text-xs text-dim">
        {model} · {formatTokens(worker.totalTokens)}{worker.costUsd !== null && ` · ${formatCost(worker.costUsd)}`}
      </p>
      {worker.error && <p className="break-words text-xs text-danger">{worker.error}</p>}
      <div className="flex flex-wrap gap-1.5">
        {issueCount > 0 && <button type="button" className={SMALL} aria-pressed={filtered} onClick={onFilter}>{filtered ? 'Show all issues' : `Show its ${plural(issueCount, 'issue')}`}</button>}
        {onFilterOutput && <button type="button" className={SMALL} onClick={() => onFilterOutput(worker.id)}>Output</button>}
        {hasDetails && <button type="button" className={SMALL} aria-expanded={open} onClick={onToggle}>{open ? 'Hide brief' : 'Brief'}</button>}
      </div>
      {open && <div className="space-y-2 border-t border-line pt-2 text-xs text-dim">
        {assignment.quotes.length > 0 && <div>
          <p className={CAP}>Quoted from your request</p>
          {assignment.quotes.map((quote) => <blockquote key={quote} className="mt-1 whitespace-pre-wrap border-l-2 border-accent/60 pl-2 text-fg">{quote}</blockquote>)}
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
          <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap">{proposal.body}</p>
        </div>}
        {vote && <div>
          <p className={CAP}>Ranking</p>
          <p className="mt-1 font-mono text-fg">{vote.ranking.join(' > ')}</p>
          <p className="mt-1 whitespace-pre-wrap">{vote.rationale}</p>
        </div>}
      </div>}
    </li>
  )
}

function PatternCards({ value, suggested, onChange }: { value: CrewPattern; suggested?: CrewPattern; onChange: (pattern: CrewPattern) => void }): JSX.Element {
  return (
    <div role="group" aria-label="Crew pattern" className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-3">
      {AVAILABLE_CREW_PATTERNS.map((pattern) => (
        <button key={pattern} type="button" aria-pressed={value === pattern} onClick={() => onChange(pattern)}
          className={cn('flex min-h-[132px] flex-col gap-2 border p-4 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
            value === pattern ? 'border-accent bg-ember-950' : cn(CARD, 'hover:bg-hover'))}>
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-base font-semibold">{CREW_PATTERN_LABEL[pattern]}</span>
            {suggested === pattern && <span className={cn(TAG, 'bg-ember-800 text-ember-300')}>Suggested</span>}
          </span>
          <span className="text-[13px] text-soft">{PATTERN_HELP[pattern].what}</span>
          <span className="mt-auto font-mono text-xs text-dim">{PATTERN_HELP[pattern].crew}</span>
        </button>
      ))}
    </div>
  )
}

function PatternSwitch({ taskId, current }: { taskId: string; current: CrewPattern }): JSX.Element {
  const [pattern, setPattern] = useState<CrewPattern>(current)
  const action = useAction()
  return (
    <form className="flex flex-col gap-2 border border-line px-3.5 py-3" onSubmit={(event) => {
      event.preventDefault()
      action.run(() => window.anvil.crews.choose({ taskId, pattern }))
    }}>
      <p className={CAP}>Not working? Try another pattern</p>
      <div className="flex gap-1.5">
        <select aria-label="Crew pattern" value={pattern} onChange={(event) => setPattern(event.target.value as CrewPattern)} className={cn(field.control, 'min-w-0 flex-1 px-2 py-1 text-xs')}>
          {AVAILABLE_CREW_PATTERNS.map((value) => <option key={value} value={value}>{CREW_PATTERN_LABEL[value]}</option>)}
        </select>
        <button type="submit" disabled={action.busy} className={SMALL}>{action.busy ? 'Starting…' : 'Switch'}</button>
      </div>
      <p className="text-[13px] text-dim">Keeps the current work in this task's worktree.</p>
      {action.error && <p role="alert" className="text-xs text-danger">{action.error}</p>}
    </form>
  )
}

type IssueFilter = 'all' | 'blocking' | 'minor'

/** A crew at a glance: what it needs from the human first, then where it is, then who is working. */
export function CrewPanel({ snapshot, error, active, onFilterOutput, onOpenChanges }: {
  snapshot: CrewSnapshot | null
  error: string | null
  active: boolean
  onFilterOutput?: (workerId: string) => void
  onOpenChanges?: () => void
}): JSX.Element {
  const cancelTask = useStore((state) => state.cancelTask)
  const [briefWorker, setBriefWorker] = useState<string | null>(null)
  const [filter, setFilter] = useState<IssueFilter>('all')
  const [agentFilter, setAgentFilter] = useState<string | null>(null)
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [chosenPattern, setChosenPattern] = useState<CrewPattern | null>(null)
  const primary = useAction()
  const secondary = useAction()
  if (!active) return <section id="task-panel-crew" hidden />
  if (error) return <section id="task-panel-crew" role="alert" className="flex-1 p-5 text-sm text-danger">{error}</section>
  if (!snapshot) return <section id="task-panel-crew" className="flex-1 p-5 text-sm text-dim">Loading crew…</section>

  const { crew, workers, items, results } = snapshot
  const taskId = crew.taskId
  const issues = crewIssues(results)
  const open = issues.filter((issue) => issue.state === 'open')
  const blocking = open.filter((issue) => issue.severity !== 'low')
  const isSelected = (issue: CrewIssue): boolean => picked[issue.key] ?? issue.severity !== 'low'
  const selected = open.filter(isSelected)
  const questions = items.filter((item) => item.kind === 'question')
  const activity = items.filter((item) => item.kind !== 'question').sort((a, b) => b.createdAt - a.createdAt)
  const byId = new Map(workers.map((worker) => [worker.id, worker]))
  const running = crew.status === 'running'
  const confirming = crew.stage === 'Confirm'
  const stopped = !running
  const triage = latest<CrewTriage>(results, 'triage')
  const pattern = chosenPattern ?? triage?.pattern ?? crew.pattern
  const totals = crewTotals(workers)
  const working = workers.filter((worker) => worker.status === 'running').length
  const lastError = [...workers].reverse().find((worker) => worker.error)?.error

  let status: { label: string; tone: string }
  let headline: string
  let subline: string
  if (confirming) {
    status = { label: 'Needs you', tone: 'bg-warn-tint text-warn-text' }
    headline = `Start with ${CREW_PATTERN_LABEL[pattern].toLowerCase()}?`
    subline = pattern === triage?.pattern ? 'This is what triage suggests. Pick another pattern to override it.' : `You are overriding triage, which suggested ${triage ? CREW_PATTERN_LABEL[triage.pattern].toLowerCase() : 'another pattern'}.`
  } else if (running) {
    status = questions.length ? { label: 'Needs you', tone: 'bg-warn-tint text-warn-text' } : { label: 'Running', tone: 'bg-run-tint text-run-text' }
    headline = RUNNING_HEADLINE[crew.stage] ?? crew.stage
    subline = questions.length ? `${plural(questions.length, 'question')} waiting for your answer below.` : working ? `${working} of ${plural(workers.length, 'agent')} working. Nothing needs you right now.` : 'Nothing needs you right now.'
  } else if (crew.status === 'complete' || crew.status === 'waiting') {
    const needs = blocking.length > 0 || questions.length > 0
    status = needs ? { label: 'Needs you', tone: 'bg-warn-tint text-warn-text' } : { label: 'Ready', tone: 'bg-ok-tint text-ok-text' }
    headline = blocking.length ? `${plural(blocking.length, 'issue')} block${blocking.length === 1 ? 's' : ''} this change`
      : questions.length ? `${plural(questions.length, 'question')} need${questions.length === 1 ? 's' : ''} your answer`
        : 'Nothing blocks this change'
    subline = blocking.length ? 'Pick what the builder should fix, dismiss what you disagree with, then send.'
      : questions.length ? 'Answer below, or send a follow-up from the composer.'
        : open.length ? `${plural(open.length, 'minor issue')} left. Send them to the builder or review the diff and ship.` : 'Review the diff in Changes, then ship.'
  } else {
    status = { label: 'Stopped', tone: 'bg-danger-tint text-danger-text' }
    headline = crew.status === 'cancelled' ? 'You stopped this crew' : 'The crew stopped before finishing'
    subline = crew.status === 'cancelled' ? 'Send a follow-up to continue, or try another pattern.' : lastError ?? 'Send a follow-up to continue, or try another pattern.'
  }

  const shown = issues.filter((issue) =>
    (filter === 'all' || (filter === 'blocking') === (issue.severity !== 'low')) && (!agentFilter || issue.workerIds.includes(agentFilter)))
  const filterCount = (value: IssueFilter): number => issues.filter((issue) => value === 'all' || (value === 'blocking') === (issue.severity !== 'low')).length
  const quotes = byId.get(briefWorker ?? '')?.assignment.quotes ?? []
  const resolve = (keys: string[], state: 'open' | 'dismissed'): Promise<void> => window.anvil.crews.resolve({ taskId, keys, state })
  const canSend = stopped && !confirming

  return (
    <section id="task-panel-crew" aria-label="Crew" className="@container/crew flex min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-5 p-5">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className={cn(TAG, 'px-2', status.tone)}>{status.label}</span>
              <span className="text-[13px] text-dim">
                {crew.workflow.auto ? 'Auto' : CREW_PATTERN_LABEL[crew.pattern]}
                {crew.round > 0 && ` · round ${crew.round}`}
                {workers.length > 0 && ` · ${plural(workers.length, 'agent')} · ${formatTokens(totals.totalTokens)}`}
                {totals.costUsd !== null && ` · ${formatCost(totals.costUsd)}`}
              </span>
            </div>
            <h2 className="text-[26px] font-semibold leading-tight tracking-[-0.01em]">{headline}</h2>
            <p className="break-words text-sm text-dim">{subline}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {confirming && <button type="button" className={cn(btn.primary, 'px-4 py-2.5')} disabled={primary.busy}
              onClick={() => primary.run(() => window.anvil.crews.choose({ taskId, pattern }))}>{primary.busy ? 'Starting…' : `Start ${CREW_PATTERN_LABEL[pattern].toLowerCase()}`}</button>}
            {canSend && open.length > 0 && <>
              <button type="button" className={cn(btn.primary, 'px-4 py-2.5')} disabled={!selected.length || primary.busy}
                onClick={() => primary.run(() => window.anvil.crews.fix({ taskId, keys: selected.map((issue) => issue.key) }).then(() => setPicked({})))}>
                {primary.busy ? 'Sending…' : selected.length ? `Send ${selected.length} to builder` : 'Select issues to fix'}
              </button>
              <button type="button" className={cn(btn.ghost, 'py-2.5')} disabled={secondary.busy}
                onClick={() => secondary.run(() => resolve(open.map((issue) => issue.key), 'dismissed'))}>Accept as is</button>
            </>}
            {onOpenChanges && stopped && !confirming && <button type="button" className={cn(btn.ghost, 'py-2.5')} onClick={onOpenChanges}>Open changes</button>}
            {running && <button type="button" className={cn(btn.ghost, 'py-2.5')} disabled={secondary.busy}
              onClick={() => secondary.run(() => cancelTask(taskId))}>{confirming ? 'Cancel' : 'Stop crew'}</button>}
          </div>
          {(primary.error || secondary.error) && <p role="alert" className="w-full text-sm text-danger">{primary.error ?? secondary.error}</p>}
        </header>

        <Pipeline steps={buildSteps(snapshot, issues)} />
        <RequestBar snapshot={snapshot} quotes={quotes} />

        {confirming && triage && <>
          <section aria-label="Why triage picked this" className={cn(CARD, 'flex flex-wrap items-start gap-x-6 gap-y-3 px-4 py-3.5')}>
            <p className={cn(CAP, 'pt-1')}>Why triage picked {CREW_PATTERN_LABEL[triage.pattern].toLowerCase()}{triage.reviewers ? ' + reviewers' : ''}</p>
            <ul className="flex min-w-0 flex-[1_1_420px] flex-wrap gap-2">
              {triage.reasons.map((reason) => <li key={reason} className="bg-hover px-2.5 py-1 text-[13px] text-soft">{reason}</li>)}
            </ul>
            {triage.adjusted && <p className="w-full text-[13px] text-warn-text">{triage.adjusted}</p>}
          </section>
          <PatternCards value={pattern} suggested={triage.pattern} onChange={setChosenPattern} />
        </>}

        {!confirming && <div className="flex flex-wrap items-start gap-6">
          <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-6">
            {questions.length > 0 && <ul aria-label="Questions" className="flex flex-col gap-3">
              {questions.map((item) => <QuestionCard key={item.id} item={item} worker={item.workerId ? byId.get(item.workerId) : undefined}
                onAnswer={(reply) => window.anvil.crews.answer({ taskId, itemId: item.id, reply })} />)}
            </ul>}

            <Candidates snapshot={snapshot} />
            <CouncilTally snapshot={snapshot} />

            <section aria-label="Issues" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-base font-semibold">Issues</h3>
                {issues.length > 0 && <div className="flex flex-wrap gap-1.5">
                  {(['all', 'blocking', 'minor'] as const).map((value) => (
                    <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}
                      className={cn('border px-3 py-1 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                        filter === value ? 'border-fg bg-fg text-canvas' : 'border-line-strong text-soft hover:bg-hover')}>
                      {value === 'all' ? 'All' : value === 'blocking' ? 'Blocking' : 'Minor'} {filterCount(value)}
                    </button>
                  ))}
                  {agentFilter && <button type="button" className={SMALL} onClick={() => setAgentFilter(null)}>
                    Only {byId.get(agentFilter) ? shortLabel(byId.get(agentFilter)!) : 'one agent'} ×
                  </button>}
                </div>}
              </div>
              {shown.length > 0 && <ul className="flex flex-col gap-3">
                {shown.map((issue) => <IssueCard key={issue.key} issue={issue} selected={isSelected(issue)} selectable={canSend}
                  onSelect={(value) => setPicked((current) => ({ ...current, [issue.key]: value }))}
                  onResolve={(state) => resolve([issue.key], state)} onOpenChanges={onOpenChanges} />)}
              </ul>}
              {shown.length === 0 && <p className="border border-dashed border-line-strong px-4 py-5 text-sm text-dim">
                {issues.length ? 'No issues match this filter.'
                  : running ? 'Problems the verifiers and reviewers find appear here, ready to send back to the builder.'
                    : 'No verifier or reviewer reported a problem.'}
              </p>}
            </section>

            {activity.length > 0 && <details className="text-[13px]">
              <summary className="cursor-pointer select-none text-dim hover:text-fg">Activity · {plural(activity.length, 'update')}</summary>
              <ol className={cn(CARD, 'mt-2 divide-y divide-line')}>
                {activity.map((item) => {
                  const worker = item.workerId ? byId.get(item.workerId) : undefined
                  return <li key={item.id} className="px-4 py-2.5">
                    <p className="flex items-start gap-2">
                      <span aria-hidden="true" className={cn('w-3 shrink-0 font-mono text-xs leading-5', item.kind === 'done' ? 'text-ok' : item.kind === 'answer' ? 'text-run' : 'text-warn')}>
                        {item.kind === 'done' ? '✓' : item.kind === 'answer' ? '◆' : '◐'}
                      </span>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.title}</span>
                      {worker && <span className="shrink-0 text-xs text-dim">{shortLabel(worker)}</span>}
                    </p>
                    {item.reply && <p className="ml-5 mt-1 whitespace-pre-wrap border-l-2 border-line-strong pl-2 text-dim">You: {item.reply}</p>}
                    {item.body && <details className="ml-5 mt-1 text-xs text-dim">
                      <summary className="cursor-pointer select-none">Details</summary>
                      <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words">{item.body}</p>
                    </details>}
                  </li>
                })}
              </ol>
            </details>}
          </div>

          <aside aria-label="Agents" className="flex min-w-0 flex-[1_1_280px] flex-col gap-3">
            <h3 className="text-base font-semibold">Agents</h3>
            <ul className="flex flex-col gap-3">
              {workers.map((worker) => <AgentCard key={worker.id} worker={worker} results={results}
                issueCount={issues.filter((issue) => issue.workerIds.includes(worker.id)).length}
                filtered={agentFilter === worker.id} open={briefWorker === worker.id}
                onToggle={() => setBriefWorker((current) => current === worker.id ? null : worker.id)}
                onFilter={() => setAgentFilter((current) => current === worker.id ? null : worker.id)}
                onFilterOutput={onFilterOutput} />)}
              {workers.length === 0 && <li className="border border-dashed border-line-strong px-3.5 py-3 text-[13px] text-dim">No agents started yet.</li>}
            </ul>
            {stopped && <PatternSwitch taskId={taskId} current={crew.pattern} />}
          </aside>
        </div>}
      </div>
    </section>
  )
}
