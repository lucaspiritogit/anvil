import type { JSX, PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesignActivity, DesignElementEdit, DesignFrame, DesignSelection } from '@anvil/protocol/design'
import { cn } from '../../ui'
import { AsciiWork } from './AsciiWork'
import { RESIZE_HANDLES, type ResizeHandle } from './frame-geometry'

const SEND_INTERVAL_MS = 150
const MAX_RECOVERIES = 5
const RECOVERY_WINDOW_MS = 3_000

export type CanvasTool = 'design' | 'interact'

type FrameTarget = Pick<DesignSelection, 'tag' | 'box' | 'source' | 'component' | 'inComponent' | 'textOnly' | 'offset'>
export interface FrameInspect {
  source: string
  container: boolean
  styles: Record<string, { value: string; inline: string }>
  attributes: Record<string, string>
}
export interface FramePointerReport {
  additive: boolean
  click: 'element' | 'frame' | null
  hover: FrameTarget | null
  selected: Array<Omit<DesignSelection, 'frameId' | 'frameName'>>
  inspect?: FrameInspect | null
}
export interface FrameTextEdit {
  source: string
  revision: string | null
  text: string
  child?: number
  slot?: string
}
export interface FrameElementEdit {
  revision: string | null
  operations: DesignElementEdit[]
  coalesce: boolean
}
export interface FrameCommand {
  id: number
  type: 'nudge' | 'remove' | 'duplicate' | 'flush' | 'preview' | 'style' | 'attribute'
  dx?: number
  dy?: number
  styles?: Record<string, string | null> | null
  name?: string
  value?: string | null
}
export interface FrameReselect {
  revision: string
  sources: string[]
}

export type GesturePhase = 'start' | 'move' | 'end' | 'cancel'
export interface GesturePoint { x: number; y: number; shiftKey: boolean; altKey: boolean; snapOff: boolean }

const HANDLE_CURSOR: Record<ResizeHandle, string> = {
  nw: 'nwse-resize', n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize', se: 'nwse-resize', s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize'
}

const isEmptyDocument = (html: string): boolean => {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return !body.children.length && !body.textContent?.trim()
}

export function DesignFrameView({ base, frame, html, revision, resync, failed, assetRevision, zoom, selected, streaming, working, flash, tool, escape, editRequest, picked, editable, command, reselect, onPointer, onPan, onSelect, onGesture, onRename, onRetry, onText, onEdit, onEditing }: {
  base: string
  frame: DesignFrame
  html: string | undefined
  revision: string | undefined
  resync: number
  failed: string | undefined
  assetRevision: number
  zoom: number
  selected: boolean
  streaming: string | undefined
  working: DesignActivity | undefined
  flash: number
  tool: CanvasTool
  escape: number
  editRequest: number
  picked: DesignSelection[]
  editable: boolean
  command: FrameCommand | null
  reselect: FrameReselect | undefined
  onPointer: (report: FramePointerReport) => void
  onPan: (deltaX: number, deltaY: number) => void
  onSelect: () => void
  onGesture: (handle: ResizeHandle | null, phase: GesturePhase, point: GesturePoint) => void
  onRename: (name: string) => void
  onRetry: () => void
  onText: (edit: FrameTextEdit) => void
  onEdit: (edit: FrameElementEdit) => void
  onEditing: (active: boolean) => void
}): JSX.Element {
  const iframe = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState(false)
  const [hovered, setHovered] = useState(false)
  const lastSent = useRef(0)
  const [hoverTarget, setHoverTarget] = useState<FrameTarget | null>(null)
  const reported = useRef('[]')
  const pickedTargets = JSON.stringify(picked.map(({ selector, source }) => ({ selector, source })))
  const [generation, setGeneration] = useState(0)
  const instance = `${assetRevision}:${generation}`
  const loadedInstance = useRef<string | null>(null)
  const recoveries = useRef({ count: 0, at: 0 })
  const [lost, setLost] = useState(false)
  const panFrom = useRef<{ x: number; y: number } | null>(null)
  const escaped = useRef(escape)
  const editRequested = useRef(editRequest)
  const textEditing = useRef(false)
  const [editingText, setEditingText] = useState(false)
  const [elementDrag, setElementDrag] = useState<string | null>(null)
  const [resizing, setResizing] = useState(false)
  const handleFrom = useRef({ x: 0, y: 0 })
  const commanded = useRef(command?.id ?? 0)
  const reselected = useRef<FrameReselect | undefined>(undefined)
  const editingChanged = useRef(onEditing)
  editingChanged.current = onEditing
  const dragging = useRef(false)
  const [renaming, setRenaming] = useState(false)
  const renameCancelled = useRef(false)
  const resizable = editable && !frame.locked

  useEffect(() => { if (!resizable) setRenaming(false) }, [resizable])

  const setTextEditing = useCallback((active: boolean): void => {
    if (textEditing.current === active) return
    textEditing.current = active
    setEditingText(active)
    editingChanged.current(active)
  }, [])
  useEffect(() => () => setTextEditing(false), [setTextEditing])

  const lockReason = (source: string | undefined): string | null =>
    frame.locked ? 'This frame is a locked baseline, so its elements cannot be edited.'
      : !editable ? 'The agent is writing this frame.'
        : source ? null : 'This element is not in the frame source, like the inside of a component. Edit the component or ask the agent.'

  const gesture = (handle: ResizeHandle | null) => {
    const point = (event: ReactPointerEvent): GesturePoint =>
      ({ x: event.clientX, y: event.clientY, shiftKey: event.shiftKey, altKey: event.altKey, snapOff: event.ctrlKey || event.metaKey })
    const finish = (phase: 'end' | 'cancel') => (event: ReactPointerEvent<HTMLElement>): void => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
      event.currentTarget.releasePointerCapture(event.pointerId)
      onGesture(handle, phase, point(event))
    }
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>): void => {
        event.stopPropagation()
        if (event.button !== 0 || !editable) {
          onSelect()
          return
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        onGesture(handle, 'start', point(event))
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>): void => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) onGesture(handle, 'move', point(event))
      },
      onPointerUp: finish('end'),
      onPointerCancel: finish('cancel')
    }
  }

  const recover = useCallback((): void => {
    const now = Date.now()
    const count = now - recoveries.current.at > RECOVERY_WINDOW_MS ? 1 : recoveries.current.count + 1
    recoveries.current = { count, at: now }
    if (count > MAX_RECOVERIES) {
      setLost(true)
      return
    }
    reported.current = '[]'
    panFrom.current = null
    if (dragging.current) {
      dragging.current = false
      onGesture(null, 'cancel', { x: 0, y: 0, shiftKey: false, altKey: false, snapOff: false })
    }
    setTextEditing(false)
    setElementDrag(null)
    setLoaded(false)
    setHoverTarget(null)
    setGeneration((value) => value + 1)
  }, [onGesture, setTextEditing])

  const reload = (): void => {
    recoveries.current = { count: 0, at: 0 }
    setLost(false)
    recover()
  }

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
      if (event.data?.type === 'anvil:key') {
        const { event: type, ...init } = event.data as KeyboardEventInit & { event: string }
        if (type === 'keydown' || type === 'keyup') iframe.current.dispatchEvent(new KeyboardEvent(type, { ...init, bubbles: true, cancelable: true }))
        return
      }
      if (event.data?.type === 'anvil:pan') {
        const { phase, screenX, screenY } = event.data as { phase: string; screenX: number; screenY: number }
        const from = panFrom.current
        if (phase !== 'start' && from) onPan(screenX - from.x, screenY - from.y)
        panFrom.current = phase === 'end' ? null : phase === 'start' || from ? { x: screenX, y: screenY } : null
        return
      }
      if (event.data?.type === 'anvil:drag' && event.data.target === 'element') {
        const { phase, kind } = event.data as { phase: unknown; kind: unknown }
        setElementDrag((phase === 'start' || phase === 'move') && typeof kind === 'string' ? kind : null)
        return
      }
      if (event.data?.type === 'anvil:drop' || event.data?.type === 'anvil:resize') {
        const { revision: edited, operations } = event.data as { revision: unknown; operations: unknown }
        if (!Array.isArray(operations) || !operations.length || operations.length > 100) return
        onEdit({ revision: typeof edited === 'string' ? edited : null, operations: operations as DesignElementEdit[], coalesce: event.data.nudge === true })
        return
      }
      if (event.data?.type === 'anvil:drag') {
        const { phase, screenX, screenY, shiftKey, altKey, ctrlKey, metaKey } = event.data as { phase: GesturePhase; screenX: number; screenY: number; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }
        if (phase !== 'start' && !dragging.current) return
        dragging.current = phase === 'start' || phase === 'move'
        onGesture(null, phase, { x: screenX, y: screenY, shiftKey, altKey, snapOff: ctrlKey || metaKey })
        return
      }
      if (event.data?.type === 'anvil:unload') {
        recover()
        return
      }
      if (event.data?.type === 'anvil:editing') {
        setTextEditing(event.data.active === true)
        return
      }
      if (event.data?.type === 'anvil:text') {
        const { source, revision: edited, text, child, slot } = event.data as Record<string, unknown>
        if (typeof source !== 'string' || typeof text !== 'string') return
        onText({
          source, text, revision: typeof edited === 'string' ? edited : null,
          ...(typeof child === 'number' ? { child } : {}), ...(typeof slot === 'string' ? { slot } : {})
        })
        return
      }
      if (event.data?.type !== 'anvil:pointer') return
      const report = event.data as FramePointerReport
      setHoverTarget(report.hover)
      reported.current = JSON.stringify(report.selected.map(({ selector, source }) => ({ selector, source })))
      onPointer(report)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [onPointer, onPan, onGesture, onText, onEdit, recover, setTextEditing, frame.width])

  useEffect(() => {
    if (loaded) iframe.current?.contentWindow?.postMessage({ type: 'anvil:mode', mode: tool, editable: resizable }, '*')
    if (tool !== 'design') setHoverTarget(null)
  }, [loaded, tool, resizable])

  useEffect(() => {
    if (escape === escaped.current) return
    escaped.current = escape
    if (loaded && picked.length) iframe.current?.contentWindow?.postMessage({ type: 'anvil:escape' }, '*')
  }, [escape, loaded, picked.length])

  useEffect(() => {
    if (editRequest === editRequested.current) return
    editRequested.current = editRequest
    if (!loaded || tool !== 'design' || !resizable || picked.length !== 1) return
    iframe.current?.focus()
    iframe.current?.contentWindow?.postMessage({ type: 'anvil:edit' }, '*')
  }, [editRequest, loaded, tool, resizable, picked.length])

  useEffect(() => {
    if (!command || command.id === commanded.current) return
    commanded.current = command.id
    if (!loaded || tool !== 'design' || !resizable || !picked.length) return
    iframe.current?.contentWindow?.postMessage({ type: 'anvil:command', command: command.type, dx: command.dx, dy: command.dy, styles: command.styles, name: command.name, value: command.value }, '*')
  }, [command, loaded, tool, resizable, picked.length])

  useEffect(() => {
    if (!loaded || pickedTargets === reported.current) return
    reported.current = pickedTargets
    iframe.current?.contentWindow?.postMessage({ type: 'anvil:select', targets: JSON.parse(pickedTargets) as unknown[] }, '*')
  }, [loaded, pickedTargets])
  const directory = frame.file.includes('/') ? frame.file.slice(0, frame.file.lastIndexOf('/') + 1) : './'

  useEffect(() => { setLoaded(false) }, [assetRevision])

  useEffect(() => {
    if (!loaded || html === undefined) return
    const send = (): void => {
      lastSent.current = Date.now()
      const select = reselect && reselect !== reselected.current && reselect.revision === revision ? reselect.sources : undefined
      if (select) reselected.current = reselect
      iframe.current?.contentWindow?.postMessage({ type: 'anvil:frame', html, base: directory, revision, select }, '*')
    }
    const wait = lastSent.current + SEND_INTERVAL_MS - Date.now()
    if (wait <= 0) {
      send()
      return
    }
    const timer = setTimeout(send, wait)
    return () => clearTimeout(timer)
  }, [loaded, html, directory, revision, resync, reselect])

  const postToFrame = (message: Record<string, unknown>): void => iframe.current?.contentWindow?.postMessage(message, '*')
  const elementHandle = (handle: ResizeHandle) => {
    const send = (phase: GesturePhase, event: ReactPointerEvent): void => postToFrame({
      type: 'anvil:handle', phase, handle, shiftKey: event.shiftKey,
      dx: (event.clientX - handleFrom.current.x) / zoom, dy: (event.clientY - handleFrom.current.y) / zoom
    })
    const finish = (phase: 'end' | 'cancel') => (event: ReactPointerEvent<HTMLElement>): void => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
      event.currentTarget.releasePointerCapture(event.pointerId)
      setResizing(false)
      send(phase, event)
    }
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>): void => {
        event.stopPropagation()
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        handleFrom.current = { x: event.clientX, y: event.clientY }
        setResizing(true)
        send('start', event)
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>): void => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) send('move', event)
      },
      onPointerUp: finish('end'),
      onPointerCancel: finish('cancel'),
      onDoubleClick: (): void => postToFrame({ type: 'anvil:handle', phase: 'reset', handle })
    }
  }

  const pixel = 1 / zoom
  const empty = html !== undefined && isEmptyDocument(html)
  return (
    <div className="absolute" data-element-drag={elementDrag ?? undefined} style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      {renaming ? (
        <input autoFocus aria-label={`Rename ${frame.name}`} defaultValue={frame.name} maxLength={200}
          className="absolute bottom-full left-0 mb-[0.4em] border-0 bg-canvas p-0 font-mono text-fg outline outline-accent"
          style={{ fontSize: 11 * pixel, width: Math.max(frame.width, 160 * pixel), outlineWidth: pixel }}
          onFocus={(event) => event.currentTarget.select()}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            renameCancelled.current = event.key === 'Escape'
            event.currentTarget.blur()
          }}
          onBlur={(event) => {
            if (!renameCancelled.current) onRename(event.currentTarget.value)
            renameCancelled.current = false
            setRenaming(false)
          }} />
      ) : <button type="button" {...gesture(null)} onDoubleClick={() => { if (resizable) setRenaming(true) }}
        className={cn('absolute bottom-full left-0 flex max-w-full items-baseline gap-[0.6em] truncate pb-[0.4em] font-mono whitespace-pre select-none', selected ? 'text-accent' : 'text-dim hover:text-fg')}
        style={{ fontSize: 11 * pixel, maxWidth: frame.width }} aria-pressed={selected}>
        <span className="truncate">{frame.name}</span>
        {frame.locked && <span className="shrink-0 text-faint" title="Locked baseline captured from the running app">locked</span>}
        {streaming
          ? <span className="design-chip-in shrink-0 text-accent">{streaming} is designing<span className="design-ellipsis">...</span></span>
          : <span className="text-faint">{frame.width}×{frame.height}</span>}
      </button>}
      {failed || lost ? (
        <div role="alert" className="grid size-full place-items-center border-dashed border-line-strong bg-canvas text-center font-mono text-dim"
          style={{ borderWidth: pixel, fontSize: 12 * pixel }}>
          <span>
            ✕ {failed ?? 'this frame keeps navigating away from the canvas'}
            <br />
            <button type="button" className="mt-[0.8em] text-fg underline" onClick={failed ? onRetry : reload}>{failed ? 'retry' : 'reload'}</button>
          </span>
        </div>
      ) : (
        <iframe key={instance} ref={iframe} src={`${base}__frame`} sandbox="allow-scripts"
          onLoad={() => {
            if (loadedInstance.current === instance) {
              recover()
              return
            }
            loadedInstance.current = instance
            setLoaded(true)
          }}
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
      {!streaming && working?.targets.filter((target) => target.frameId === frame.id).map((target) => (
        <div key={target.selector} role="status" aria-label={`${working.agentLabel} is editing this element`} data-element-working="" className="pointer-events-none absolute"
          style={{ left: target.box.x, top: target.box.y, width: target.box.width, height: target.box.height, outline: `${pixel}px dashed var(--color-accent)` }}>
          <AsciiWork width={target.box.width} height={target.box.height} zoom={zoom} />
          <span className="design-chip-in absolute bottom-full left-0 bg-accent px-[0.4em] font-mono whitespace-nowrap text-canvas"
            style={{ fontSize: 10 * pixel }}>{working.agentLabel} is editing<span className="design-ellipsis">...</span></span>
        </div>
      ))}
      {flash > 0 && !streaming && (
        <div key={flash} aria-hidden="true" className="design-flash pointer-events-none absolute inset-0"
          style={{ outline: `${2 * pixel}px solid var(--color-accent)` }} />
      )}
      {tool === 'design' && hoverTarget && !elementDrag && !resizing && (
        <div aria-hidden="true" data-element-hover="" className="pointer-events-none absolute"
          style={{
            left: hoverTarget.box.x, top: hoverTarget.box.y, width: hoverTarget.box.width, height: hoverTarget.box.height,
            ...(lockReason(hoverTarget.source)
              ? { outline: `${pixel}px dashed var(--color-dim)` }
              : { outline: `${pixel}px solid color-mix(in srgb, var(--color-accent) 70%, transparent)`, background: 'color-mix(in srgb, var(--color-accent) 8%, transparent)' })
          }} />
      )}
      {tool === 'design' && picked.map((entry) => {
        const reason = lockReason(entry.source)
        return (
          <div key={entry.selector} data-element-selection={entry.component ?? entry.tag} data-locked={reason ? '' : undefined} className="pointer-events-none absolute"
            style={{ left: entry.box.x, top: entry.box.y, width: entry.box.width, height: entry.box.height, outline: reason ? `${2 * pixel}px dashed var(--color-dim)` : `${2 * pixel}px solid var(--color-accent)` }}>
            <span title={reason ?? undefined} onPointerDown={reason ? (event) => event.stopPropagation() : undefined}
              className={cn('absolute bottom-full left-0 px-[0.4em] font-mono whitespace-nowrap text-canvas', reason ? 'pointer-events-auto bg-dim' : 'bg-accent')}
              style={{ fontSize: 10 * pixel }}>{entry.component ?? entry.tag}{reason && ' · locked'}</span>
            {!reason && resizable && entry.offset && !elementDrag && (
              <button type="button" data-reset-offset="" title="Reset offset: put the element back where the layout places it"
                className="pointer-events-auto absolute bottom-full right-0 z-10 bg-accent px-[0.4em] font-mono whitespace-nowrap text-canvas"
                style={{ fontSize: 10 * pixel }} onPointerDown={(event) => event.stopPropagation()}
                onClick={() => postToFrame({ type: 'anvil:command', command: 'resetOffset' })}>reset offset</button>
            )}
            {resizing && (
              <span data-element-size="" className="absolute top-full left-1/2 -translate-x-1/2 bg-accent px-[0.4em] font-mono whitespace-nowrap text-canvas tabular-nums"
                style={{ fontSize: 10 * pixel, marginTop: 4 * pixel }}>{entry.box.width} × {entry.box.height}</span>
            )}
            {!reason && resizable && picked.length === 1 && !editingText && (!elementDrag || elementDrag === 'resize') && RESIZE_HANDLES
              .filter((handle) => handle.length === 2
                ? Math.min(entry.box.width, entry.box.height) >= 12 * pixel
                : (handle === 'n' || handle === 's' ? entry.box.width : entry.box.height) >= 20 * pixel)
              .map((handle) => (
                <div key={handle} role="presentation" data-element-handle={handle} {...elementHandle(handle)}
                  className="pointer-events-auto absolute touch-none border-accent bg-canvas"
                  style={{
                    width: 6 * pixel, height: 6 * pixel, borderWidth: pixel, cursor: HANDLE_CURSOR[handle],
                    left: handle.includes('w') ? -7 * pixel : handle.includes('e') ? entry.box.width + pixel : entry.box.width / 2 - 3 * pixel,
                    top: handle.includes('n') ? -7 * pixel : handle.includes('s') ? entry.box.height + pixel : entry.box.height / 2 - 3 * pixel
                  }} />
              ))}
          </div>
        )
      })}
      {!streaming && (selected || hovered) && (
        <div aria-hidden="true" className="pointer-events-none absolute"
          style={selected
            ? { inset: 0, outline: `${2 * pixel}px solid var(--color-accent)`, outlineOffset: -pixel }
            : { inset: 0, outline: `${pixel}px solid color-mix(in srgb, var(--color-accent) 55%, transparent)` }} />
      )}
      {selected && resizable && RESIZE_HANDLES.map((handle) => (
        <div key={handle} role="presentation" data-resize-handle={handle} {...gesture(handle)}
          className="absolute touch-none border-accent bg-canvas"
          style={{
            width: 8 * pixel, height: 8 * pixel, borderWidth: pixel, cursor: HANDLE_CURSOR[handle],
            left: handle.includes('w') ? -4 * pixel : handle.includes('e') ? frame.width - 4 * pixel : frame.width / 2 - 4 * pixel,
            top: handle.includes('n') ? -4 * pixel : handle.includes('s') ? frame.height - 4 * pixel : frame.height / 2 - 4 * pixel
          }} />
      ))}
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
