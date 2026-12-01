import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { DesignFrame } from '@anvil/protocol/design'
import { cn } from '../../ui'

const SEND_INTERVAL_MS = 150

const isEmptyDocument = (html: string): boolean => {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return !body.children.length && !body.textContent?.trim()
}

export function DesignFrameView({ base, frame, html, failed, assetRevision, zoom, selected, onSelect, onRetry }: {
  base: string
  frame: DesignFrame
  html: string | undefined
  failed: string | undefined
  assetRevision: number
  zoom: number
  selected: boolean
  onSelect: () => void
  onRetry: () => void
}): JSX.Element {
  const iframe = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState(false)
  const [hovered, setHovered] = useState(false)
  const lastSent = useRef(0)
  const directory = frame.file.includes('/') ? frame.file.slice(0, frame.file.lastIndexOf('/') + 1) : './'

  useEffect(() => { setLoaded(false) }, [assetRevision])

  useEffect(() => {
    if (!loaded || html === undefined) return
    const send = (): void => {
      lastSent.current = Date.now()
      iframe.current?.contentWindow?.postMessage({ type: 'anvil:frame', html, base: directory }, '*')
    }
    const wait = lastSent.current + SEND_INTERVAL_MS - Date.now()
    if (wait <= 0) {
      send()
      return
    }
    const timer = setTimeout(send, wait)
    return () => clearTimeout(timer)
  }, [loaded, html, directory])

  const pixel = 1 / zoom
  const empty = html !== undefined && isEmptyDocument(html)
  return (
    <div className="absolute" style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button type="button" onPointerDown={(event) => { event.stopPropagation(); onSelect() }}
        className={cn('absolute bottom-full left-0 flex max-w-full items-baseline gap-[0.6em] truncate pb-[0.4em] font-mono whitespace-pre select-none', selected ? 'text-accent' : 'text-dim hover:text-fg')}
        style={{ fontSize: 11 * pixel, maxWidth: frame.width }} aria-pressed={selected}>
        <span className="truncate">{frame.name}</span>
        <span className="text-faint">{frame.width}×{frame.height}</span>
      </button>
      {failed ? (
        <div role="alert" className="grid size-full place-items-center border-dashed border-line-strong bg-canvas text-center font-mono text-dim"
          style={{ borderWidth: pixel, fontSize: 12 * pixel }}>
          <span>
            ✕ {failed}
            <br />
            <button type="button" className="mt-[0.8em] text-fg underline" onClick={onRetry}>retry</button>
          </span>
        </div>
      ) : (
        <iframe key={assetRevision} ref={iframe} src={`${base}__frame`} sandbox="allow-scripts" onLoad={() => setLoaded(true)}
          title={`${frame.name} at ${frame.width} pixels`} className="block size-full border-0 bg-white" />
      )}
      {empty && !failed && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center font-mono text-faint"
          style={{ fontSize: 12 * pixel, backgroundImage: `repeating-linear-gradient(135deg, var(--color-line) 0 ${pixel}px, transparent ${pixel}px ${8 * pixel}px)` }}>
          empty frame
        </div>
      )}
      {(selected || hovered) && (
        <div aria-hidden="true" className="pointer-events-none absolute"
          style={selected
            ? { inset: 0, outline: `${2 * pixel}px solid var(--color-accent)`, outlineOffset: -pixel }
            : { inset: 0, outline: `${pixel}px solid color-mix(in srgb, var(--color-accent) 55%, transparent)` }} />
      )}
    </div>
  )
}
