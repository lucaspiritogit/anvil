import type { DragEvent as ReactDragEvent, JSX, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DesignElementEdit, DesignFrame, DesignFramePatch, DesignHistoryState } from '@anvil/protocol/design'
import type { TaskImageAttachment } from '@anvil/protocol/types'
import { useStore } from '../../state/store'
import { draggingFiles, droppedDesignBundle } from '../../state/design-bundle-file'
import { StatusGlyph } from '../StatusGlyph'
import { cn } from '../../ui'
import { DeleteConfirmationDialog } from '../DeleteConfirmationDialog'
import type { FrameAnchor } from './DesignDock'
import { DesignInspector } from './DesignInspector'
import { DesignFrameView, GhostFrame, type CanvasTool, type FrameCommand, type FrameInspect, type FramePointerReport, type FrameReselect, type FrameTextEdit, type GesturePhase, type GesturePoint } from './DesignFrameView'
import { resizeRect, roundRect, snapRect, type Guide, type Rect, type ResizeHandle } from './frame-geometry'

const MIN_ZOOM = 0.1
const MAX_ZOOM = 2
const DRAG_THRESHOLD = 3
const SNAP_DISTANCE = 6
const NUDGE_COMMIT_MS = 300
const DOCK_INSET = 170
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const TOOLS: Array<{ id: CanvasTool; label: string; key: string; title: string }> = [
  { id: 'design', label: 'design', key: 'v', title: 'Design (V): click elements in a frame to select them. Drag moves or reorders, Alt-drag and arrow keys offset, double-click or Enter edits text, Shift-click adds, Escape selects the parent.' },
  { id: 'interact', label: 'interact', key: 'i', title: 'Interact (I): use the mockup with its own hover states, scripts and inputs.' }
]
const ZOOM_BUTTON = 'h-7 px-2 text-dim enabled:hover:bg-hover enabled:hover:text-fg disabled:text-faint focus-visible:outline focus-visible:outline-accent'

interface View { x: number; y: number; zoom: number }
interface Gesture {
  frameId: string
  handle: ResizeHandle | null
  start: { x: number; y: number }
  origin: Rect
  rect: Rect
  copy: boolean
  moved: boolean
}

const rectOf = ({ x, y, width, height }: Rect): Rect => ({ x, y, width, height })

const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

export function DesignCanvas({ overlay }: { overlay?: (anchor: FrameAnchor | null) => ReactNode }): JSX.Element {
  const inset = overlay ? DOCK_INSET : 0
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
  const importDesign = useStore((state) => state.importDesign)
  const importBlocked = useStore((state) => state.designTransfer.busy !== null || Boolean(state.designActivity))
  const drafts = activity?.drafts
  const frames = useMemo(() => canvas ? canvas.frames.filter((frame) => frame.page === pageId && !drafts?.includes(frame.id)) : null, [canvas, pageId, drafts])
  const draftFrames = canvas?.frames.filter((frame) => frame.page === pageId && drafts?.includes(frame.id)) ?? []
  const lastDrafts = useRef<string[]>([])
  const fitted = useRef<string | null>(null)
  const focused = useRef(0)
  const [html, setHtml] = useState<Record<string, string>>({})
  const [revisions, setRevisions] = useState<Record<string, string | undefined>>({})
  const [resyncs, setResyncs] = useState<Record<string, number>>({})
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [assetRevision, setAssetRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const setDesignFrameId = useStore((state) => state.setDesignFrameId)
  useEffect(() => { setDesignFrameId(selectedId) }, [selectedId, setDesignFrameId])
  useEffect(() => () => setDesignFrameId(null), [setDesignFrameId])
  const [flashes, setFlashes] = useState<Record<string, number>>({})
  const [tool, setTool] = useState<CanvasTool>('design')
  const [escape, setEscape] = useState(0)
  const [editRequest, setEditRequest] = useState(0)
  const [command, setCommand] = useState<FrameCommand | null>(null)
  const [reselects, setReselects] = useState<Record<string, FrameReselect>>({})
  const textEditing = useRef<string | null>(null)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const selection = useStore((state) => state.designSelection)
  const setDesignSelection = useStore((state) => state.setDesignSelection)
  const setDesignHtml = useStore((state) => state.setDesignHtml)
  const inspectorSlot = useStore((state) => state.designInspectorSlot)
  const [inspected, setInspected] = useState<(FrameInspect & { frameId: string }) | null>(null)
  const receivePointer = useCallback((frame: DesignFrame, report: FramePointerReport): void => {
    const current = useStore.getState().designSelection
    const next = [
      ...(report.additive ? current.filter((entry) => entry.frameId !== frame.id) : []),
      ...report.selected.map((entry) => ({ ...entry, frameId: frame.id, frameName: frame.name }))
    ]
    if (JSON.stringify(next) !== JSON.stringify(current)) setDesignSelection(next)
    if (report.click) setSelectedId(report.click === 'frame' ? frame.id : null)
    if (report.inspect === undefined) return
    const inspect = report.inspect ? { ...report.inspect, frameId: frame.id } : null
    setInspected((previous) => inspect
      ? JSON.stringify(previous) === JSON.stringify(inspect) ? previous : inspect
      : previous?.frameId === frame.id ? null : previous)
  }, [setDesignSelection])
  const panBy = useCallback((deltaX: number, deltaY: number): void => {
    setView((previous) => ({ ...previous, x: previous.x + deltaX, y: previous.y + deltaY }))
  }, [])
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<View>({ x: 40, y: 40, zoom: 0.5 })
  const viewRef = useRef(view)
  viewRef.current = view
  const gesture = useRef<Gesture | null>(null)
  const held = useRef(new Map<string, DesignFramePatch>())
  const pendingNudge = useRef<{ frameId: string; timer: ReturnType<typeof setTimeout>; flush: () => void } | null>(null)
  const [guides, setGuides] = useState<Guide[]>([])
  const [copyRect, setCopyRect] = useState<Rect | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [history, setHistory] = useState<DesignHistoryState>({ undo: 0, redo: 0 })
  const stepping = useRef(false)
  const nudgedAt = useRef(0)
  const saving = useRef<Promise<void>>(Promise.resolve())

  const fit = useCallback((list: DesignFrame[]): void => {
    const box = surface.current?.getBoundingClientRect()
    if (!box || !list.length) return
    const left = Math.min(...list.map((frame) => frame.x))
    const top = Math.min(...list.map((frame) => frame.y))
    const width = Math.max(...list.map((frame) => frame.x + frame.width)) - left
    const height = Math.max(...list.map((frame) => frame.y + frame.height)) - top
    const room = Math.max(box.height - inset, 200)
    const zoom = clampZoom(Math.min((box.width - 80) / width, (room - 100) / height, 1))
    setView({ zoom, x: (box.width - width * zoom) / 2 - left * zoom, y: (room - height * zoom) / 2 - top * zoom })
  }, [inset])

  const loadFrame = useCallback(async (frameId: string, onlyMissing = false): Promise<void> => {
    if (!workspaceId || !designId) return
    await window.anvil.designs.frameHtml(workspaceId, designId, frameId).then(({ html: content, revision }) => {
      let kept = false
      setHtml((previous) => {
        kept = onlyMissing && frameId in previous
        return kept ? previous : { ...previous, [frameId]: content }
      })
      setRevisions((previous) => kept ? previous : { ...previous, [frameId]: revision })
      setFailures(({ [frameId]: _, ...rest }) => rest)
    }, (cause: Error) => setFailures((previous) => ({ ...previous, [frameId]: cause.message })))
  }, [workspaceId, designId])

  const commitEdit = useCallback((frameId: string, revision: string | null, operations: DesignElementEdit[], reselect: boolean, coalesce = false): void => {
    if (!workspaceId || !designId) return
    const resync = (): void => setResyncs((previous) => ({ ...previous, [frameId]: (previous[frameId] ?? 0) + 1 }))
    const current = (): boolean => useStore.getState().activeDesignId === designId
    if (!revision) {
      setError('This frame is still being written. Edit it again when it finishes.')
      void loadFrame(frameId).then(resync)
      return
    }
    const previous = saving.current
    saving.current = window.anvil.designs.editElement({ workspaceId, designId, frameId, revision, operations, ...(coalesce ? { coalesce } : {}) }).then((result) => {
      if (!current()) return
      setHistory(result.history)
      setHtml((previous) => ({ ...previous, [frameId]: result.html }))
      setRevisions((previous) => ({ ...previous, [frameId]: result.revision }))
      if (reselect) {
        const sources = Array.from(new Set(result.targets.filter((target): target is string => target !== null)))
        setReselects((previous) => ({ ...previous, [frameId]: { revision: result.revision, sources } }))
      }
      setError(null)
      resync()
    }, (cause: Error) => {
      if (!current()) return
      setError(cause.message)
      void loadFrame(frameId).then(resync)
    }).then(() => previous)
  }, [workspaceId, designId, loadFrame])

  const commitText = useCallback((frameId: string, { source: target, revision, text, child, slot }: FrameTextEdit): void => {
    commitEdit(frameId, revision, [{ type: 'setText', target, text, ...(child === undefined ? {} : { child }), ...(slot === undefined ? {} : { slot }) }], false)
  }, [commitEdit])

  const loadCanvas = useCallback(async (onlyMissing = false): Promise<void> => {
    if (!workspaceId || !designId) return
    const next = await window.anvil.designs.canvas(workspaceId, designId)
    for (const frame of next.frames) void loadFrame(frame.id, onlyMissing)
    if (useStore.getState().activeDesignId !== designId) return
    setDesignCanvas({ ...next, frames: next.frames.map((frame) => held.current.has(frame.id) ? { ...frame, ...held.current.get(frame.id) } : frame) })
  }, [workspaceId, designId, loadFrame, setDesignCanvas])

  const patchFrame = useCallback((frameId: string, patch: DesignFramePatch): void => {
    const current = useStore.getState().designCanvas
    if (current) setDesignCanvas({ ...current, frames: current.frames.map((frame) => frame.id === frameId ? { ...frame, ...patch } : frame) })
  }, [setDesignCanvas])

  const commitFrame = useCallback((frameId: string, patch: DesignFramePatch, coalesce = false): void => {
    if (!workspaceId || !designId) return
    const token = { ...held.current.get(frameId), ...patch }
    held.current.set(frameId, token)
    patchFrame(frameId, patch)
    window.anvil.designs.updateFrame(workspaceId, designId, frameId, patch, coalesce).then((result) => {
      if (held.current.get(frameId) === token) held.current.delete(frameId)
      if (useStore.getState().activeDesignId !== designId) return
      setHistory(result.history)
      setError(null)
    }, (cause: Error) => {
      if (held.current.get(frameId) === token) held.current.delete(frameId)
      if (useStore.getState().activeDesignId !== designId) return
      setError(cause.message)
      void loadCanvas(true).catch(() => {})
    })
  }, [workspaceId, designId, patchFrame, loadCanvas])

  const editableFrame = useCallback((frameId: string | null): DesignFrame | null => {
    const state = useStore.getState()
    const frame = frameId ? state.designCanvas?.frames.find((entry) => entry.id === frameId) : undefined
    if (!frame || frame.page !== state.designPageId) return null
    if (state.designActivity?.streamingFrameId === frame.id || state.designActivity?.drafts.includes(frame.id)) return null
    return frame
  }, [])

  const endGesture = useCallback((cancelled: boolean): void => {
    const current = gesture.current
    gesture.current = null
    setGuides([])
    setCopyRect(null)
    if (!current?.moved) return
    const { frameId, handle, origin, rect } = current
    if (current.copy) {
      if (cancelled || !workspaceId || !designId) return
      void (async () => {
        const { frame: copy } = await window.anvil.designs.duplicateFrame(workspaceId, designId, frameId)
        const position = { x: rect.x, y: rect.y }
        held.current.set(copy.id, position)
        let stacks: DesignHistoryState
        try {
          stacks = (await window.anvil.designs.updateFrame(workspaceId, designId, copy.id, position)).history
          await loadCanvas(true)
        } finally {
          held.current.delete(copy.id)
        }
        if (useStore.getState().activeDesignId !== designId) return
        setHistory(stacks)
        setSelectedId(copy.id)
        setError(null)
      })().catch((cause: Error) => setError(cause.message))
      return
    }
    if (cancelled) {
      held.current.delete(frameId)
      patchFrame(frameId, origin)
      return
    }
    commitFrame(frameId, handle ? rect : { x: rect.x, y: rect.y })
  }, [workspaceId, designId, loadCanvas, patchFrame, commitFrame])

  const onGesture = useCallback((frameId: string, handle: ResizeHandle | null, phase: GesturePhase, point: GesturePoint): void => {
    if (phase === 'start') {
      if (gesture.current) endGesture(true)
      const frame = editableFrame(frameId)
      if (!frame || (handle && frame.locked)) return
      pendingNudge.current?.flush()
      setSelectedId(frame.id)
      gesture.current = { frameId, handle, start: { x: point.x, y: point.y }, origin: rectOf(frame), rect: rectOf(frame), copy: !handle && point.altKey, moved: false }
      return
    }
    const current = gesture.current
    if (!current || current.frameId !== frameId) return
    if (phase !== 'move') {
      endGesture(phase === 'cancel')
      return
    }
    if (!editableFrame(frameId)) {
      endGesture(true)
      return
    }
    const screenX = point.x - current.start.x
    const screenY = point.y - current.start.y
    if (!current.moved && Math.hypot(screenX, screenY) < DRAG_THRESHOLD) return
    current.moved = true
    const zoom = viewRef.current.zoom
    let deltaX = screenX / zoom
    let deltaY = screenY / zoom
    if (!handle && point.shiftKey) {
      if (Math.abs(deltaX) >= Math.abs(deltaY)) deltaY = 0
      else deltaX = 0
    }
    const free = handle ? resizeRect(current.origin, handle, deltaX, deltaY) : { ...current.origin, x: current.origin.x + deltaX, y: current.origin.y + deltaY }
    const state = useStore.getState()
    const others = point.snapOff ? [] : (state.designCanvas?.frames ?? [])
      .filter((frame) => frame.page === state.designPageId && !state.designActivity?.drafts.includes(frame.id) && (current.copy || frame.id !== frameId))
      .map((frame) => frame.id === frameId ? current.origin : rectOf(frame))
    const snapped = snapRect(free, handle, others, SNAP_DISTANCE / zoom)
    current.rect = roundRect(snapped.rect)
    setGuides(snapped.guides)
    if (current.copy) {
      setCopyRect(current.rect)
      return
    }
    held.current.set(frameId, current.rect)
    patchFrame(frameId, current.rect)
  }, [editableFrame, endGesture, patchFrame])

  const nudge = (frame: DesignFrame, deltaX: number, deltaY: number): void => {
    const pending = pendingNudge.current
    if (pending && pending.frameId !== frame.id) pending.flush()
    else if (pending) clearTimeout(pending.timer)
    const position = { x: Math.round(frame.x + deltaX), y: Math.round(frame.y + deltaY) }
    held.current.set(frame.id, { ...held.current.get(frame.id), ...position })
    patchFrame(frame.id, position)
    const flush = (): void => {
      if (pendingNudge.current?.flush !== flush) return
      clearTimeout(pendingNudge.current.timer)
      pendingNudge.current = null
      commitFrame(frame.id, position, true)
    }
    pendingNudge.current = { frameId: frame.id, flush, timer: setTimeout(flush, NUDGE_COMMIT_MS) }
  }

  const duplicate = (frame: DesignFrame): void => {
    if (!workspaceId || !designId) return
    void (async () => {
      const { frame: copy, history: stacks } = await window.anvil.designs.duplicateFrame(workspaceId, designId, frame.id)
      await loadCanvas(true)
      if (useStore.getState().activeDesignId !== designId) return
      setHistory(stacks)
      setError(null)
      setSelectedId(copy.id)
      const box = surface.current?.getBoundingClientRect()
      const { x, y, zoom } = viewRef.current
      const visible = box && copy.x * zoom + x < box.width && (copy.x + copy.width) * zoom + x > 0 && copy.y * zoom + y < box.height && (copy.y + copy.height) * zoom + y > 0
      if (!visible) focusDesignFrame(copy.id)
    })().catch((cause: Error) => setError(cause.message))
  }

  const rename = (frame: DesignFrame, value: string): void => {
    const name = value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200)
    if (!name || name === frame.name || frame.locked || !editableFrame(frame.id)) return
    commitFrame(frame.id, { name })
    const picked = useStore.getState().designSelection
    if (picked.some((entry) => entry.frameId === frame.id)) setDesignSelection(picked.map((entry) => entry.frameId === frame.id ? { ...entry, frameName: name } : entry))
  }

  const removeFrame = async (frameId: string): Promise<void> => {
    if (!workspaceId || !designId) return
    pendingNudge.current?.flush()
    const stacks = await window.anvil.designs.deleteFrame(workspaceId, designId, frameId)
    held.current.delete(frameId)
    const state = useStore.getState()
    if (state.activeDesignId !== designId) return
    setHistory(stacks)
    if (state.designCanvas) setDesignCanvas({ ...state.designCanvas, frames: state.designCanvas.frames.filter((frame) => frame.id !== frameId) })
    if (state.designSelection.some((entry) => entry.frameId === frameId)) setDesignSelection(state.designSelection.filter((entry) => entry.frameId !== frameId))
    setSelectedId((current) => current === frameId ? null : current)
  }

  const step = (direction: 'undo' | 'redo'): void => {
    if (!workspaceId || !designId || stepping.current || gesture.current) return
    stepping.current = true
    void (async () => {
      pendingNudge.current?.flush()
      if (Date.now() - nudgedAt.current < 400) {
        nudgedAt.current = 0
        setCommand((previous) => ({ id: (previous?.id ?? 0) + 1, type: 'flush' }))
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
      await saving.current
      const result = await window.anvil.designs[direction](workspaceId, designId)
      if (useStore.getState().activeDesignId !== designId) return
      setHistory(result.history)
      setError(result.applied ? null : result.message ?? null)
      const frameId = result.frameId
      if (!result.applied || !frameId) return
      if (result.removed) {
        held.current.delete(frameId)
        const picked = useStore.getState().designSelection
        if (picked.some((entry) => entry.frameId === frameId)) setDesignSelection(picked.filter((entry) => entry.frameId !== frameId))
        setSelectedId((current) => current === frameId ? null : current)
        await loadCanvas(true)
        return
      }
      const { html: content, revision, targets } = result
      if (content !== undefined && revision !== undefined) {
        setHtml((previous) => ({ ...previous, [frameId]: content }))
        setRevisions((previous) => ({ ...previous, [frameId]: revision }))
        setResyncs((previous) => ({ ...previous, [frameId]: (previous[frameId] ?? 0) + 1 }))
      }
      if (targets && revision !== undefined) {
        setReselects((previous) => ({ ...previous, [frameId]: { revision, sources: targets } }))
        return
      }
      held.current.delete(frameId)
      await loadCanvas(true)
      if (useStore.getState().activeDesignId !== designId) return
      const picked = useStore.getState().designSelection
      if (picked.length) setDesignSelection([])
      setSelectedId(frameId)
    })().catch((cause: Error) => {
      if (useStore.getState().activeDesignId === designId) setError(cause.message)
    }).finally(() => { stepping.current = false })
  }

  const keys = useRef({ selectedId, nudge, duplicate, tool, step })
  keys.current = { selectedId, nudge, duplicate, tool, step }

  useEffect(() => {
    setBase(null)
    setDesignCanvas(null)
    fitted.current = null
    focused.current = 0
    setHtml({})
    setRevisions({})
    setReselects({})
    setCommand(null)
    setInspected(null)
    setFailures({})
    textEditing.current = null
    setSelectedId(null)
    setActivity(null)
    setError(null)
    setDeletingId(null)
    setHistory({ undo: 0, redo: 0 })
    setGuides([])
    setCopyRect(null)
    gesture.current = null
    held.current.clear()
    if (!workspaceId || !designId) return
    let current = true
    void window.anvil.designs.activity(workspaceId, designId).then((value) => { if (current) setActivity(value) }, () => {})
    void window.anvil.designs.history(workspaceId, designId).then((value) => { if (current) setHistory(value) }, () => {})
    void (async () => {
      const url = await window.anvil.designs.open(workspaceId, designId)
      await loadCanvas()
      if (current) setBase(url)
    })().catch((cause: Error) => { if (current) setError(cause.message) })
    return () => {
      current = false
      pendingNudge.current?.flush()
    }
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
    setRevisions((previous) => ({ ...previous, [update.frameId]: update.revision }))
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

  const addReferenceImages = useCallback((files: File[]): void => {
    if (!workspaceId || !designId) return
    void (async () => {
      const images = await Promise.all(files.map(async (file, index) => ({
        filename: file.name || `pasted-${index + 1}`, mimeType: file.type as TaskImageAttachment['mimeType'], bytes: new Uint8Array(await file.arrayBuffer())
      })))
      const { frameIds } = await window.anvil.designs.addReferences(workspaceId, designId, images, true)
      setError(null)
      if (frameIds[0]) focusDesignFrame(frameIds[0])
    })().catch((cause: Error) => setError(cause.message))
  }, [workspaceId, designId, focusDesignFrame])

  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return
      const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'))
      if (!files.length || !workspaceId || !designId) return
      event.preventDefault()
      addReferenceImages(files)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [workspaceId, designId, addReferenceImages])

  const onDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!draggingFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
  const onDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!draggingFiles(event.dataTransfer)) return
    event.preventDefault()
    const bundle = droppedDesignBundle(event.dataTransfer)
    if (bundle) {
      if (!importBlocked) void importDesign(bundle)
      return
    }
    const images = Array.from(event.dataTransfer.files).filter((file) => file.type.startsWith('image/'))
    if (images.length) addReferenceImages(images)
  }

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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || textEditing.current) return
      const element = event.target instanceof Element ? event.target : null
      if (element?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], dialog')) return
      const frame = editableFrame(keys.current.selectedId)
      const picking = keys.current.tool === 'design' && useStore.getState().designSelection.length > 0
      const send = (type: FrameCommand['type'], dx?: number, dy?: number): void => {
        event.preventDefault()
        if (type === 'nudge') nudgedAt.current = Date.now()
        if (type === 'nudge' || !event.repeat) setCommand((previous) => ({ id: (previous?.id ?? 0) + 1, type, dx, dy }))
      }
      const redo = event.key.toLowerCase() === 'y' ? event.ctrlKey && !event.metaKey && !event.shiftKey : event.shiftKey
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key.toLowerCase() === 'z' || redo && event.key.toLowerCase() === 'y')) {
        event.preventDefault()
        if (!event.repeat || !stepping.current) keys.current.step(redo ? 'redo' : 'undo')
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd' && (picking || frame)) {
        if (picking) return send('duplicate')
        event.preventDefault()
        if (!event.repeat && frame) keys.current.duplicate(frame)
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const arrow = ARROWS[event.key]
      if (arrow && picking) return send('nudge', arrow[0] * (event.shiftKey ? 10 : 1), arrow[1] * (event.shiftKey ? 10 : 1))
      if ((event.key === 'Delete' || event.key === 'Backspace') && picking) return send('remove')
      if (arrow && frame && !gesture.current) {
        event.preventDefault()
        const step = event.shiftKey ? 10 : 1
        keys.current.nudge(frame, arrow[0] * step, arrow[1] * step)
        return
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && frame && !gesture.current) {
        event.preventDefault()
        if (!event.repeat) setDeletingId(frame.id)
        return
      }
      if (event.code === 'Space') {
        if (element?.closest('button, a, summary')) return
        event.preventDefault()
        setSpaceHeld(true)
        return
      }
      if (event.repeat) return
      if (event.key === 'Enter') {
        if (keys.current.tool !== 'design' || useStore.getState().designSelection.length !== 1 || element?.closest('button, a, summary')) return
        event.preventDefault()
        setEditRequest((value) => value + 1)
        return
      }
      const next = TOOLS.find((entry) => entry.key === event.key.toLowerCase())
      if (next) {
        setTool(next.id)
        return
      }
      if (event.key !== 'Escape') return
      if (useStore.getState().designSelection.length) setEscape((value) => value + 1)
      else setSelectedId(null)
    }
    const onKeyUp = (event: KeyboardEvent): void => { if (event.code === 'Space') setSpaceHeld(false) }
    const release = (): void => setSpaceHeld(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
    }
  }, [editableFrame])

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
    if (drag.current && !drag.current.moved) {
      setSelectedId(null)
      if (tool === 'design' && selection.length) setDesignSelection([])
    }
    drag.current = null
  }

  const sendCommand = (next: Omit<FrameCommand, 'id'>): void => setCommand((previous) => ({ ...next, id: (previous?.id ?? 0) + 1 }))
  const pickedElement = tool === 'design' && selection.length === 1 ? selection[0] : null
  const pickedFrame = pickedElement ? canvas?.frames.find((frame) => frame.id === pickedElement.frameId) : undefined
  const inspectedFrame = !selection.length && selectedId ? frames?.find((frame) => frame.id === selectedId) : undefined
  const writing = (frame: DesignFrame | undefined): boolean => Boolean(frame) && activity?.streamingFrameId === frame?.id
  const elementReason = !pickedElement ? null
    : pickedFrame?.locked ? 'This frame is a locked baseline, so its elements cannot be edited.'
      : writing(pickedFrame) ? 'The agent is writing this frame.'
        : pickedElement.source ? null : 'This element is not in the frame source, like the inside of a component. Edit the component or ask the agent.'
  const frameReason = writing(inspectedFrame) ? 'The agent is writing this frame.'
    : inspectedFrame?.locked ? 'This frame is a locked baseline, so it moves but does not resize or rename.' : null
  const editFrame = (frame: DesignFrame, patch: DesignFramePatch): void => {
    if (!editableFrame(frame.id) || gesture.current) return
    pendingNudge.current?.flush()
    if (patch.name !== undefined) rename(frame, patch.name)
    else if (!frame.locked || (patch.width === undefined && patch.height === undefined)) commitFrame(frame.id, patch)
  }
  const deletingFrame = deletingId ? canvas?.frames.find((frame) => frame.id === deletingId) : undefined
  const anchorId = selectedId ?? (selection.length && selection.every((entry) => entry.frameId === selection[0]!.frameId) ? selection[0]!.frameId : null)
  const anchorFrame = anchorId && !gesture.current ? frames?.find((frame) => frame.id === anchorId) : undefined
  const anchorKey = anchorFrame ? JSON.stringify([anchorFrame.id, anchorFrame.name,
    anchorFrame.x * view.zoom + view.x, anchorFrame.y * view.zoom + view.y,
    (anchorFrame.x + anchorFrame.width) * view.zoom + view.x, (anchorFrame.y + anchorFrame.height) * view.zoom + view.y]) : null
  const anchor = useMemo((): FrameAnchor | null => {
    if (!anchorKey) return null
    const [id, name, left, top, right, bottom] = JSON.parse(anchorKey) as [string, string, number, number, number, number]
    return { id, name, left, top, right, bottom }
  }, [anchorKey])
  const grid = 24 * view.zoom
  return (
    <main className="relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-void">
      <div ref={surface} className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        style={{
          backgroundImage: 'radial-gradient(var(--color-line) 1px, transparent 1px)',
          backgroundSize: `${grid}px ${grid}px`,
          backgroundPosition: `${view.x}px ${view.y}px`
        }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDragOver={onDragOver} onDrop={onDrop}>
        {base && frames && (
          <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
            {frames.map((frame) => (
              <DesignFrameView key={frame.id} base={base} frame={frame} html={html[frame.id]} revision={revisions[frame.id]} resync={resyncs[frame.id] ?? 0} failed={failures[frame.id]}
                assetRevision={assetRevision} zoom={view.zoom} selected={selectedId === frame.id}
                streaming={activity?.streamingFrameId === frame.id ? activity.agentLabel : undefined}
                working={activity?.targets.some((target) => target.frameId === frame.id) ? activity : undefined} flash={flashes[frame.id] ?? 0}
                tool={tool} escape={escape} editRequest={editRequest} picked={selection.filter((entry) => entry.frameId === frame.id)}
                editable={activity?.streamingFrameId !== frame.id} command={command} reselect={reselects[frame.id]}
                onEdit={(edit) => commitEdit(frame.id, edit.revision, edit.operations, true, edit.coalesce)}
                onPointer={(report) => receivePointer(frame, report)} onPan={panBy}
                onGesture={(handle, phase, point) => onGesture(frame.id, handle, phase, point)} onRename={(name) => rename(frame, name)}
                onSelect={() => setSelectedId(frame.id)} onRetry={() => { void loadFrame(frame.id) }}
                onText={(edit) => commitText(frame.id, edit)}
                onEditing={(active) => { textEditing.current = active ? frame.id : textEditing.current === frame.id ? null : textEditing.current }} />
            ))}
            {copyRect && <div aria-hidden="true" data-frame-copy="" className="pointer-events-none absolute"
              style={{ left: copyRect.x, top: copyRect.y, width: copyRect.width, height: copyRect.height, outline: `${2 / view.zoom}px dashed var(--color-accent)`, background: 'color-mix(in srgb, var(--color-accent) 6%, transparent)' }} />}
            {guides.map((guide) => (
              <div key={`${guide.axis}${guide.at}`} aria-hidden="true" data-snap-guide={guide.axis} className="pointer-events-none absolute bg-danger"
                style={guide.axis === 'x'
                  ? { left: guide.at, top: guide.from, width: 1 / view.zoom, height: guide.to - guide.from }
                  : { top: guide.at, left: guide.from, height: 1 / view.zoom, width: guide.to - guide.from }} />
            ))}
            {activity && draftFrames.map((frame) => <GhostFrame key={frame.id} ghost={frame} agentLabel={activity.agentLabel} status={activity.status} zoom={view.zoom} />)}
            {activity?.ghost && activity.ghost.page === pageId && <GhostFrame ghost={activity.ghost} agentLabel={activity.agentLabel} status={activity.status} zoom={view.zoom} />}
          </div>
        )}
        {spaceHeld && <div aria-hidden="true" data-pan-overlay="" className="absolute inset-0" />}
        {!designId && <p className="absolute inset-0 grid place-items-center font-mono text-xs text-faint">no design selected · create one in the sidebar or drop an .anvil-design file</p>}
        {frames?.length === 0 && !draftFrames.length && !(activity?.ghost?.page === pageId) && !error && <p className="pointer-events-none absolute inset-0 grid place-items-center font-mono text-xs text-faint">blank page · describe what to design, or paste a reference image</p>}
        {designId && !frames && !error && <p role="status" className="absolute inset-0 grid place-items-center font-mono text-xs text-dim"><span><StatusGlyph glyph="running" /> loading design</span></p>}
        {error && <p role="alert" className="absolute inset-x-0 top-4 text-center font-mono text-xs text-danger">✕ {error}</p>}
      </div>
      {designId && <div role="toolbar" aria-label="Canvas controls"
        className={cn('absolute flex items-center border border-line-strong bg-canvas font-mono text-[11px] shadow-[0_4px_16px_rgb(0_0_0/0.35)]', overlay ? 'top-3 left-3' : 'right-3 bottom-3')}>
        <div role="group" aria-label="Canvas tool" className="flex">
          {TOOLS.map((entry) => (
            <button key={entry.id} type="button" className={cn(ZOOM_BUTTON, tool === entry.id && 'bg-overlay text-accent')}
              aria-pressed={tool === entry.id} title={entry.title} onClick={() => setTool(entry.id)}>{entry.label}</button>
          ))}
        </div>
        {selection.length > 0 && <span className="px-2 text-accent tabular-nums" title="Elements selected for the agent">point · {selection.length}</span>}
        <span aria-hidden="true" className="h-4 w-px bg-line" />
        <button type="button" className={ZOOM_BUTTON} disabled={!history.undo} title="Undo (Ctrl/Cmd+Z)" onClick={() => step('undo')}>undo</button>
        <button type="button" className={ZOOM_BUTTON} disabled={!history.redo} title="Redo (Ctrl/Cmd+Shift+Z)" onClick={() => step('redo')}>redo</button>
        <span aria-hidden="true" className="h-4 w-px bg-line" />
        <button type="button" className={ZOOM_BUTTON} disabled={!frames?.length} onClick={() => frames && fit(frames)}>fit</button>
        <button type="button" className={ZOOM_BUTTON} aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>−</button>
        <span className="w-10 text-center text-dim tabular-nums">{Math.round(view.zoom * 100)}%</span>
        <button type="button" className={ZOOM_BUTTON} aria-label="Zoom in" onClick={() => zoomBy(1.25)}>+</button>
      </div>}
      {overlay?.(anchor)}
      {inspectorSlot && (pickedElement || inspectedFrame) && createPortal(
        <DesignInspector frame={inspectedFrame ?? null} frameReason={frameReason} frameLocked={Boolean(inspectedFrame?.locked)}
          element={pickedElement} elementReason={elementReason}
          inspect={pickedElement && inspected && inspected.frameId === pickedElement.frameId && inspected.source === pickedElement.source ? inspected : null}
          onFrame={(patch) => { if (inspectedFrame) editFrame(inspectedFrame, patch) }}
          onStyle={(styles) => sendCommand({ type: 'style', styles })}
          onPreview={(styles) => sendCommand({ type: 'preview', styles })}
          onAttribute={(name, value) => sendCommand({ type: 'attribute', name, value })} />,
        inspectorSlot
      )}
      {deletingFrame && <DeleteConfirmationDialog title="Delete frame" name={deletingFrame.name} description="Delete {name}?"
        fileNotice="Its HTML file is removed from the design." confirmLabel="Delete frame"
        onConfirm={() => removeFrame(deletingFrame.id)} onClose={() => setDeletingId(null)} />}
    </main>
  )
}
