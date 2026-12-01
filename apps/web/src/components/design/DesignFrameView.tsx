import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { DesignActivity, DesignFrame, DesignSelection } from '@anvil/protocol/design'
import { cn } from '../../ui'

const SEND_INTERVAL_MS = 150

type Box = DesignSelection['box']
export interface FramePointerReport {
  additive: boolean
  hover: Box | null
  selected: Array<Omit<DesignSelection, 'frameId' | 'frameName'>>
}

const isEmptyDocument = (html: string): boolean => {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return !body.children.length && !body.textContent?.trim()
}

export function DesignFrameView({ base, frame, html, failed, assetRevision, zoom, selected, streaming, flash, pointing, picked, onPointer, onSelect, onRetry }: {
  base: string
  frame: DesignFrame
  html: string | undefined
  failed: string | undefined
  assetRevision: number
  zoom: number
  selected: boolean
  streaming: string | undefined
  flash: number
  pointing: boolean
  picked: DesignSelection[]
  onPointer: (report: FramePointerReport) => void
  onSelect: () => void
  onRetry: () => void
}): JSX.Element {
  const iframe = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState(false)
  const [hovered, setHovered] = useState(false)
  const lastSent = useRef(0)
  const [hoverBox, setHoverBox] = useState<Box | null>(null)
  const reported = useRef('[]')
  const pickedSelectors = JSON.stringify(picked.map((entry) => entry.selector))

  useEffect(() => {
    const receive = (event: MessageEvent): void => {
      if (event.source !== iframe.current?.contentWindow) return
      if (event.data?.type === 'anvil:wheel') {
        const wheel = event.data as WheelEventInit & { clientX: number; clientY: number }
        const box = iframe.current.getBoundingClientRect()
        const scale = box.width / frame.width
        iframe.current.dispatchEvent(new WheelEvent('wheel', {
          ...wheel, bubbles: true, cancelable: true,
          clientX: box.left + wheel.clientX * scale, clientY: box.top + wheel.clientY * scale
        }))
        return
      }
      if (event.data?.type !== 'anvil:pointer') return
      const report = event.data as FramePointerReport
      setHoverBox(report.hover)
      reported.current = JSON.stringify(report.selected.map((entry) => entry.selector))
      onPointer(report)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [onPointer, frame.width])

  useEffect(() => {
    if (loaded) iframe.current?.contentWindow?.postMessage({ type: 'anvil:mode', pointing }, '*')
    if (!pointing) setHoverBox(null)
  }, [loaded, pointing])

  useEffect(() => {
    if (!loaded || pickedSelectors === reported.current) return
    reported.current = pickedSelectors
    iframe.current?.contentWindow?.postMessage({ type: 'anvil:select', selectors: JSON.parse(pickedSelectors) as string[] }, '*')
  }, [loaded, pickedSelectors])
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
        {frame.locked && <span className="shrink-0 text-faint" title="Locked baseline captured from the running app">locked</span>}
        {streaming
          ? <span className="design-chip-in shrink-0 text-accent">{streaming} is designing<span className="design-ellipsis">...</span></span>
          : <span className="text-faint">{frame.width}×{frame.height}</span>}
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
      {streaming && (
        <div aria-hidden="true" className="design-stream-border pointer-events-none absolute inset-0"
          style={{ outline: `${2 * pixel}px dashed var(--color-accent)`, outlineOffset: pixel }} />
      )}
      {flash > 0 && !streaming && (
        <div key={flash} aria-hidden="true" className="design-flash pointer-events-none absolute inset-0"
          style={{ outline: `${2 * pixel}px solid var(--color-accent)` }} />
      )}
      {pointing && hoverBox && (
        <div aria-hidden="true" className="pointer-events-none absolute"
          style={{ left: hoverBox.x, top: hoverBox.y, width: hoverBox.width, height: hoverBox.height, outline: `${pixel}px solid color-mix(in srgb, var(--color-accent) 70%, transparent)`, background: 'color-mix(in srgb, var(--color-accent) 8%, transparent)' }} />
      )}
      {picked.map((entry) => (
        <div key={entry.selector} aria-hidden="true" className="pointer-events-none absolute"
          style={{ left: entry.box.x, top: entry.box.y, width: entry.box.width, height: entry.box.height, outline: `${2 * pixel}px solid var(--color-accent)` }}>
          <span className="absolute bottom-full left-0 bg-accent px-[0.4em] font-mono whitespace-nowrap text-canvas" style={{ fontSize: 10 * pixel }}>{entry.tag}</span>
        </div>
      ))}
      {!streaming && (selected || hovered) && (
        <div aria-hidden="true" className="pointer-events-none absolute"
          style={selected
            ? { inset: 0, outline: `${2 * pixel}px solid var(--color-accent)`, outlineOffset: -pixel }
            : { inset: 0, outline: `${pixel}px solid color-mix(in srgb, var(--color-accent) 55%, transparent)` }} />
      )}
    </div>
  )
}

export function GhostFrame({ ghost, agentLabel, status, zoom }: {
  ghost: NonNullable<DesignActivity['ghost']>
  agentLabel: string
  status: string | null
  zoom: number
}): JSX.Element {
  const pixel = 1 / zoom
  return (
    <div role="status" aria-label={`${agentLabel} is starting a frame`} className="pointer-events-none absolute"
      style={{ left: ghost.x, top: ghost.y, width: ghost.width, height: ghost.height }}>
      <p className="design-chip-in absolute bottom-full left-0 truncate pb-[0.4em] font-mono whitespace-pre text-accent"
        style={{ fontSize: 11 * pixel, maxWidth: ghost.width }}>
        {agentLabel} is on it<span className="design-ellipsis">...</span>
      </p>
      <div className="size-full" style={{
        outline: `${2 * pixel}px dashed color-mix(in srgb, var(--color-accent) 70%, transparent)`,
        background: 'color-mix(in srgb, var(--color-accent) 4%, transparent)',
        padding: 48 * pixel
      }}>
        {[0.55, 0.85, 0.7].map((width, index) => (
          <div key={index} className="design-ghost-bar bg-line-strong"
            style={{ width: `${width * 100}%`, height: 16 * pixel, marginBottom: 20 * pixel, animationDelay: `${index * 0.2}s` }} />
        ))}
        {status && <p className="truncate font-mono text-dim" style={{ fontSize: 12 * pixel, marginTop: 28 * pixel }}>{status}</p>}
      </div>
    </div>
  )
}
