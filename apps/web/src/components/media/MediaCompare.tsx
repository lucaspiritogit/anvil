import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { useRef, useState } from 'react'
import type { MediaItem } from './media-bursts'
import { useTaskMediaUrl } from './use-task-media-url'

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const TAG = 'pointer-events-none absolute top-2 bg-overlay px-1.5 py-0.5 font-mono text-[11px] text-fg'

export function MediaCompare({ before, after }: { before: MediaItem; after: MediaItem }): JSX.Element {
  const previous = useTaskMediaUrl(before.taskId, before.media.id)
  const current = useTaskMediaUrl(after.taskId, after.media.id)
  const frame = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(50)
  const width = after.media.width ?? 16
  const height = after.media.height ?? 10

  const drag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const bounds = frame.current?.getBoundingClientRect()
    if (!bounds?.width) return
    setPosition(Math.round(Math.min(100, Math.max(0, (event.clientX - bounds.left) / bounds.width * 100))))
  }

  if (previous.failed || current.failed) {
    return <p role="img" aria-label="Comparison unavailable" className="font-mono text-xs text-faint">Comparison unavailable</p>
  }
  return (
    <div className="flex max-h-full min-h-0 w-full flex-col items-center gap-3">
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        <div ref={frame} role="group" aria-label={`Previous screenshot compared with this one, from ${after.source}`} data-media-compare
          style={{ aspectRatio: `${width} / ${height}`, width: `min(100%, ${width}px, calc((100vh - 220px) * ${width / height}))` }}
          className="relative cursor-ew-resize touch-none select-none overflow-hidden border border-line-strong bg-raised motion-safe:animate-fade-in"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            drag(event)
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) drag(event)
          }}>
          {current.url && <img src={current.url} alt={`After: screenshot from ${timeFormat.format(after.ts)}`} draggable={false} onError={current.onError}
            className="absolute inset-0 size-full object-fill" />}
          {previous.url && <img src={previous.url} alt={`Before: screenshot from ${timeFormat.format(before.ts)}`} draggable={false} onError={previous.onError}
            style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }} className="absolute inset-0 size-full object-fill" />}
          <span className={`${TAG} left-2`}>before · {timeFormat.format(before.ts)}</span>
          <span className={`${TAG} right-2`}>after · {timeFormat.format(after.ts)}</span>
          <span aria-hidden="true" data-media-compare-divider style={{ left: `${position}%` }}
            className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-accent">
            <span className="absolute left-1/2 top-1/2 flex h-8 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center border border-accent bg-overlay text-[10px] text-accent">↔</span>
          </span>
        </div>
      </div>
      <label className="flex shrink-0 items-center gap-3 font-mono text-[11px] text-dim">
        <span>before</span>
        <input type="range" data-media-compare-slider aria-label="Comparison position" min={0} max={100} step={1} value={position}
          aria-valuetext={`${position}% previous screenshot, ${100 - position}% this screenshot`}
          onChange={(event) => setPosition(Number(event.target.value))}
          className="w-[min(360px,50vw)] accent-[var(--color-accent)]" />
        <span>after</span>
      </label>
    </div>
  )
}
