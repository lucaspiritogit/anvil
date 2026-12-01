import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DesignFrame } from '@anvil/protocol/design'
import type { TaskImageAttachment } from '@anvil/protocol/types'
import { useStore } from '../../state/store'
import { StatusGlyph } from '../StatusGlyph'
import { cn } from '../../ui'
import { DesignFrameView, GhostFrame, type FramePointerReport } from './DesignFrameView'

const MIN_ZOOM = 0.1
const MAX_ZOOM = 2
const ZOOM_BUTTON = 'h-7 px-2 text-dim enabled:hover:bg-hover enabled:hover:text-fg disabled:text-faint focus-visible:outline focus-visible:outline-accent'

interface View { x: number; y: number; zoom: number }

const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

export function DesignCanvas(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const designId = useStore((state) => state.activeDesignId)
  const surface = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const [base, setBase] = useState<string | null>(null)
  const canvas = useStore((state) => state.designCanvas)
  const setDesignCanvas = useStore((state) => state.setDesignCanvas)
  const pageId = useStore((state) => state.designPageId)
  const setDesignPage = useStore((state) => state.setDesignPage)
  const focus = useStore((state) => state.designFocus)
  const focusDesignFrame = useStore((state) => state.focusDesignFrame)
  const activity = useStore((state) => state.designActivity)
  const setActivity = useStore((state) => state.setDesignActivity)
  const drafts = activity?.drafts
  const frames = useMemo(() => canvas ? canvas.frames.filter((frame) => frame.page === pageId && !drafts?.includes(frame.id)) : null, [canvas, pageId, drafts])
  const draftFrames = canvas?.frames.filter((frame) => frame.page === pageId && drafts?.includes(frame.id)) ?? []
  const lastDrafts = useRef<string[]>([])
  const fitted = useRef<string | null>(null)
  const focused = useRef(0)
  const [html, setHtml] = useState<Record<string, string>>({})
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [assetRevision, setAssetRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [flashes, setFlashes] = useState<Record<string, number>>({})
  const [pointing, setPointing] = useState(false)
  const selection = useStore((state) => state.designSelection)
  const setDesignSelection = useStore((state) => state.setDesignSelection)
  const setDesignHtml = useStore((state) => state.setDesignHtml)
  const receivePointer = useCallback((frame: DesignFrame, report: FramePointerReport): void => {
    const current = useStore.getState().designSelection
    const next = [
      ...(report.additive ? current.filter((entry) => entry.frameId !== frame.id) : []),
      ...report.selected.map((entry) => ({ ...entry, frameId: frame.id, frameName: frame.name }))
    ]
    if (JSON.stringify(next) !== JSON.stringify(current)) setDesignSelection(next)
  }, [setDesignSelection])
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

  const loadCanvas = useCallback(async (onlyMissing = false): Promise<void> => {
    if (!workspaceId || !designId) return
    const next = await window.anvil.designs.canvas(workspaceId, designId)
    for (const frame of next.frames) loadFrame(frame.id, onlyMissing)
    if (useStore.getState().activeDesignId === designId) setDesignCanvas(next)
  }, [workspaceId, designId, loadFrame, setDesignCanvas])

  useEffect(() => {
    setBase(null)
    setDesignCanvas(null)
    fitted.current = null
    focused.current = 0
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
      await loadCanvas()
      if (current) setBase(url)
    })().catch((cause: Error) => { if (current) setError(cause.message) })
    return () => { current = false }
  }, [workspaceId, designId, loadCanvas, setDesignCanvas, setActivity])

  useEffect(() => { setDesignHtml(html) }, [html, setDesignHtml])

  useEffect(() => {
    if (!frames || !pageId || fitted.current === pageId) return
    fitted.current = pageId
    if (frames.length) fit(frames)
    else setView({ x: 40, y: 40, zoom: 0.5 })
  }, [frames, pageId, fit])

  useEffect(() => {
    const frame = focus && focus.nonce !== focused.current ? canvas?.frames.find((entry) => entry.id === focus.frameId) : undefined
    if (!frame) return
    focused.current = focus!.nonce
    if (frame.page !== useStore.getState().designPageId) {
      fitted.current = frame.page
      setDesignPage(frame.page)
    }
    setSelectedId(frame.id)
    fit([frame])
  }, [focus, canvas, fit, setDesignPage])

  useEffect(() => {
    const target = activity?.ghost?.page ?? canvas?.frames.find((frame) => frame.id === activity?.streamingFrameId)?.page
    if (target && target !== useStore.getState().designPageId) setDesignPage(target)
  }, [activity?.ghost?.page, activity?.streamingFrameId, canvas, setDesignPage])

  useEffect(() => {
    if (drafts) {
      lastDrafts.current = drafts
      return
    }
    const revealed = lastDrafts.current.find((id) => canvas?.frames.some((frame) => frame.id === id))
    lastDrafts.current = []
    if (revealed) focusDesignFrame(revealed)
  }, [drafts, canvas, focusDesignFrame])

  useEffect(() => window.anvil.designs.onFrame((update) => {
    if (update.designId !== designId) return
    setHtml((previous) => ({ ...previous, [update.frameId]: update.html }))
    setFailures(({ [update.frameId]: _, ...rest }) => rest)
    if (update.flash) setFlashes((previous) => ({ ...previous, [update.frameId]: (previous[update.frameId] ?? 0) + 1 }))
  }), [designId])

  useEffect(() => window.anvil.designs.onActivity((change) => {
    if (change.designId === designId) setActivity(change.activity)
  }), [designId, setActivity])

  useEffect(() => window.anvil.designs.onChanged(({ designId: changed, paths }) => {
    if (changed !== designId) return
    if (!paths.length || paths.includes('canvas.json')) {
      loadCanvas(true).then(() => setError(null), (cause: Error) => setError(cause.message))
    }
    if (!paths.length || paths.some((path) => path !== 'canvas.json' && path !== 'tokens.json' && !path.startsWith('components/'))) setAssetRevision((revision) => revision + 1)
  }), [designId, loadCanvas])

  useEffect(() => {
    if (!workspaceId || !designId) return
    const onPaste = (event: ClipboardEvent): void => {
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return
      const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'))
      if (!files.length) return
      event.preventDefault()
      void (async () => {
        const images = await Promise.all(files.map(async (file, index) => ({
          filename: file.name || `pasted-${index + 1}`, mimeType: file.type as TaskImageAttachment['mimeType'], bytes: new Uint8Array(await file.arrayBuffer())
        })))
        const { frameIds } = await window.anvil.designs.addReferences(workspaceId, designId, images, true)
        setError(null)
        if (frameIds[0]) focusDesignFrame(frameIds[0])
      })().catch((cause: Error) => setError(cause.message))
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [workspaceId, designId, focusDesignFrame])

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
                pointing={pointing} picked={selection.filter((entry) => entry.frameId === frame.id)} onPointer={(report) => receivePointer(frame, report)}
                onSelect={() => setSelectedId(frame.id)} onRetry={() => loadFrame(frame.id)} />
            ))}
            {activity && draftFrames.map((frame) => <GhostFrame key={frame.id} ghost={frame} agentLabel={activity.agentLabel} status={activity.status} zoom={view.zoom} />)}
            {activity?.ghost && activity.ghost.page === pageId && <GhostFrame ghost={activity.ghost} agentLabel={activity.agentLabel} status={activity.status} zoom={view.zoom} />}
          </div>
        )}
        {!designId && <p className="absolute inset-0 grid place-items-center font-mono text-xs text-faint">no design selected · create one in the sidebar</p>}
        {frames?.length === 0 && !draftFrames.length && !(activity?.ghost?.page === pageId) && !error && <p className="pointer-events-none absolute inset-0 grid place-items-center font-mono text-xs text-faint">blank page · describe what to design, or paste a reference image</p>}
        {designId && !frames && !error && <p role="status" className="absolute inset-0 grid place-items-center font-mono text-xs text-dim"><span><StatusGlyph glyph="running" /> loading design</span></p>}
        {error && <p role="alert" className="absolute inset-x-0 top-4 text-center font-mono text-xs text-danger">✕ {error}</p>}
      </div>
      {designId && <div role="toolbar" aria-label="Canvas controls"
        className="absolute right-3 bottom-3 flex items-center border border-line-strong bg-canvas font-mono text-[11px] shadow-[0_4px_16px_rgb(0_0_0/0.35)]">
        <button type="button" className={cn(ZOOM_BUTTON, pointing && 'bg-overlay text-accent')} aria-pressed={pointing} disabled={!frames?.length}
          title="Point at elements in a frame to select them for the agent. Shift-click adds to the selection."
          onClick={() => setPointing((value) => !value)}>{selection.length ? `point · ${selection.length}` : 'point'}</button>
        <span aria-hidden="true" className="h-4 w-px bg-line" />
        <button type="button" className={ZOOM_BUTTON} disabled={!frames?.length} onClick={() => frames && fit(frames)}>fit</button>
        <button type="button" className={ZOOM_BUTTON} aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>−</button>
        <span className="w-10 text-center text-dim tabular-nums">{Math.round(view.zoom * 100)}%</span>
        <button type="button" className={ZOOM_BUTTON} aria-label="Zoom in" onClick={() => zoomBy(1.25)}>+</button>
      </div>}
    </main>
  )
}
