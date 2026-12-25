import { memo, useState, type JSX, type KeyboardEvent, type PointerEvent } from 'react'
import { isFailedRow, rowId, rowStepKind, type Row, type StepKind } from '../output-steps'
import { stepName } from './rows'

const HEIGHT = 14
const PITCH = 5
const MAX_WIDTH = 320
const MARK: Partial<Record<StepKind, [height: number, opacity: number]>> = {
  think: [4, 0.35], read: [7, 0.5], search: [7, 0.5], tool: [9, 0.65], mcp: [9, 0.65], shell: [12, 0.8], edit: [14, 1], error: [14, 1]
}

function strips(steps: readonly Row[], running: boolean): { opacity: number; tone: string; path: string }[] {
  const pitch = Math.min(PITCH, MAX_WIDTH / steps.length)
  const width = pitch > 2 ? pitch - 2 : pitch
  const paths = new Map<string, { opacity: number; tone: string; path: string }>()
  steps.forEach((row, index) => {
    const failed = isFailedRow(row)
    const active = running && index === steps.length - 1
    const [height, opacity] = MARK[rowStepKind(row)] ?? [9, 0.65]
    const tone = failed ? 'failed' : active ? 'running' : 'done'
    const key = tone === 'done' ? `${tone}${opacity}` : tone
    const mark = paths.get(key) ?? { opacity: tone === 'done' ? opacity : 1, tone, path: '' }
    mark.path += `M${(index * pitch).toFixed(2)} ${HEIGHT}v-${tone === 'done' ? height : HEIGHT}h${(tone === 'done' ? width : Math.max(width, 2)).toFixed(2)}V${HEIGHT}z`
    paths.set(key, mark)
  })
  return [...paths.values()].sort((a, b) => Number(a.tone !== 'done') - Number(b.tone !== 'done'))
}

export function stepSignature(steps: readonly Row[], running: boolean): string {
  return `${running} ${steps.length ? rowId(steps[0]) : ''} ${steps.map((row) => isFailedRow(row) ? '!' : rowStepKind(row)[1]).join('')}`
}

export const StepStrip = memo(function StepStrip({ steps, running, cwd, onJump }: {
  steps: readonly Row[]
  signature: string
  running: boolean
  cwd: string
  onJump: (id: string) => void
}): JSX.Element {
  const [active, setActive] = useState<number | null>(null)
  const count = steps.length
  const current = Math.min(active ?? count - 1, count - 1)
  const indexAt = (event: PointerEvent<HTMLElement>): number => {
    const { left, width } = event.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(count - 1, Math.floor((event.clientX - left) / width * count)))
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: count - 1 }[event.key]
    if (next !== undefined) setActive(Math.max(0, Math.min(count - 1, next)))
    else if (event.key === 'Enter' || event.key === ' ') onJump(rowId(steps[current]))
    else return
    event.preventDefault()
  }
  const width = Math.min(PITCH, MAX_WIDTH / count) * count
  return (
    <div role="slider" tabIndex={0} aria-label="Steps in this turn" aria-valuemin={1} aria-valuemax={count} aria-valuenow={current + 1} aria-valuetext={stepName(steps[current], cwd)}
      onPointerMove={(event) => setActive(indexAt(event))} onPointerLeave={() => setActive(null)}
      onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setActive(count - 1) }} onBlur={() => setActive(null)}
      onClick={() => onJump(rowId(steps[current]))} onKeyDown={onKeyDown}
      className="relative h-7 min-w-6 cursor-pointer rounded-ui-xs text-soft outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent" style={{ width }}>
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${HEIGHT}`} preserveAspectRatio="none" className="absolute inset-x-0 top-[7px] h-3.5 w-full overflow-visible">
        {strips(steps, running).map((strip) => <path key={strip.tone + strip.opacity} d={strip.path} fillOpacity={strip.opacity}
          className={strip.tone === 'failed' ? 'fill-danger' : strip.tone === 'running' ? 'fill-run motion-safe:animate-breathe' : 'fill-current'} />)}
      </svg>
      {active !== null && <>
        <span aria-hidden="true" className="pointer-events-none absolute top-1 h-5 w-0.5 -translate-x-1/2 rounded-full bg-fg" style={{ left: `${(current + 0.3) / count * 100}%` }} />
        <span aria-hidden="true" className="pointer-events-none absolute left-0 top-full z-40 mt-1 max-w-[min(420px,60vw)] truncate rounded-ui-md border border-line-strong bg-overlay px-2 py-1 text-xs text-fg shadow-[0_4px_16px_var(--float-shadow)]" style={{ marginLeft: Math.min(current / count * width, 200) }}>
          {stepName(steps[current], cwd)}
        </span>
      </>}
    </div>
  )
}, (previous, next) => previous.signature === next.signature && previous.cwd === next.cwd && previous.onJump === next.onJump)
