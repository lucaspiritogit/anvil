import type { JSX } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../ui'
import { Icon } from '../../icons'
import type { MediaItem } from './media-bursts'
import { useTaskMediaUrl } from './use-task-media-url'
import { MediaActionBar } from './media-actions'
import { MediaCompare } from './MediaCompare'

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const CONTROL = 'flex size-8 shrink-0 items-center justify-center border border-line-strong bg-overlay text-dim outline-none hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:opacity-35 disabled:hover:text-dim'

function LightboxImage({ item }: { item: MediaItem }): JSX.Element {
  const { url, failed, onError } = useTaskMediaUrl(item.taskId, item.media.id)
  if (failed) return <p role="img" aria-label={`Screenshot from ${item.source} unavailable`} className="font-mono text-xs text-faint">Image unavailable</p>
  return url
    ? <img src={url} alt={`Screenshot from ${item.source}`} decoding="async" draggable={false} onError={onError}
      width={item.media.width} height={item.media.height}
      className="max-h-full max-w-full object-contain motion-safe:animate-fade-in" />
    : <span role="status" aria-label="Loading image" className="size-24 bg-line/40 motion-safe:animate-breathe" />
}

export function MediaLightbox({ items, currentKey, onChange, onClose }: {
  items: MediaItem[]
  currentKey: string
  onChange: (key: string) => void
  onClose: () => void
}): JSX.Element | null {
  const dialogRef = useRef<HTMLDivElement>(null)
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => undefined)
  const opener = useRef<{ element: Element | null; key: string } | null>(null)
  const index = items.findIndex((item) => item.key === currentKey)
  const item = index >= 0 ? items[index] : null
  const frames = useMemo(() => item?.burstId ? items.filter((candidate) => candidate.burstId === item.burstId) : [], [item?.burstId, items])
  const frameIndex = item ? frames.indexOf(item) : -1
  const [comparing, setComparing] = useState(false)
  const previous = useMemo(() => {
    if (!item) return null
    for (let candidate = index - 1; candidate >= 0; candidate--) {
      const other = items[candidate]
      if (other.source === item.source && other.workerId === item.workerId && other.taskId === item.taskId && other.media.id !== item.media.id) return other
    }
    return null
  }, [index, item, items])
  const compare = comparing && previous !== null

  useLayoutEffect(() => {
    opener.current = { element: document.activeElement, key: currentKey }
    dialogRef.current?.focus()
    return () => {
      const saved = opener.current
      const target = saved?.element instanceof HTMLElement && saved.element.isConnected
        ? saved.element
        : saved ? document.querySelector<HTMLElement>(`[data-media-key="${CSS.escape(saved.key)}"]`) : null
      target?.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (!item) onClose()
  }, [item, onClose])

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => keyHandler.current(event)
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  }, [])

  if (!item) return null

  const step = (delta: number): void => {
    const next = items[index + delta]
    if (next) onChange(next.key)
  }

  keyHandler.current = (event: KeyboardEvent): void => {
    event.stopPropagation()
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus()
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !(document.activeElement instanceof HTMLElement && document.activeElement.matches('[data-media-compare-slider]'))) {
      event.preventDefault()
      step(event.key === 'ArrowLeft' ? -1 : 1)
    } else if (event.key === 'Tab') {
      const focusable = Array.from(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled), input') ?? [])
      if (focusable.length === 0) {
        event.preventDefault()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  return createPortal(
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Screenshot viewer" tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation()
        if (event.target === event.currentTarget) onClose()
      }}
      className="fixed inset-0 z-50 flex flex-col bg-void/90 font-mono text-[11px] text-dim outline-none motion-safe:animate-fade-in">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <p className="flex min-w-0 flex-[1_1_200px] items-baseline gap-2">
          <span className="truncate text-fg">{item.source}</span>
          <time dateTime={new Date(item.ts).toISOString()} className="shrink-0 tabular-nums">{timeFormat.format(item.ts)}</time>
          <span className="shrink-0 text-faint tabular-nums" aria-label={`Image ${index + 1} of ${items.length}`}>{index + 1} / {items.length}</span>
        </p>
        {previous && <button type="button" aria-pressed={compare} title="Compare with the previous screenshot from this tool"
          className={cn(CONTROL, 'w-auto gap-1.5 px-2.5', compare && 'border-accent text-fg')} onClick={() => setComparing((value) => !value)}>
          <Icon icon="layers" size={14} aria-hidden="true" /><span>Compare with previous</span>
        </button>}
        <MediaActionBar item={item} variant="lightbox" onClose={onClose} />
        <button type="button" aria-label="Close viewer" className={CONTROL} onClick={onClose}>
          <Icon icon="x" size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center gap-3 px-4"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}>
        <button type="button" aria-label="Previous image" disabled={index === 0} className={CONTROL} onClick={() => step(-1)}>
          <Icon icon="chevron-left" size={16} aria-hidden="true" />
        </button>
        <div className="flex h-full min-w-0 flex-1 items-center justify-center"
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose()
          }}>
          {compare ? <MediaCompare key={item.key} before={previous} after={item} /> : <LightboxImage key={item.key} item={item} />}
        </div>
        <button type="button" aria-label="Next image" disabled={index === items.length - 1} className={CONTROL} onClick={() => step(1)}>
          <Icon icon="chevron-right" size={16} aria-hidden="true" />
        </button>
      </div>
      <div className={cn('flex h-12 shrink-0 items-center justify-center gap-3 px-4', frames.length < 2 && 'invisible')}>
        {frames.length > 1 && <>
          <input type="range" aria-label="Frame" min={1} max={frames.length} step={1} value={frameIndex + 1}
            aria-valuetext={`Frame ${frameIndex + 1} of ${frames.length}`}
            onChange={(event) => {
              const next = frames[Number(event.target.value) - 1]
              if (next) onChange(next.key)
            }}
            className="w-[min(480px,60vw)] accent-[var(--color-accent)]" />
          <span className="shrink-0 tabular-nums">frame {frameIndex + 1} of {frames.length}</span>
        </>}
      </div>
    </div>,
    document.body
  )
}
