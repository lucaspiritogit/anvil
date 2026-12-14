import { useState, type JSX, type ReactNode } from 'react'
import {
  AVAILABLE_CREW_PATTERNS, CREW_PATTERN_LABEL, crewIssues, crewTotals,
  type CrewIssue, type CrewLanePlan, type CrewPattern, type CrewProposal, type CrewScore,
  type CrewSnapshot, type CrewTriage, type CrewVerdict, type CrewWorker
} from '@anvil/protocol/crews'
import type { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { Task } from '@anvil/protocol/types'
import { btn, cn, field } from '../ui'
import { formatCost, formatTokens } from '../format'
import { useStore } from '../state/store'
import { StatusGlyph } from './StatusGlyph'
import { CrewScreenshots } from './CrewScreenshots'
import { CrewBrief } from './CrewBrief'
import { MessageMarkdown } from './MessageMarkdown'
import { AskCard, askGroups, type AskDrafts } from './CrewAsk'
import {
  BLK_DEFAULT, BLK_GHOST, BLK_PRIMARY, CAP, CARD, CrewTimeline, CrewWorkerModal, DOT_EMBER, SMALL, SectionHead, TAG, WORKER_WORD, latest, shortLabel
} from './CrewTimeline'

const SEVERITY: Record<CrewIssue['severity'], { label: string; title: string; tone: string }> = {
  high: { label: 'Hi', title: 'High severity', tone: 'bg-danger text-canvas' },
  medium: { label: 'Md', title: 'Medium severity', tone: 'bg-warn text-canvas' },
  low: { label: 'Lo', title: 'Low severity', tone: 'bg-line-strong text-fg' }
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
  Review: 'Reviewers are reading the change', 'Review fix': 'The builder is fixing the issues', Routing: 'The orchestrator is reading your message', Errand: 'Doing what your message asked, without rerunning the checks',
  Handoff: 'The orchestrator is reading your request'
}
const STAGE_STEP: Record<string, StepId> = {
  Triage: 'triage', Confirm: 'triage', Proposals: 'plan', Vote: 'plan', Synthesis: 'plan', Plan: 'plan', Build: 'build', Fix: 'build',
  'Follow-up': 'build', Integrate: 'build', Verify: 'check', Score: 'check', Review: 'review', 'Review fix': 'review', Done: 'done'
}
type StepId = 'triage' | 'plan' | 'build' | 'check' | 'review' | 'done'
type StepState = 'done' | 'running' | 'needs' | 'stopped' | 'upcoming'
interface Step { id: StepId; label: string; state: StepState; title: string; detail: string }

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

const LOG_LATEST = 4

interface LogEntry { key: string; at: number; mark: string; markTone: string; who: ReactNode; you?: boolean; body: ReactNode }

function WorkerLink({ worker, onOpen }: { worker: CrewWorker; onOpen: (workerId: string) => void }): JSX.Element {
  return <button type="button" aria-haspopup="dialog" onClick={() => onOpen(worker.id)}
    className="font-semibold text-fg underline-offset-2 hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{shortLabel(worker)}</button>
}

function joinLinks(workers: CrewWorker[], onOpen: (workerId: string) => void): ReactNode {
  return workers.map((worker, index) => <span key={worker.id}>{index > 0 && ', '}<WorkerLink worker={worker} onOpen={onOpen} /></span>)
}

function logEntries(snapshot: CrewSnapshot, onOpen: (workerId: string) => void): LogEntry[] {
  const { messages, workers, items } = snapshot
  const byId = new Map(workers.map((worker) => [worker.id, worker]))
  const router = workers.find((worker) => worker.assignment.duty === 'route')
  const orchestrator: ReactNode = router
    ? <button type="button" aria-haspopup="dialog" onClick={() => onOpen(router.id)} className="text-left hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">orchestrator</button>
    : 'orchestrator'
  const entries: LogEntry[] = []
  for (const message of messages) {
    const targets = message.targets.map((id) => byId.get(id)).filter((worker): worker is CrewWorker => Boolean(worker))
    entries.push({
      key: `${message.id}:you`, at: message.createdAt, mark: '›', markTone: 'text-ember-400', who: 'you', you: true,
      body: <>
        <span className="whitespace-pre-wrap break-words">{message.text}</span>
        {targets.length > 0 && <span className="block text-dim">You sent this to {joinLinks(targets, onOpen)}</span>}
      </>
    })
    if (targets.length) continue
    const { route } = message
    const recipients = (route?.workerIds ?? []).map((id) => byId.get(id)).filter((worker): worker is CrewWorker => Boolean(worker))
    entries.push({
      key: `${message.id}:route`, at: message.createdAt + 1, mark: '‹', markTone: 'text-ember-400', who: orchestrator,
      body: !route
        ? <span className="flex items-center gap-2 text-dim"><StatusGlyph glyph="running" className="text-run" />The orchestrator is choosing who handles this</span>
        : <>
          {route.action === 'answer'
            ? <span className="block max-h-72 overflow-y-auto whitespace-pre-wrap break-words">{route.reply ?? 'Answered by the orchestrator'}</span>
            : <span className="block">
              {!recipients.length ? (route.action === 'start' ? 'The orchestrator started the crew' : 'Kept for the agents that start next')
                : <>{route.action === 'default' ? 'Sent to' : 'The orchestrator sent this to'} {joinLinks(recipients, onOpen)}{route.action === 'default' && <span className="text-dim"> by Anvil's default route</span>}</>}
            </span>}
          <span className="block break-words text-dim">{route.action === 'default' ? route.reason : `Why: ${route.reason}`}</span>
          {route.brief && <CrewBrief brief={route.brief} label="Brief sent with it · the orchestrator's words" />}
        </>
    })
  }
  for (const item of items) {
    if (item.kind === 'question') continue
    const worker = item.workerId ? byId.get(item.workerId) : undefined
    if (item.kind === 'answer') {
      entries.push({
        key: item.id, at: item.resolvedAt ?? item.createdAt, mark: '›', markTone: 'text-ember-400', who: 'you', you: true,
        body: <>
          <span className="whitespace-pre-wrap break-words">{item.reply}</span>
          {item.custom && item.options?.length ? <span className="ml-2 bg-hover px-1 text-[11px] uppercase tracking-[0.08em] text-soft">custom</span> : null}
          <span className="block break-words text-dim">Answered {worker ? <WorkerLink worker={worker} onOpen={onOpen} /> : 'an agent'}: {item.title}</span>
        </>
      })
      continue
    }
    entries.push({
      key: item.id, at: item.createdAt, mark: item.kind === 'done' ? '✓' : '◐', markTone: item.kind === 'done' ? 'text-ok' : 'text-warn',
      who: worker ? <button type="button" aria-haspopup="dialog" onClick={() => onOpen(worker.id)} className="truncate text-left lowercase hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">{shortLabel(worker)}</button> : 'anvil',
      body: <>
        <span className="whitespace-pre-wrap break-words">{item.title}</span>
        {item.body && <details className="text-dim">
          <summary className="cursor-pointer select-none hover:text-fg">Details</summary>
          <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words">{item.body}</p>
        </details>}
      </>
    })
  }
  return entries.sort((a, b) => a.at - b.at)
}

function LogRow({ entry }: { entry: LogEntry }): JSX.Element {
  return (
    <li className={cn('grid grid-cols-[14px_110px_minmax(0,1fr)] gap-2', entry.you ? 'text-fg' : 'text-soft')}>
      <span aria-hidden="true" className={entry.markTone}>{entry.mark}</span>
      <span className="min-w-0 truncate text-dim">{entry.who}</span>
      <div className="min-w-0">{entry.body}</div>
    </li>
  )
}

/** The request, every follow-up and where it went, answers and progress, as compact rows with the latest first in view. */
function Log({ snapshot, onOpen }: { snapshot: CrewSnapshot; onOpen: (workerId: string) => void }): JSX.Element {
  const { crew } = snapshot
  const [all, setAll] = useState(false)
  const entries = logEntries(snapshot, onOpen)
  const hidden = all ? 0 : Math.max(0, entries.length - LOG_LATEST)
  const extra = entries.length > LOG_LATEST
  const longRequest = crew.userRequest.length > 160 || crew.userRequest.includes('\n')
  const request: LogEntry = {
    key: 'request', at: crew.createdAt, mark: '›', markTone: 'text-ember-400', who: 'you · request', you: true,
    body: <span className={cn('block break-words', all ? 'whitespace-pre-wrap' : 'line-clamp-2')}>{all ? crew.userRequest : crew.userRequest.replace(/\s+/g, ' ')}</span>
  }
  return (
    <section aria-label="Log">
      <SectionHead title="Log" count={entries.length + 1} />
      <ol className="flex flex-col gap-1 font-mono text-xs leading-[18px]">
        <LogRow entry={request} />
        {entries.slice(hidden).map((entry) => <LogRow key={entry.key} entry={entry} />)}
      </ol>
      {(extra || longRequest) && <button type="button" className={cn(BLK_GHOST, 'mt-1.5')} aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? (extra ? 'Show latest' : 'Collapse') : extra ? `+ ${entries.length - LOG_LATEST} earlier` : 'Full request'}
      </button>}
    </section>
  )
}

function IssueRow({ issue, selected, selectable, onSelect, onResolve, onOpenChanges }: {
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
  const done = issue.state !== 'open'
  const checked = selected && !done
  const off = !checked && !done
  return (
    <li className="grid grid-cols-[16px_auto_minmax(0,1fr)_auto] items-start gap-x-3 border-b border-line py-3">
      <span className="relative mt-0.5 grid size-4 place-items-center">
        {done ? <svg aria-hidden="true" viewBox="0 0 24 24" className={cn('size-3.5 fill-none stroke-[3]', issue.state === 'sent' ? 'stroke-ok' : 'stroke-dim')} strokeLinecap="round" strokeLinejoin="round">
          {issue.state === 'sent' ? <path d="m5 12 5 5 9-10" /> : <path d="M6 6l12 12M18 6 6 18" />}
        </svg> : <><input type="checkbox" id={id} checked={checked} disabled={!selectable || issue.state !== 'open'} onChange={(event) => onSelect(event.target.checked)}
          className="peer size-4 cursor-pointer appearance-none border border-line-strong checked:border-accent checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed" />
        <svg aria-hidden="true" viewBox="0 0 24 24" className="pointer-events-none absolute hidden size-3 fill-none stroke-canvas stroke-[3.5] peer-checked:block" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg></>}
      </span>
      <span title={severity.title} className={cn('inline-grid h-5 min-w-6 place-items-center px-[5px] font-mono text-[11px] font-bold uppercase tracking-[0.06em]', severity.tone)}>{severity.label}</span>
      <div className="min-w-0">
        <label htmlFor={id} className={cn('block break-words text-sm font-medium leading-5', open ? 'whitespace-pre-wrap' : 'line-clamp-2', off && 'text-soft')}>{issue.body}</label>
        <p className="mt-1 break-all font-mono text-[11px] leading-4 text-dim">
          {issue.state === 'sent' && <span className="mr-2 bg-run-tint px-1 uppercase tracking-[0.08em] text-run-text">Sent to builder</span>}
          {issue.state === 'dismissed' && <span className="mr-2 bg-hover px-1 uppercase tracking-[0.08em] text-soft">Dismissed</span>}
          {issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''} · ` : ''}{issue.sources.join(' + ').toLowerCase()}
        </p>
        {action.error && <p role="alert" className="mt-1 text-xs text-danger">{action.error}</p>}
      </div>
      <div className="-mt-1.5 flex gap-0.5">
        {long && <button type="button" className={cn(BLK_GHOST, 'h-7 px-2')} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Less' : 'Details'}</button>}
        {issue.file && onOpenChanges && <button type="button" className={cn(BLK_GHOST, 'h-7 px-2')} title="Open changes" onClick={onOpenChanges}>Diff</button>}
        {issue.state !== 'sent' && <button type="button" className={cn(BLK_GHOST, 'h-7 px-2')} disabled={action.busy}
          onClick={() => action.run(() => onResolve(issue.state === 'dismissed' ? 'open' : 'dismissed'))}>{issue.state === 'dismissed' ? 'Restore' : 'Dismiss'}</button>}
      </div>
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

function PatternCards({ value, suggested, onChange }: { value: CrewPattern; suggested?: CrewPattern; onChange: (pattern: CrewPattern) => void }): JSX.Element {
  return (
    <div role="group" aria-label="Crew pattern" className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-3">
      {AVAILABLE_CREW_PATTERNS.map((pattern) => (
        <button key={pattern} type="button" aria-pressed={value === pattern} onClick={() => onChange(pattern)}
          className={cn('flex flex-col gap-1 border p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
            value === pattern ? 'border-accent bg-ember-950' : cn(CARD, 'hover:bg-hover'))}>
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-base font-semibold">{CREW_PATTERN_LABEL[pattern]}</span>
            {suggested === pattern && <span className={cn(TAG, 'bg-ember-800 text-ember-300')}>Suggested</span>}
          </span>
          {value === pattern && <span className="text-[13px] text-soft">{PATTERN_HELP[pattern].what}</span>}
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
    <form className="flex flex-wrap items-center gap-x-4 gap-y-2 border border-line px-4 py-3" onSubmit={(event) => {
      event.preventDefault()
      action.run(() => window.anvil.crews.choose({ taskId, pattern }))
    }}>
      <p className={CAP}>Not working? Try another pattern</p>
      <div className="flex min-w-0 flex-[1_1_240px] gap-1.5">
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

/** A crew at a glance: what it needs from the human first, then every agent on a timeline, then the problems they found. */
export function CrewPanel({ task, presentation, snapshot, error, active, onOpenChanges }: {
  task: Task
  presentation: ReturnType<typeof taskIssuePresentation>
  snapshot: CrewSnapshot | null
  error: string | null
  active: boolean
  onOpenChanges?: () => void
}): JSX.Element {
  const cancelTask = useStore((state) => state.cancelTask)
  const [openWorker, setOpenWorker] = useState<string | null>(null)
  const [filter, setFilter] = useState<IssueFilter>('all')
  const [agentFilter, setAgentFilter] = useState<string | null>(null)
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [chosenPattern, setChosenPattern] = useState<CrewPattern | null>(null)
  const [drafts, setDrafts] = useState<AskDrafts>({})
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
  if (confirming) {
    status = { label: 'Needs you', tone: 'bg-warn text-canvas' }
    headline = `Start with ${CREW_PATTERN_LABEL[pattern].toLowerCase()}?`
  } else if (running) {
    status = questions.length ? { label: 'Needs you', tone: 'bg-warn text-canvas' } : { label: 'Running', tone: 'bg-run text-canvas' }
    headline = RUNNING_HEADLINE[crew.stage] ?? crew.stage
  } else if (crew.status === 'complete' || crew.status === 'waiting') {
    const needs = blocking.length > 0 || questions.length > 0
    status = needs ? { label: 'Needs you', tone: 'bg-warn text-canvas' } : { label: 'Ready', tone: 'bg-ok text-canvas' }
    headline = blocking.length ? `${plural(blocking.length, 'issue')} block${blocking.length === 1 ? 's' : ''} this change`
      : questions.length ? `${plural(questions.length, 'question')} need${questions.length === 1 ? 's' : ''} your answer`
        : 'Nothing blocks this change'
  } else {
    status = { label: 'Stopped', tone: 'bg-danger text-canvas' }
    headline = crew.status === 'cancelled' ? 'You stopped this crew' : 'The crew stopped before finishing'

  }

  const shown = issues.filter((issue) =>
    (filter === 'all' || (filter === 'blocking') === (issue.severity !== 'low')) && (!agentFilter || issue.workerIds.includes(agentFilter)))
  const filterCount = (value: IssueFilter): number => issues.filter((issue) => value === 'all' || (value === 'blocking') === (issue.severity !== 'low')).length
  const resolve = (keys: string[], state: 'open' | 'dismissed'): Promise<void> => window.anvil.crews.resolve({ taskId, keys, state })
  const canSend = stopped && !confirming

  const steps = buildSteps(snapshot, issues)
  const meta = [
    CREW_PATTERN_LABEL[crew.pattern],
    crew.round > 0 && `R${crew.round}`,
    working > 0 && `${working} active`,
    workers.length > 0 && formatTokens(totals.totalTokens),
    totals.costUsd !== null && formatCost(totals.costUsd)
  ].filter(Boolean).join(' · ')

  return (
    <section id="task-panel-crew" aria-label="Crew" className="@container/crew flex min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="flex w-full min-w-0 flex-col gap-5 px-5 pb-4 [&>*]:shrink-0">
        <header className="relative -mx-5 flex flex-wrap items-center gap-3 border-b border-line bg-raised px-5 py-4">
          <div aria-hidden="true" className={cn('pointer-events-none absolute inset-0 opacity-50 [mask-image:linear-gradient(100deg,transparent_40%,#000)]', DOT_EMBER)} />
          <div className="relative min-w-0 flex-[1_1_320px]">
            <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] uppercase tracking-wider text-dim">
              <span className={cn('px-1.5 py-0.5 font-semibold', status.tone)}>{status.label}</span>
              {meta}
            </div>
            <h2 className="mt-2 text-lg font-semibold tracking-tight">{headline}</h2>
            {(crew.status === 'failed' || crew.status === 'blocked') && lastError && <p className="mt-1 break-words text-sm text-danger">{lastError}</p>}
          </div>
          <div className="relative flex flex-wrap items-center gap-1.5">
            {confirming && <button type="button" className={BLK_PRIMARY} disabled={primary.busy}
              onClick={() => primary.run(() => window.anvil.crews.choose({ taskId, pattern }))}>{primary.busy ? 'Starting…' : `Start ${CREW_PATTERN_LABEL[pattern].toLowerCase()}`}</button>}
            {canSend && open.length > 0 && <>
              <button type="button" className={BLK_PRIMARY} disabled={!selected.length || primary.busy}
                onClick={() => primary.run(() => window.anvil.crews.fix({ taskId, keys: selected.map((issue) => issue.key) }).then(() => setPicked({})))}>
                {primary.busy ? 'Sending…' : selected.length ? `Send ${selected.length} to builder` : 'Select issues to fix'}
              </button>
              <button type="button" className={BLK_DEFAULT} disabled={secondary.busy} title="Dismiss every open issue and keep the change as is"
                onClick={() => secondary.run(() => resolve(open.map((issue) => issue.key), 'dismissed'))}>Accept</button>
            </>}
            {onOpenChanges && stopped && !confirming && <button type="button" className={BLK_GHOST} title="Open changes" onClick={onOpenChanges}>Changes</button>}
            {running && <button type="button" className={BLK_GHOST} disabled={secondary.busy}
              onClick={() => secondary.run(() => cancelTask(taskId))}>{confirming ? 'Cancel' : 'Stop crew'}</button>}
          </div>
          {(primary.error || secondary.error) && <p role="alert" className="relative col-span-full px-5 pb-3 text-sm text-danger">{primary.error ?? secondary.error}</p>}
          {!['Routing', 'Errand'].includes(crew.stage) && <ol aria-label="Workflow" className="relative flex w-full gap-1">
            {steps.map((step) => <li key={step.id} title={step.title + ' · ' + step.detail}
              aria-current={step.state === 'running' || step.state === 'needs' ? 'step' : undefined}
              className={cn('min-w-0 flex-1 truncate border-t-2 pt-1.5 font-mono text-[11px] uppercase tracking-wider',
                step.state === 'done' ? 'border-ok text-soft' : step.state === 'upcoming' ? 'border-line-strong text-dim'
                  : step.state === 'stopped' ? 'border-danger text-danger' : 'border-accent text-accent')}>
              {step.label}<span className="sr-only"> {step.state}</span>
            </li>)}
          </ol>}
        </header>

        {!confirming && askGroups(items, workers).map((group) => <AskCard key={group.key} group={group} drafts={drafts}
          onDraft={(itemId, draft) => setDrafts((current) => {
            const next = { ...current }
            if (draft) next[itemId] = draft
            else delete next[itemId]
            return next
          })}
          onSend={(answers) => window.anvil.crews.answer({ taskId, answers })} />)}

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

        {!confirming && <>
          <Candidates snapshot={snapshot} />
          <CouncilTally snapshot={snapshot} />

          {issues.length === 0 ? <section aria-label="Issues" className="flex items-center gap-2 font-mono text-xs text-dim">
            <span className="size-1.5 bg-line-strong" />No issues reported
          </section> : <section aria-label="Issues">
            <SectionHead title="Issues" count={issues.length}>
              {issues.length > 0 && <div className="flex flex-wrap items-center gap-1.5">
                <div className="flex border border-line-strong">
                  {(['all', 'blocking', 'minor'] as const).map((value) => (
                    <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}
                      className={cn('h-[22px] px-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&+&]:border-l [&+&]:border-line-strong',
                        filter === value ? 'bg-fg text-canvas' : 'text-dim hover:text-fg')}>
                      {value === 'all' ? 'All' : value === 'blocking' ? 'Blocking' : 'Minor'} <span className="font-normal opacity-70">{filterCount(value)}</span>
                    </button>
                  ))}
                </div>
                {agentFilter && <button type="button" className={cn(BLK_GHOST, 'h-[22px] px-2')} onClick={() => setAgentFilter(null)}>
                  Only {byId.get(agentFilter) ? shortLabel(byId.get(agentFilter)!) : 'one agent'} ×
                </button>}
              </div>}
            </SectionHead>
            {([['todo', 'To do', shown.filter((issue) => issue.state === 'open')], ['done', 'Done', shown.filter((issue) => issue.state !== 'open')]] as const)
              .filter(([, , group]) => group.length > 0).map(([key, label, group]) => <div key={key} className="mt-3 first:mt-0">
                <p className={cn(CAP, 'mb-1.5 flex items-baseline gap-2')}>{label}<span className="font-normal">{group.length}</span></p>
                <ul className="border-t border-line">
                  {group.map((issue) => <IssueRow key={issue.key} issue={issue} selected={isSelected(issue)} selectable={canSend}
                    onSelect={(value) => setPicked((current) => ({ ...current, [issue.key]: value }))}
                    onResolve={(state) => resolve([issue.key], state)} onOpenChanges={onOpenChanges} />)}
                </ul>
              </div>)}
            {shown.length === 0 && <p className="border border-dashed border-line-strong px-4 py-5 text-sm text-dim">
              No issues match this filter.
            </p>}
          </section>}
        </>}

        <CrewTimeline snapshot={snapshot} onOpen={setOpenWorker} />

        {!confirming && <CrewScreenshots taskId={taskId} workers={workers} agentFilter={agentFilter} onOpenWorker={setOpenWorker} />}

        {crew.brief && <details className="border-t border-line">
          <summary className={cn(CAP, 'cursor-pointer py-3 hover:text-fg')}>Orchestrator brief</summary>
          <p className="pb-1.5 text-[13px] text-dim">The orchestrator's own words, not yours, given to the agents that build or plan the change after your request.</p>
          <div className="space-y-2 break-words pb-3 text-[13px] text-soft"><MessageMarkdown text={crew.brief} /></div>
        </details>}

        {crew.notes && <details className="border-t border-line">
          <summary className={cn(CAP, 'cursor-pointer py-3 hover:text-fg')}>Orchestrator notes</summary>
          <p className="pb-1.5 text-[13px] text-dim">The orchestrator's own words, kept so a fresh session can pick up where it left off.</p>
          <p className="whitespace-pre-wrap break-words pb-3 text-[13px] text-soft">{crew.notes}</p>
        </details>}

        <details className="border-t border-line">
          <summary className={cn(CAP, 'cursor-pointer py-3 hover:text-fg')}>Activity log</summary>
          <Log snapshot={snapshot} onOpen={setOpenWorker} />
        </details>

        {!confirming && stopped && <details className="-mt-5 border-t border-line"><summary className={cn(CAP, 'cursor-pointer py-3 hover:text-fg')}>Switch pattern</summary><PatternSwitch taskId={taskId} current={crew.pattern} /></details>}

        {openWorker && <CrewWorkerModal task={task} presentation={presentation} snapshot={snapshot} workerId={openWorker}
          issueCount={issues.filter((issue) => issue.workerIds.includes(openWorker)).length}
          onSelect={setOpenWorker} onOpenChanges={onOpenChanges} onClose={() => setOpenWorker(null)}
          onShowIssues={() => {
            setAgentFilter(openWorker)
            setFilter('all')
            setOpenWorker(null)
          }} />}
      </div>
    </section>
  )
}
