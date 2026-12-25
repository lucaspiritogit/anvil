import type { JSX, KeyboardEvent, PointerEvent } from 'react'
import { useEffect, useMemo, useState } from 'react'
import type { Task } from '@anvil/protocol/types'
import { formatCost, formatTokensCompact } from '../format'
import { useContextEvents } from '../hooks/use-context-events'
import { requestOutputJump } from '../state/composer-screenshots'
import { cn, toolbar } from '../ui'
import { AnimatedNumber } from './AnimatedNumber'
import { ContextRing, contextTone } from './ContextRing'
import { analyzeContext, contextPercent, type ContextAnalysis, type ContextGrowthPoint, type ContextPartKey } from './context-view'
import { PanelRow, PanelRows, PanelSection, SidePanel } from './SidePanel'
import { inputMix, tokenShares, usageByStage } from './task-details'

export interface ContextCompaction {
  visible: boolean
  busy: boolean
  disabled: boolean
  error: string
  automatic: boolean
  threshold: number
  danger: boolean
  onCompact: () => void
}

const PART_COLOR: Record<ContextPartKey, string> = {
  user: 'bg-(--context-user)',
  reply: 'bg-(--context-reply)',
  thinking: 'bg-(--context-thinking)',
  read: 'bg-(--context-read)',
  shell: 'bg-(--context-shell)',
  edit: 'bg-(--context-edit)',
  tool: 'bg-(--context-tool)',
  image: 'bg-(--context-image)'
}

function share(tokens: number, total: number): string {
  const percent = total ? tokens / total * 100 : 0
  return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

function WindowSection({ analysis: { used, size }, compaction }: { analysis: ContextAnalysis; compaction: ContextCompaction }): JSX.Element {
  const percent = contextPercent(used, size)
  const tone = contextTone(percent, compaction.threshold, compaction.danger)
  const hint = compaction.visible && compaction.disabled && !compaction.busy ? 'You can compact when this turn ends.'
    : size === null ? null
    : compaction.automatic ? `Compacts automatically at ${compaction.threshold}%`
    : 'Automatic compaction is off'
  return (
    <section aria-label="Context window" className="px-4 pb-6">
      {used === null
        ? <p className="text-[13px] leading-relaxed text-dim">The agent has not reported how full its context is yet.</p>
        : <>
          <div className="flex items-baseline gap-2">
            <span className="text-[22px] font-semibold tracking-[-0.02em]"><AnimatedNumber value={percent === null ? formatTokensCompact(used) : `${percent}%`} /></span>
            <span className="ml-auto text-[13px] tabular-nums text-dim" title={`${used.toLocaleString('en')}${size === null ? '' : ` of ${size.toLocaleString('en')}`} tokens`}>
              {size === null ? 'tokens used, window size unknown' : <><AnimatedNumber value={formatTokensCompact(used)} /> of {formatTokensCompact(size)} tokens</>}
            </span>
          </div>
          {percent !== null && <div role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percent)}
            className="relative mt-2.5 h-1.5 rounded-full bg-hover">
            <span className={cn('absolute inset-y-0 left-0 rounded-full bg-current motion-safe:transition-[width] motion-safe:duration-300', tone)}
              style={{ width: `${Math.min(100, percent)}%` }} />
            {compaction.automatic && <span aria-hidden="true" title={`Compacts automatically at ${compaction.threshold}%`}
              className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-dim ring-2 ring-canvas" style={{ left: `${compaction.threshold}%` }} />}
          </div>}
        </>}
      {(hint || compaction.visible) && <div className="mt-2.5 flex min-h-7 items-center gap-3 text-[12px] text-dim">
        <span className="min-w-0 flex-1">{hint}</span>
        {compaction.visible && <button type="button" className={cn(toolbar.action, 'h-7 rounded-ui-md! bg-raised px-2.5 text-fg')} disabled={compaction.disabled}
          title="Summarize earlier model history in this task's session" onClick={compaction.onCompact}>
          {compaction.busy ? 'Compacting…' : 'Compact'}
        </button>}
      </div>}
      {compaction.error && <p role="alert" className="mt-2 text-[12px] text-danger-text">{compaction.error}</p>}
    </section>
  )
}

function Breakdown({ analysis }: { analysis: ContextAnalysis }): JSX.Element | null {
  const [active, setActive] = useState<string | null>(null)
  const used = analysis.used ?? 0
  if (!analysis.parts.length) return null
  const rows = [
    ...analysis.parts.map((part) => ({ ...part, color: PART_COLOR[part.key], prefix: '~' })),
    ...(analysis.other > 0 ? [{ key: 'other', label: 'Everything else', tokens: analysis.other, color: 'bg-line-strong', prefix: '~' }] : [])
  ]
  return (
    <PanelSection title="What fills it" aside="Estimated">
      <div aria-hidden="true" className="mb-3 flex h-2 gap-0.5" onPointerLeave={() => setActive(null)}>
        {rows.map((row) => <span key={row.key} title={`${row.label}: ${row.prefix}${formatTokensCompact(row.tokens)}`} onPointerEnter={() => setActive(row.key)}
          className={cn('min-w-0.5 rounded-[2px] transition-opacity duration-150 first:rounded-l-full last:rounded-r-full', row.color, active && active !== row.key && 'opacity-30')}
          style={{ flex: `${row.tokens} 1 0` }} />)}
      </div>
      <ul className="-mx-2" onPointerLeave={() => setActive(null)}>
        {rows.map((row) => (
          <li key={row.key} onPointerEnter={() => setActive(row.key)}
            className={cn('flex h-7 items-center gap-2.5 rounded-ui-sm px-2 text-[13px] tabular-nums', active === row.key && 'bg-raised')}>
            <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-[2px]', row.color)} />
            <span className="min-w-0 flex-1 truncate text-soft" title={row.label}>{row.label}</span>
            <span className="text-dim">{row.prefix}{formatTokensCompact(row.tokens)}</span>
            <span className="w-9 text-right text-fg">{share(row.tokens, used)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[12px] leading-relaxed text-dim">
        {analysis.scaled
          ? 'The transcript text is larger than the measured total, so these shares are scaled down to fit it.'
          : `Counted from the transcript${analysis.compacted ? ' since the last compaction' : ''}. Everything else is the rest of the measured total: the system prompt, tool definitions${analysis.compacted ? ', the summary' : ''}${analysis.partial ? ', older steps' : ''} and hidden input.`}
      </p>
    </PanelSection>
  )
}

const CHART_WIDTH = 308
const CHART_HEIGHT = 84
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

function Growth({ points, partial }: { points: ContextGrowthPoint[]; partial: boolean }): JSX.Element | null {
  const [active, setActive] = useState<number | null>(null)
  if (points.length < 3) return null
  const peak = Math.max(1, ...points.map((point) => point.tokens))
  const x = (index: number): number => index / (points.length - 1) * CHART_WIDTH
  const y = (tokens: number): number => CHART_HEIGHT - 2 - tokens / peak * (CHART_HEIGHT - 8)
  const line = points.map((point, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)} ${y(point.tokens).toFixed(1)}`).join('')
  const compactions = points.flatMap((point, index) => point.compacted ? [index] : [])
  const index = active === null ? null : Math.min(active, points.length - 1)
  const point = index === null ? undefined : points[index]
  const track = (event: PointerEvent<HTMLDivElement>): void => {
    const bounds = event.currentTarget.getBoundingClientRect()
    setActive(Math.round(Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * (points.length - 1)))
  }
  const step = (event: KeyboardEvent): void => {
    const change = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (!change) return
    event.preventDefault()
    setActive((current) => Math.max(0, Math.min(points.length - 1, (current ?? points.length - 1) + change)))
  }
  return (
    <PanelSection title="Transcript growth" aside="Estimated">
      <div role="group" tabIndex={0} onPointerMove={track} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)} onKeyDown={step}
        aria-label={`Transcript text in the context by step. Peak ${formatTokensCompact(peak)} tokens, ${compactions.length} ${compactions.length === 1 ? 'compaction' : 'compactions'}.`}
        className="relative rounded-ui-xs focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
        <svg aria-hidden="true" viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} className="block w-full overflow-visible text-soft">
          <line x1="0" x2={CHART_WIDTH} y1={y(peak)} y2={y(peak)} className="stroke-line" />
          <line x1="0" x2={CHART_WIDTH} y1={y(0)} y2={y(0)} className="stroke-line-strong" />
          <path d={`${line}L${CHART_WIDTH} ${y(0)}L0 ${y(0)}Z`} fill="currentColor" opacity="0.1" />
          {compactions.map((at) => <line key={at} x1={x(at)} x2={x(at)} y1="0" y2={y(0)} strokeWidth="1.5" strokeDasharray="4 3" className="stroke-dim" />)}
          <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {point && index !== null && <>
            <line x1={x(index)} x2={x(index)} y1="0" y2={y(0)} className="stroke-dim" />
            <circle cx={x(index)} cy={y(point.tokens)} r="4" fill="currentColor" strokeWidth="2" className="stroke-canvas" />
          </>}
        </svg>
        <div role="status" className="mt-1.5 flex h-4 items-center text-[12px] tabular-nums text-dim">
          {point
            ? <><span className="text-fg">~{formatTokensCompact(point.tokens)}</span><span className="ml-1.5">{point.compacted ? 'after compaction' : 'tokens'}</span><span className="ml-auto">{clock.format(point.ts)}</span></>
            : <><span>{partial ? 'Recent steps only' : clock.format(points[0].ts)}</span>
              {compactions.length > 0 && <span className="mx-auto">┆ {compactions.length === 1 ? 'Compaction' : `${compactions.length} compactions`}</span>}
              <span className="ml-auto">Peak ~{formatTokensCompact(peak)}</span></>}
        </div>
      </div>
    </PanelSection>
  )
}

function LargestItems({ taskId, items, onJump }: { taskId: string; items: ContextAnalysis['largest']; onJump: () => void }): JSX.Element | null {
  if (!items.length) return null
  return (
    <PanelSection title="Largest items" aside="Estimated">
      <ul className="-mx-2">
        {items.map((item, index) => {
          const { eventId, sequence } = item
          const content = <>
            <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-[2px]', PART_COLOR[item.key])} />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            <span className="tabular-nums text-dim">~{formatTokensCompact(item.tokens)}</span>
          </>
          return (
            <li key={eventId ? `${eventId}:${item.key}` : index} className="text-[13px] text-soft">
              {eventId
                ? <button type="button" title={`Show in the output: ${item.label}`} onClick={() => { requestOutputJump({ taskId, eventId, sequence }); onJump() }}
                  className="flex h-7 w-full items-center gap-2.5 rounded-ui-sm px-2 text-left hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">{content}</button>
                : <span className="flex h-7 items-center gap-2.5 px-2" title={item.label}>{content}</span>}
            </li>
          )
        })}
      </ul>
    </PanelSection>
  )
}

function StageUsage({ task }: { task: Task }): JSX.Element | null {
  const [rows, setRows] = useState<ReturnType<typeof usageByStage>>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!task.totalTokens) return
    let live = true
    const timer = window.setTimeout(() => {
      void window.anvil.tasks.usageTurns(task.id).then((turns) => {
        if (live) {
          setRows(usageByStage(turns))
          setFailed(false)
        }
      }).catch(() => { if (live) setFailed(true) })
    }, 250)
    return () => { live = false; window.clearTimeout(timer) }
  }, [task.id, task.totalTokens])
  if (failed) return <p className="mt-2 text-[12px] text-dim">Turn usage unavailable.</p>
  if (!rows.length) return null
  const turns = rows.reduce((sum, row) => sum + row.turns, 0)
  return <details className="mt-3 text-[12px] text-dim">
    <summary className="cursor-pointer hover:text-fg">{turns} recorded {turns === 1 ? 'turn' : 'turns'} · Usage by stage</summary>
    {rows.map((row) => <div key={row.name} className="mt-1.5 flex gap-3 tabular-nums text-soft">
      <span className="min-w-0 flex-1 truncate" title={row.name}>{row.name}</span>
      <span>{formatTokensCompact(row.total)} tokens</span>
      {row.cost !== null && <span>{formatCost(row.cost)}</span>}
    </div>)}
    <p className="mt-2">Only recorded turns and reported costs are included.</p>
  </details>
}

function Usage({ task }: { task: Task }): JSX.Element | null {
  if (!task.totalTokens) return null
  const { cacheShare } = inputMix(task.inputTokens, task.cachedTokens, task.outputTokens, task.totalTokens)
  return (
    <PanelSection title="Billed so far">
      <PanelRows>
        <PanelRow label="Tokens" title={task.totalTokens.toLocaleString('en')}><AnimatedNumber value={formatTokensCompact(task.totalTokens)} /></PanelRow>
        {tokenShares(task).map(({ key, label, tokens }) => tokens > 0 && <PanelRow key={key} label={label} title={tokens.toLocaleString('en')}><AnimatedNumber value={formatTokensCompact(tokens)} /></PanelRow>)}
        {cacheShare !== null && <PanelRow label="Cache share of input" title="May include both cache reads and writes."><AnimatedNumber value={`${Math.round(cacheShare * 100)}%`} /></PanelRow>}
        {task.costUsd !== null && <PanelRow label="Cost"><AnimatedNumber value={formatCost(task.costUsd)} /></PanelRow>}
      </PanelRows>
      <StageUsage key={task.id} task={task} />
      <p className="mt-2 text-[12px] leading-relaxed text-dim">Adds up every model request, so it is larger than the context.</p>
    </PanelSection>
  )
}

export function ContextPanel({ task, compaction, docked, onClose }: { task: Task; compaction: ContextCompaction; docked: boolean; onClose: () => void }): JSX.Element {
  const { events, complete, loading, error } = useContextEvents(task)
  const analysis = useMemo(() => analyzeContext({
    events, prompt: task.prompt, complete, contextUsed: task.contextUsed, contextSize: task.contextSize
  }), [events, complete, task.prompt, task.contextUsed, task.contextSize])
  return (
    <SidePanel id="task-context" label="Context" title="Context" docked={docked} closeLabel="Close context" onClose={onClose}>
      <WindowSection analysis={analysis} compaction={compaction} />
      {loading ? <p role="status" className="px-4 pb-5 text-[12px] text-dim">Reading the transcript…</p> : <>
        {error && <p role="alert" className="px-4 pb-5 text-[12px] text-danger-text">Could not read the whole transcript: {error}</p>}
        <Breakdown analysis={analysis} />
        <Growth points={analysis.growth} partial={!complete} />
        <LargestItems taskId={task.id} items={analysis.largest} onJump={() => { if (!docked) onClose() }} />
      </>}
      <Usage task={task} />
    </SidePanel>
  )
}

export function ContextButton({ task, compaction, open, onToggle }: { task: Task; compaction: ContextCompaction; open: boolean; onToggle: () => void }): JSX.Element {
  const percent = contextPercent(task.contextUsed ?? null, task.contextSize || null)
  const label = compaction.busy ? 'Context: compacting' : compaction.error ? 'Context: compaction failed' : percent === null ? 'Context' : `Context: ${percent}% used`
  return (
    <button type="button" aria-label={label} title={label} aria-expanded={open} aria-controls={open ? 'task-context' : undefined} onClick={onToggle}
      className={cn(toolbar.icon, 'size-7 rounded-ui-md! aria-expanded:bg-hover')}>
      <span className={cn('grid', compaction.busy && 'motion-safe:animate-pulse')}><ContextRing percent={percent} tone={contextTone(percent, compaction.threshold, compaction.danger || Boolean(compaction.error))} /></span>
    </button>
  )
}
