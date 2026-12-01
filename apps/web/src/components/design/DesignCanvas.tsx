import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesignActivity, DesignFrame } from '@anvil/protocol/design'
import { useStore } from '../../state/store'
import { StatusGlyph } from '../StatusGlyph'
import { DesignFrameView, GhostFrame } from './DesignFrameView'

const MIN_ZOOM = 0.1
const MAX_ZOOM = 2
const ZOOM_BUTTON = 'h-6 px-1.5 text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent'

interface View { x: number; y: number; zoom: number }

const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

export function DesignCanvas(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const designId = useStore((state) => state.activeDesignId)
  const surface = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const [base, setBase] = useState<string | null>(null)
  const [frames, setFrames] = useState<DesignFrame[] | null>(null)
  const [html, setHtml] = useState<Record<string, string>>({})
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [assetRevision, setAssetRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activity, setActivity] = useState<DesignActivity | null>(null)
  const [flashes, setFlashes] = useState<Record<string, number>>({})
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<View>({ x: 40, y: 40, zoom: 0.5 })

  const fit = useCallback((list: DesignFrame[]): void => {
    const box = surface.current?.getBoundingClientRect()
    if (!box || !list.length) return
    const left = Math.min(...list.map((frame) => frame.x))
    const top = Math.min(...list.map((frame) => frame.y))
    const width = Math.max(...list.map((frame) => frame.x + frame.width)) - left
    const height = Math.max(...list.map((frame) => frame.y + frame.height)) - top
    const zoom = clampZoom(Math.min((box.width - 80) / width, (box.height - 100) / height, 1))
    setView({ zoom, x: (box.width - width * zoom) / 2 - left * zoom, y: (box.height - height * zoom) / 2 - top * zoom })
  }, [])

  const loadFrame = useCallback((frameId: string, onlyMissing = false): void => {
    if (!workspaceId || !designId) return
    window.anvil.designs.frameHtml(workspaceId, designId, frameId).then((content) => {
      setHtml((previous) => onlyMissing && frameId in previous ? previous : { ...previous, [frameId]: content })
      setFailures(({ [frameId]: _, ...rest }) => rest)
    }, (cause: Error) => setFailures((previous) => ({ ...previous, [frameId]: cause.message })))
  }, [workspaceId, designId])

  const loadCanvas = useCallback(async (onlyMissing = false): Promise<DesignFrame[]> => {
    if (!workspaceId || !designId) return []
    const list = await window.anvil.designs.canvas(workspaceId, designId)
    for (const frame of list) loadFrame(frame.id, onlyMissing)
    return list
  }, [workspaceId, designId, loadFrame])

  useEffect(() => {
    setBase(null)
    setFrames(null)
    setHtml({})
    setFailures({})
    setSelectedId(null)
    setActivity(null)
    setError(null)
    if (!workspaceId || !designId) return
    let current = true
    void window.anvil.designs.activity(workspaceId, designId).then((value) => { if (current) setActivity(value) }, () => {})
    void (async () => {
      const url = await window.anvil.designs.open(workspaceId, designId)
      const list = await loadCanvas()
      if (!current) return
      setBase(url)
      setFrames(list)
      fit(list)
    })().catch((cause: Error) => { if (current) setError(cause.message) })
    return () => { current = false }
  }, [workspaceId, designId, loadCanvas, fit])

  useEffect(() => window.anvil.designs.onFrame((update) => {
    if (update.designId !== designId) return
    setHtml((previous) => ({ ...previous, [update.frameId]: update.html }))
    setFailures(({ [update.frameId]: _, ...rest }) => rest)
    if (update.flash) setFlashes((previous) => ({ ...previous, [update.frameId]: (previous[update.frameId] ?? 0) + 1 }))
  }), [designId])

  useEffect(() => window.anvil.designs.onActivity((change) => {
    if (change.designId === designId) setActivity(change.activity)
  }), [designId])

  useEffect(() => window.anvil.designs.onChanged(({ designId: changed, paths }) => {
    if (changed !== designId) return
    if (!paths.length || paths.includes('canvas.json')) {
      loadCanvas(true).then((list) => { setFrames(list); setError(null) }, (cause: Error) => setError(cause.message))
    }
    if (!paths.length || paths.some((path) => path !== 'canvas.json')) setAssetRevision((revision) => revision + 1)
  }), [designId, loadCanvas])

  useEffect(() => {
    const element = surface.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const box = element.getBoundingClientRect()
      const pointX = event.clientX - box.left
      const pointY = event.clientY - box.top
      setView((previous) => {
        if (!event.ctrlKey && !event.metaKey) return { ...previous, x: previous.x - event.deltaX, y: previous.y - event.deltaY }
        const zoom = clampZoom(previous.zoom * Math.exp(-event.deltaY * 0.01))
        const scale = zoom / previous.zoom
        return { zoom, x: pointX - (pointX - previous.x) * scale, y: pointY - (pointY - previous.y) * scale }
      })
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const zoomBy = (factor: number): void => {
    const box = surface.current?.getBoundingClientRect()
    if (!box) return
    setView((previous) => {
      const zoom = clampZoom(previous.zoom * factor)
      const scale = zoom / previous.zoom
      return { zoom, x: box.width / 2 - (box.width / 2 - previous.x) * scale, y: box.height / 2 - (box.height / 2 - previous.y) * scale }
    })
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button > 1) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, moved: false }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const start = drag.current
    if (!start) return
    drag.current = { x: event.clientX, y: event.clientY, moved: true }
    setView((previous) => ({ ...previous, x: previous.x + event.clientX - start.x, y: previous.y + event.clientY - start.y }))
  }
  const onPointerUp = (): void => {
    if (drag.current && !drag.current.moved) setSelectedId(null)
    drag.current = null
  }

  const grid = 24 * view.zoom
  return (
    <main className="relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-void">
      <div ref={surface} className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        style={{
          backgroundImage: 'radial-gradient(var(--color-line) 1px, transparent 1px)',
          backgroundSize: `${grid}px ${grid}px`,
          backgroundPosition: `${view.x}px ${view.y}px`
        }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        {base && frames && (
          <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
            {frames.map((frame) => (
              <DesignFrameView key={frame.id} base={base} frame={frame} html={html[frame.id]} failed={failures[frame.id]}
                assetRevision={assetRevision} zoom={view.zoom} selected={selectedId === frame.id}
                streaming={activity?.streamingFrameId === frame.id ? activity.agentLabel : undefined} flash={flashes[frame.id] ?? 0}
                onSelect={() => setSelectedId(frame.id)} onRetry={() => loadFrame(frame.id)} />
            ))}
            {activity?.ghost && <GhostFrame ghost={activity.ghost} agentLabel={activity.agentLabel} status={activity.status} zoom={view.zoom} />}
          </div>
        )}
        {!designId && <p className="absolute inset-0 grid place-items-center font-mono text-xs text-faint">no design selected · create one in the sidebar</p>}
        {designId && !frames && !error && <p role="status" className="absolute inset-0 grid place-items-center font-mono text-xs text-dim"><span><StatusGlyph glyph="running" /> loading design</span></p>}
        {error && <p role="alert" className="absolute inset-x-0 top-4 text-center font-mono text-xs text-danger">✕ {error}</p>}
      </div>
      <footer className="flex h-8 shrink-0 items-center gap-1 border-t border-line bg-canvas px-3 font-mono text-[11px] text-dim">
        <button type="button" className={ZOOM_BUTTON} aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>[−]</button>
        <span className="w-12 text-center tabular-nums">{Math.round(view.zoom * 100)}%</span>
        <button type="button" className={ZOOM_BUTTON} aria-label="Zoom in" onClick={() => zoomBy(1.25)}>[+]</button>
        <button type="button" className={ZOOM_BUTTON} disabled={!frames?.length} onClick={() => frames && fit(frames)}>[fit]</button>
        <span aria-hidden="true" className="px-1 text-faint">·</span>
        <span>{frames?.length ?? 0} {frames?.length === 1 ? 'frame' : 'frames'}</span>
        {activity && <>
          <span aria-hidden="true" className="px-1 text-faint">·</span>
          <span role="status" className="flex min-w-0 items-center gap-1.5 text-accent">
            <StatusGlyph glyph="running" />
            <span className="truncate">{activity.agentLabel} · {activity.status ?? 'designing'}</span>
          </span>
        </>}
      </footer>
    </main>
  )
}
