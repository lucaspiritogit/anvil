import type { JSX, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BROWSER_VIEWPORTS, BROWSER_ZOOM_LEVELS, browserAddress, type BrowserNavigationAction, type BrowserObservationState } from '@anvil/protocol/browser-observation'
import { useStore } from '../state/store'
import { cn, toolbar } from '../ui'
import { Icon } from '../icons'

const BROWSER_HEADER_HEIGHT = 64
const BROWSER_DEFAULT_WIDTH_RATIO = 0.48
const BROWSER_MIN_WIDTH_RATIO = 0.2
const BROWSER_RATIO_STORAGE_KEY = 'anvil.browser-pane-ratio'

function clampBrowserRatio(value: number): number {
  return Math.min(1, Math.max(BROWSER_MIN_WIDTH_RATIO, value))
}

function loadBrowserRatio(): number {
  try {
    const stored = Number(window.localStorage.getItem(BROWSER_RATIO_STORAGE_KEY))
    if (Number.isFinite(stored) && stored > 0) return clampBrowserRatio(stored)
  } catch {}
  return BROWSER_DEFAULT_WIDTH_RATIO
}

function storeBrowserRatio(value: number): void {
  try { window.localStorage.setItem(BROWSER_RATIO_STORAGE_KEY, String(value)) } catch {}
}

const OVERLAY_SELECTOR = 'dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-native-overlay]'

function isModal(element: Element): boolean {
  if (element.getAttribute('aria-modal') === 'true') return true
  try { return element.matches(':modal') } catch { return false }
}

function overlayCovers(pane: Element, frame: Element): boolean {
  const area = frame.getBoundingClientRect()
  if (area.width < 1 || area.height < 1) return false
  for (const element of document.querySelectorAll(OVERLAY_SELECTOR)) {
    if (pane.contains(element) || element.contains(pane)) continue
    if (isModal(element)) return true
    const rect = element.getBoundingClientRect()
    if (rect.width >= 1 && rect.height >= 1 && rect.left < area.right && rect.right > area.left && rect.top < area.bottom && rect.bottom > area.top) return true
  }
  return false
}

function useOverlayCover(paneRef: RefObject<HTMLElement | null>, frameRef: RefObject<HTMLElement | null>, active: boolean): boolean {
  const [covered, setCovered] = useState(false)
  useEffect(() => {
    const pane = paneRef.current
    const frame = frameRef.current
    if (!active || !pane || !frame) {
      setCovered(false)
      return
    }
    let animationFrame = 0
    const check = (): void => {
      animationFrame = 0
      setCovered(overlayCovers(pane, frame))
    }
    const schedule = (): void => {
      if (!animationFrame) animationFrame = window.requestAnimationFrame(check)
    }
    check()
    const mutations = new MutationObserver(schedule)
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'role', 'aria-modal', 'hidden', 'data-native-overlay'] })
    const resize = new ResizeObserver(schedule)
    resize.observe(frame)
    window.addEventListener('resize', schedule)
    return () => {
      if (animationFrame) window.cancelAnimationFrame(animationFrame)
      mutations.disconnect()
      resize.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [paneRef, frameRef, active])
  return covered
}

export function useTaskBrowser(taskId: string): BrowserObservationState {
  const [state, setState] = useState<BrowserObservationState>({ taskId, open: false, viewport: 'desktop' })
  useEffect(() => {
    let active = true
    let changed = false
    setState({ taskId, open: false, viewport: 'desktop' })
    const stop = window.anvil.browser.onChanged((next) => {
      if (next.taskId !== taskId) return
      changed = true
      if (active) setState(next)
    })
    void window.anvil.browser.state(taskId).then((next) => {
      if (active && !changed) setState(next)
    }).catch(() => {})
    return () => {
      active = false
      stop()
    }
  }, [taskId])
  return state
}

export function BrowserPane({ state, visible, onClose, hint }: { state: BrowserObservationState; visible: boolean; onClose: () => void; hint?: string }): JSX.Element {
  const { taskId, open, viewport } = state
  const settingsOpen = useStore((s) => s.settingsOpen)
  const navigateAvailable = Boolean(window.anvil.browser.navigate)
  const [address, setAddress] = useState(state.url ?? '')
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const addressRef = useRef<HTMLInputElement>(null)
  const [ratio, setRatio] = useState(loadBrowserRatio)
  const [expanded, setExpanded] = useState(false)
  const [fit, setFit] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [dragging, setDragging] = useState(false)
  const [paneSize, setPaneSize] = useState<{ width: number; height: number } | null>(null)
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null)
  const paneRef = useRef<HTMLElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)

  const fitted = viewport === 'mobile' || fit
  const overlay = useOverlayCover(paneRef, frameRef, open && visible)
  const covered = open && visible && (overlay || settingsOpen || dragging)
  const [frozen, setFrozen] = useState<{ src: string | null } | null>(null)
  const concealed = covered && frozen !== null

  useEffect(() => {
    if (!covered) return
    const capture = window.anvil.browser.capture
    if (!capture) {
      setFrozen({ src: null })
      return
    }
    let active = true
    void capture(taskId).then(async (src) => {
      if (src) {
        const image = new Image()
        image.src = src
        await image.decode().catch(() => {})
      }
      return src
    }).catch(() => null).then((src) => {
      if (active) setFrozen((current) => src ? { src } : current ?? { src: null })
    })
    return () => { active = false }
  }, [covered, taskId])

  useEffect(() => () => {
    void window.anvil.browser.layout({ taskId, visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } }).catch(() => {})
  }, [taskId])

  useEffect(() => {
    if (!editing) setAddress(state.url ?? '')
  }, [state.url, editing])

  useEffect(() => {
    if (!open && navigateAvailable) addressRef.current?.focus()
  }, [open, navigateAvailable])

  const navigate = (action: BrowserNavigationAction, url?: string): void => {
    const run = window.anvil.browser.navigate
    if (!run) return
    setError(null)
    void run({ taskId, action, ...(url === undefined ? {} : { url }) }).catch((reason: unknown) => {
      const message = reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(reason)
      if (!message.includes('ERR_ABORTED')) setError(message)
    })
  }

  const close = (): void => {
    if (open) navigate('close')
    onClose()
  }

  useLayoutEffect(() => {
    const pane = paneRef.current
    const container = pane?.parentElement
    if (!open || !visible || !pane || !container || !fitted) {
      setPaneSize(null)
      return
    }
    const dimensions = BROWSER_VIEWPORTS[viewport]
    const measure = (): void => {
      const maximumWidth = Math.floor(container.clientWidth * (expanded ? 1 : ratio))
      const maximumHeight = container.clientHeight - BROWSER_HEADER_HEIGHT
      if (maximumWidth < 1 || maximumHeight < 1) return
      const scale = Math.min(1, maximumWidth / dimensions.width, maximumHeight / dimensions.height)
      const next = {
        width: Math.max(1, Math.floor(dimensions.width * scale)),
        height: Math.max(1, Math.floor(dimensions.height * scale))
      }
      setPaneSize((current) => current?.width === next.width && current.height === next.height ? current : next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [open, viewport, visible, fitted, ratio, expanded])

  useLayoutEffect(() => {
    const frame = frameRef.current
    const hidden: Parameters<typeof window.anvil.browser.layout>[0] = { taskId, visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } }
    const place = (layout: Parameters<typeof window.anvil.browser.layout>[0]): Promise<void> =>
      window.anvil.browser.layout(layout).catch(() => {})
    if (!open || !visible || !frame) {
      void place(hidden)
      setFrameSize(null)
      setFrozen(null)
      return
    }
    if (concealed) {
      void place(hidden)
      return
    }
    let active = true
    let animationFrame = 0
    let thawFrame = 0
    const measure = (): Promise<void> => {
      animationFrame = 0
      const bounds = frame.getBoundingClientRect()
      const width = Math.max(0, Math.round(Math.min(bounds.width, window.innerWidth - bounds.x)))
      const height = Math.max(0, Math.round(Math.min(bounds.height, window.innerHeight - bounds.y)))
      setFrameSize((current) => current?.width === width && current.height === height ? current : { width, height })
      return place({
        taskId,
        visible: width >= 1 && height >= 1,
        bounds: {
          x: Math.max(0, Math.round(bounds.x)),
          y: Math.max(0, Math.round(bounds.y)),
          width,
          height
        },
        zoom,
        fit: fitted
      })
    }
    const schedule = (): void => {
      if (!animationFrame) animationFrame = window.requestAnimationFrame(() => { void measure() })
    }
    void measure().then(() => {
      if (active && !covered) thawFrame = window.requestAnimationFrame(() => setFrozen(null))
    })
    const observer = new ResizeObserver(schedule)
    observer.observe(frame)
    window.addEventListener('resize', schedule)
    return () => {
      active = false
      if (animationFrame) window.cancelAnimationFrame(animationFrame)
      if (thawFrame) window.cancelAnimationFrame(thawFrame)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [open, taskId, viewport, visible, zoom, fitted, concealed, covered])

  const dimensions = BROWSER_VIEWPORTS[viewport]
  const nextViewport = viewport === 'desktop' ? 'mobile' : 'desktop'
  const fitScale = fitted && paneSize ? paneSize.width / dimensions.width : 1
  const sizeLabel = fitted
    ? `${dimensions.width} × ${dimensions.height}${fitScale < 1 ? ` · ${Math.round(fitScale * 100)}%` : ''}`
    : frameSize ? `${frameSize.width} × ${frameSize.height}` : `${dimensions.width} × ${dimensions.height}`

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const container = paneRef.current?.parentElement
    if (!container) return
    const rect = container.getBoundingClientRect()
    setDragging(true)
    const move = (e: PointerEvent): void => {
      setRatio(clampBrowserRatio((rect.right - e.clientX) / rect.width))
    }
    const up = (e: PointerEvent): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      const next = clampBrowserRatio((rect.right - e.clientX) / rect.width)
      setRatio(next)
      storeBrowserRatio(next)
      setDragging(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const stepZoom = (direction: 1 | -1): void => {
    setZoom((current) => {
      const index = BROWSER_ZOOM_LEVELS.indexOf(current)
      const next = (index === -1 ? BROWSER_ZOOM_LEVELS.length - 1 : index) + direction
      return BROWSER_ZOOM_LEVELS[Math.min(BROWSER_ZOOM_LEVELS.length - 1, Math.max(0, next))]
    })
  }

  return (
    <section ref={paneRef} aria-label="Browser"
      style={expanded ? undefined : fitted
        ? paneSize ? { width: paneSize.width, height: paneSize.height + BROWSER_HEADER_HEIGHT } : undefined
        : { width: `${ratio * 100}%` }}
      className={cn('@container flex min-h-0 shrink-0 flex-col overflow-hidden border-line bg-canvas',
        expanded ? 'absolute inset-0 z-20 h-full w-full' : 'relative self-start border-l',
        !expanded && !fitted && 'h-full self-stretch',
        !expanded && fitted && !paneSize && 'h-full w-[48%]')}>
      {!expanded && <div role="separator" aria-orientation="vertical" aria-label="Resize browser pane" title="Resize browser pane"
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30"
        onPointerDown={startResize} />}
      <div className="flex h-8 shrink-0 items-center gap-2 px-1.5 text-[11px] font-medium text-dim">
        <span className="ml-1 hidden shrink-0 @min-[360px]:block">Browser</span>
        {error
          ? <span role="alert" className="min-w-0 truncate text-danger" title={error}>{error}</span>
          : <span className="min-w-0 truncate tabular-nums" title={state.title || undefined}>{open && state.title ? `${state.title} · ${sizeLabel}` : sizeLabel}</span>}
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-0.5 @max-[220px]:max-w-full @max-[220px]:overflow-x-auto @max-[220px]:[scrollbar-width:none] @max-[220px]:[&_button.w-6]:w-5">
          {open && viewport === 'desktop' && <button
            className={cn(toolbar.action, '@max-[220px]:px-1')}
            aria-pressed={fitted}
            title="Scale the fixed 1280 × 800 page to fit the pane"
            onClick={() => setFit((value) => !value)}>
            Fit
          </button>}
          {open && <div role="group" aria-label="Browser zoom" className="flex items-center">
            <button className={toolbar.icon} aria-label="Zoom browser out"
              disabled={zoom <= BROWSER_ZOOM_LEVELS[0]} onClick={() => stepZoom(-1)}><Icon icon="minus" size={14} /></button>
            <button className={cn(toolbar.action, 'w-10 font-mono tabular-nums')} aria-label="Reset browser zoom" title="Reset browser zoom"
              onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
            <button className={toolbar.icon} aria-label="Zoom browser in"
              disabled={zoom >= BROWSER_ZOOM_LEVELS[BROWSER_ZOOM_LEVELS.length - 1]} onClick={() => stepZoom(1)}><Icon icon="plus" size={14} /></button>
          </div>}
          {open && <span aria-hidden className="mx-1 h-3 w-px bg-line @max-[220px]:hidden" />}
          <button className={toolbar.icon} aria-expanded={expanded} aria-label={expanded ? 'Restore' : 'Expand'}
            title={expanded ? 'Restore the browser beside the page' : 'Expand the browser over the page'}
            onClick={() => setExpanded((value) => !value)}>
            <Icon icon={expanded ? 'restore' : 'expand'} size={14} />
          </button>
          {open && <button className={toolbar.icon} title={`Switch to ${nextViewport} view`} aria-label={`Switch browser to ${nextViewport} view`}
            onClick={() => { void window.anvil.browser.viewport({ taskId, viewport: nextViewport }).catch(() => {}) }}>
            <Icon icon={nextViewport === 'mobile' ? 'smartphone' : 'monitor'} size={14} />
          </button>}
          <button className={toolbar.icon} aria-label="Close browser" title={open ? 'Close browser' : 'Hide browser'}
            onClick={close}>
            <Icon icon="x" size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      <form role="search" aria-label="Browser address" className="flex h-8 shrink-0 items-center gap-0.5 border-b border-line px-1.5 pb-1"
        onSubmit={(event) => {
          event.preventDefault()
          const value = address.trim()
          if (!value) return
          setEditing(false)
          addressRef.current?.blur()
          navigate('open', browserAddress(value))
        }}>
        <button type="button" className={toolbar.icon} aria-label="Back"
          disabled={!navigateAvailable || !state.canGoBack} onClick={() => navigate('back')}>
          <Icon icon="chevron-left" size={15} aria-hidden="true" />
        </button>
        <button type="button" className={toolbar.icon} aria-label="Forward"
          disabled={!navigateAvailable || !state.canGoForward} onClick={() => navigate('forward')}>
          <Icon icon="chevron-right" size={15} aria-hidden="true" />
        </button>
        <button type="button" className={toolbar.icon}
          aria-label={state.loading ? 'Stop loading' : 'Reload'} disabled={!navigateAvailable || !open}
          onClick={() => navigate(state.loading ? 'stop' : 'reload')}>
          <Icon icon={state.loading ? 'x' : 'reload'} size={14} />
        </button>
        <input ref={addressRef} type="text" value={address} aria-label="Browser URL" spellCheck={false} autoComplete="off"
          readOnly={!navigateAvailable} placeholder="Search or enter a URL, e.g. localhost:5173"
          onFocus={(event) => { setEditing(true); event.currentTarget.select() }}
          onBlur={() => setEditing(false)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            setAddress(state.url ?? '')
            event.currentTarget.blur()
          }}
          onChange={(event) => { setAddress(event.target.value); setError(null) }}
          className={cn('ml-1 h-6 min-w-0 flex-1 rounded-md border bg-raised px-2 font-mono text-[11px] text-fg outline-none placeholder:text-faint focus:border-accent',
            error ? 'border-danger' : 'border-line')} />
      </form>
      <div ref={frameRef} className="relative min-h-0 flex-1 bg-canvas">
        {open && frozen?.src && <img src={frozen.src} alt="" aria-hidden draggable={false}
          className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain" />}
        {!open && <p className="absolute inset-0 grid place-content-center gap-1 px-6 text-center text-xs text-dim">
          <span>Search or enter a URL to start browsing.</span>
          {hint && <span className="text-faint">{hint}</span>}
        </p>}
      </div>
    </section>
  )
}

export function useBrowserPane(key: string): { state: BrowserObservationState; available: boolean; shown: boolean; setShown: (value: boolean | ((current: boolean) => boolean)) => void } {
  const state = useTaskBrowser(key)
  const available = Boolean(window.anvil.browser.navigate) || state.open
  const [shown, setShown] = useState(false)
  const wasOpen = useRef(false)
  useEffect(() => {
    if (state.open !== wasOpen.current) setShown(state.open)
    wasOpen.current = state.open
  }, [state.open])
  return { state, available, shown, setShown }
}

export function BrowserToggle({ shown, open, onToggle, className }: { shown: boolean; open: boolean; onToggle: () => void; className?: string }): JSX.Element {
  return (
    <button type="button" className={cn(toolbar.toggle, className)}
      aria-pressed={shown} title={shown ? 'Hide the browser' : 'Show the browser'}
      onClick={onToggle}>
      <Icon icon="monitor" size={14} aria-hidden="true" />
      Browser
      {open && <span aria-hidden className="size-1.5 rounded-full bg-accent" />}
    </button>
  )
}
