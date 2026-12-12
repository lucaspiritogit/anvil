import type { HTMLAttributes, JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Task, TaskEvent, TaskEventCategory } from '@anvil/protocol/types'
import { TASK_EVENT_CATEGORIES } from '@anvil/protocol/types'
import { taskEventEditLines, type TaskEventEdit } from '@anvil/protocol/task-event-edits'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import type { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { CrewWorker } from '@anvil/protocol/crews'
import { CrewWorkerLogo } from './CrewWorkerChip'
import { useStore } from '../state/store'
import { btn, cn } from '../ui'
import { Icon } from '../icons'
import { TaskActivity } from './TaskActivity'
import { StatusGlyph } from './StatusGlyph'
import { MessageMarkdown } from './MessageMarkdown'
import { groupMediaBursts, type MediaGroup } from './media/media-bursts'
import { MediaGroupView } from './media/MediaGroupView'
import { MediaLightbox } from './media/MediaLightbox'
import { MediaActionsProvider, useScreenshotAsk, type MediaActions } from './media/media-actions'
import { finishOutputJump, useComposerScreenshots } from '../state/composer-screenshots'

const JUMP_MAX_PAGES = 80
const JUMP_HIGHLIGHT = 'bg-accent/10 shadow-[inset_2px_0_0_0_var(--color-accent)]'

const PLACEHOLDER = 'py-8 text-center text-dim'
type Direction = 'initial' | 'latest' | 'older'
type Anchor = { id: string; offset: number }

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'

interface TaskOutputProps {
  task: Task
  visible: boolean
  presentation: ReturnType<typeof taskIssuePresentation>
  onOpenChanges?: () => void
  crew?: CrewOutputFilter
  /** Shown inside another surface, such as a dialog: no tab panel id and no worker picker. */
  embedded?: boolean
}

/** Narrows the output to one crew worker's session. */
export interface CrewOutputFilter {
  workers: CrewWorker[]
  workerId: string | null
  onChange: (workerId: string | null) => void
}

export const TaskOutput = memo(function TaskOutput({ task, visible, presentation, onOpenChanges, crew, embedded }: TaskOutputProps): JSX.Element {
  const frozenEvents = useRef<TaskEvent[] | undefined>(undefined)
  const events = useStore(useCallback((state) => visible ? state.eventsByTask[task.id] : frozenEvents.current, [task.id, visible]))
  useLayoutEffect(() => {
    if (visible) frozenEvents.current = events
  }, [events, visible])
  return <TaskOutputHistory task={task} visible={visible} presentation={presentation} events={events} onOpenChanges={onOpenChanges} crew={crew} embedded={embedded} />
}, (previous, next) => previous.task.id === next.task.id && !previous.visible && !next.visible)

type Row =
  | { kind: 'event'; event: TaskEvent }
  | { kind: 'tool'; use: TaskEvent; result: TaskEvent }

const MCP_TOOL_NAME = /^[^\S\n]*(?:anvil_issue_tracker|anvil_browser|anvil_crew)(?:[/_]|[^\S\n]*(?:\n|$))/
type OutputFilterCategory = TaskEventCategory | 'mcp_tool'
const OUTPUT_FILTER_CATEGORIES: OutputFilterCategory[] = [...TASK_EVENT_CATEGORIES, 'mcp_tool']
function isMcpTool(event: TaskEvent): boolean {
  return event.category === 'tool_use' && MCP_TOOL_NAME.test(event.text)
}

function outputFilterCategory(event: TaskEvent): OutputFilterCategory {
  return isMcpTool(event) ? 'mcp_tool' : event.category
}

/* A tool call and the result snapshot that follows it form one row: the result
 * nests under its call instead of doubling the stream's row count. */
function buildRows(events: TaskEvent[] | undefined): Row[] {
  if (!events) return []
  const rows: Row[] = []
  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    const next = events[index + 1]
    if (event.category === 'tool_use' && next && (next.category === 'tool_result' || next.id.startsWith('tool-result:'))) {
      rows.push({ kind: 'tool', use: event, result: next })
      index++
    } else {
      rows.push({ kind: 'event', event })
    }
  }
  return rows
}

function rowId(row: Row): string {
  return row.kind === 'tool' ? row.use.id : row.event.id
}

function rowContains(row: Row, id: string): boolean {
  return row.kind === 'tool' ? row.use.id === id || row.result.id === id : row.event.id === id
}

const OUTPUT_DETAILS_KEY = 'anvil:output-details'

function storedOutputDetails(): { edits: boolean; results: boolean } {
  try {
    const stored = JSON.parse(window.localStorage.getItem(OUTPUT_DETAILS_KEY) ?? '{}') as { edits?: unknown; results?: unknown }
    return { edits: stored.edits !== false, results: stored.results === true }
  } catch {
    return { edits: true, results: false }
  }
}

function isToolResult(event: TaskEvent): boolean {
  return event.category === 'tool_result' || event.id.startsWith('tool-result:')
}

function TaskOutputHistory({ task, visible, presentation, events, onOpenChanges, crew, embedded }: {
  task: Task
  visible: boolean
  presentation: ReturnType<typeof taskIssuePresentation>
  events: TaskEvent[] | undefined
  onOpenChanges?: () => void
  crew?: CrewOutputFilter
  embedded?: boolean
}): JSX.Element {
  const frozenHistory = useRef<ReturnType<typeof useStore.getState>['taskEventHistory']>(null)
  const history = useStore(useCallback((state) => {
    const current = state.taskEventHistory?.taskId === task.id ? state.taskEventHistory : null
    return visible ? current : frozenHistory.current
  }, [task.id, visible]))
  useLayoutEffect(() => {
    if (visible) frozenHistory.current = history
  }, [history, visible])
  const loadTaskEvents = useStore((s) => s.loadTaskEvents)
  const outputRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<Anchor | null>(null)
  const anchorFrame = useRef(0)
  const restoringAnchor = useRef(false)
  const wasVisible = useRef(false)
  const entering = useRef(false)
  const settlingEntry = useRef(false)
  const [follow, setFollow] = useState(true)
  const attempt = useRef<Direction>('initial')
  const pending = useRef<Direction | null>(null)
  const needsHistory = history === null
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(new Set())
  const [silentCategories, setSilentCategories] = useState<ReadonlySet<OutputFilterCategory>>(new Set())
  const [details, setDetails] = useState(storedOutputDetails)
  const [query, setQuery] = useState('')
  const [newCount, setNewCount] = useState(0)
  const tailBaseline = useRef(0)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copyTimer = useRef(0)
  const seen = useRef<Set<string> | null>(null)
  const [lightboxKey, setLightboxKey] = useState<string | null>(null)
  const mediaGroupCache = useRef(new Map<string, MediaGroup>())
  const openMedia = useCallback((key: string): void => setLightboxKey(key), [])
  const closeMedia = useCallback((): void => setLightboxKey(null), [])
  const [jumpTarget, setJumpTarget] = useState<{ eventId: string; sequence?: number } | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [jumpNotice, setJumpNotice] = useState<string | null>(null)
  const jumpPages = useRef(0)
  const jumpTimer = useRef(0)
  const externalJump = useComposerScreenshots((state) => !embedded && state.jump?.taskId === task.id ? state.jump : null)
  const startJump = useCallback((eventId: string, sequence?: number): void => {
    jumpPages.current = 0
    setLightboxKey(null)
    setJumpNotice(null)
    setJumpTarget({ eventId, ...(sequence === undefined ? {} : { sequence }) })
  }, [])
  const screenshotAsk = useScreenshotAsk(task.id, crew?.workers)
  const mediaActions = useMemo<MediaActions>(() => ({ ...screenshotAsk, jump: (item) => startJump(item.eventId) }), [screenshotAsk, startJump])

  const toggleExpanded = useCallback((id: string): void => {
    setExpandedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const rows = useMemo(() => buildRows(events), [events])
  const detailIds = useMemo(() => {
    const edits = new Set<string>()
    const results = new Set<string>()
    for (const event of events ?? []) {
      if (event.edits?.length) edits.add(event.id)
      if (isToolResult(event)) results.add(event.id)
    }
    return { edits, results }
  }, [events])
  const toggleDetail = useCallback((kind: 'edits' | 'results'): void => {
    setDetails((current) => {
      const next = { ...current, [kind]: !current[kind] }
      try { window.localStorage.setItem(OUTPUT_DETAILS_KEY, JSON.stringify(next)) } catch { /* Storage is optional. */ }
      return next
    })
    setExpandedIds((current) => new Set([...current].filter((id) => !detailIds[kind].has(id))))
  }, [detailIds])
  const isExpanded = (event: TaskEvent): boolean => {
    const toggled = expandedIds.has(event.id)
    if (detailIds.edits.has(event.id)) return details.edits !== toggled
    if (detailIds.results.has(event.id)) return details.results !== toggled
    if (event.category === 'message') return !toggled
    return toggled
  }
  const normalizedQuery = query.trim().toLowerCase()
  const workerFilter = crew?.workerId ?? null
  const filtering = silentCategories.size > 0 || normalizedQuery.length > 0 || workerFilter !== null
  const eventHidden = useCallback((event: TaskEvent): boolean => {
    if (workerFilter !== null && event.workerId !== workerFilter) return true
    if (silentCategories.has(outputFilterCategory(event))) return true
    return normalizedQuery.length > 0 && !event.text.toLowerCase().includes(normalizedQuery)
  }, [silentCategories, normalizedQuery, workerFilter])
  const displayedRows = useMemo(() => rows.filter((row) => !eventHidden(row.kind === 'tool' ? row.use : row.event)), [rows, eventHidden])
  const visibleCount = useMemo(() =>
    displayedRows.reduce((count, row) => count + (row.kind === 'tool' && !eventHidden(row.result) ? 2 : 1), 0),
  [displayedRows, eventHidden])
  const media = useMemo(() => {
    const shown: TaskEvent[] = []
    let any = false
    for (const row of displayedRows) {
      if (row.kind === 'event') shown.push(row.event)
      else if (!eventHidden(row.result)) shown.push(row.result)
      any ||= !!shown[shown.length - 1]?.media?.length
    }
    const groups = new Map<string, MediaGroup>()
    if (any) {
      for (const group of groupMediaBursts(shown)) {
        const previous = mediaGroupCache.current.get(group.id)
        const stable = previous && previous.kind === group.kind && previous.events.length === group.events.length &&
          previous.events.every((event, index) => event === group.events[index])
        groups.set(group.id, stable ? previous : group)
      }
    }
    mediaGroupCache.current = groups
    return { groups, items: [...groups.values()].flatMap((group) => group.items.filter((item) => !item.media.expired)) }
  }, [displayedRows, eventHidden])
  const mediaFresh = (group: MediaGroup | undefined): boolean => !!group && group.events.some((event) => fresh.has(event.id))
  const categoryCounts = useMemo(() => {
    const counts = new Map<OutputFilterCategory, number>()
    for (const event of events ?? []) {
      const category = outputFilterCategory(event)
      counts.set(category, (counts.get(category) ?? 0) + 1)
    }
    return counts
  }, [events])
  const getItemKey = useCallback((index: number) => {
    if (index === 0) return 'output-header'
    if (index === displayedRows.length + 1) return 'output-footer'
    return rowId(displayedRows[index - 1])
  }, [displayedRows])
  const [opening, setOpening] = useState(true)
  const tailFirst = opening && history?.loaded === true && !history.loading && !history.error
  const rangeExtractor = useCallback((range: Range): number[] => {
    const span = range.endIndex - range.startIndex + 2 * range.overscan
    if (!tailFirst || range.startIndex > 0 || span >= range.count - 1) return defaultRangeExtractor(range)
    return Array.from({ length: span + 1 }, (_, index) => range.count - 1 - span + index)
  }, [tailFirst])
  const virtualizer = useVirtualizer({
    count: displayedRows.length + 2,
    enabled: visible,
    getScrollElement: () => outputRef.current,
    getItemKey,
    rangeExtractor,
    estimateSize: (index) => index === 0 ? 150 : index === displayedRows.length + 1 ? 80 : 48,
    overscan: 8
  })

  const captureAnchor = (): void => {
    const output = outputRef.current
    if (!output || !visible) return
    const top = output.getBoundingClientRect().top
    const row = Array.from(output.querySelectorAll<HTMLElement>('[data-event-id]'))
      .find((row) => row.getBoundingClientRect().bottom > top)
    anchor.current = row ? { id: row.dataset.eventId!, offset: row.getBoundingClientRect().top - top } : null
  }

  useEffect(() => () => {
    window.cancelAnimationFrame(anchorFrame.current)
    restoringAnchor.current = false
  }, [])

  useEffect(() => {
    if (!visible || !needsHistory) return
    anchor.current = null
    pending.current = null
    attempt.current = 'initial'
    seen.current = null
    setFollow(true)
    setNewCount(0)
    setExpandedIds(new Set())
    setLightboxKey(null)
    void loadTaskEvents(task.id)
  }, [loadTaskEvents, task.id, needsHistory, visible])

  const load = (direction: Direction): void => {
    window.cancelAnimationFrame(anchorFrame.current)
    restoringAnchor.current = false
    captureAnchor()
    setOpening(false)
    attempt.current = direction
    pending.current = direction
    void loadTaskEvents(task.id, direction)
  }

  useLayoutEffect(() => {
    const output = outputRef.current
    if (!visible) {
      wasVisible.current = false
      setOpening(true)
      return
    }
    if (!output) return
    if (!wasVisible.current) {
      wasVisible.current = true
      entering.current = true
      settlingEntry.current = false
      window.cancelAnimationFrame(anchorFrame.current)
      restoringAnchor.current = false
      anchor.current = null
      pending.current = null
      setFollow(true)
      setNewCount(0)
    }
    if (entering.current) {
      if (!history?.loaded || history.loading || history.error || settlingEntry.current) return
      if (!history.followingLatest || history.hasNewer) {
        attempt.current = 'latest'
        pending.current = 'latest'
        void loadTaskEvents(task.id, 'latest')
        return
      }
      settlingEntry.current = true
      restoringAnchor.current = true
      let stableFrames = 0
      let previousHeight = -1
      const settle = (): void => {
        const current = outputRef.current
        if (!current || !wasVisible.current) {
          settlingEntry.current = false
          restoringAnchor.current = false
          return
        }
        current.scrollTop = current.scrollHeight
        stableFrames = current.scrollHeight === previousHeight ? stableFrames + 1 : 0
        previousHeight = current.scrollHeight
        if (stableFrames < 3) {
          anchorFrame.current = window.requestAnimationFrame(settle)
          return
        }
        entering.current = false
        settlingEntry.current = false
        restoringAnchor.current = false
        pending.current = null
        anchor.current = null
        setOpening(false)
      }
      anchorFrame.current = window.requestAnimationFrame(settle)
      return
    }
    const completed = pending.current && !history?.loading
    const jump = completed && !history?.error && pending.current === 'latest'
    if (jump) {
      output.scrollTo({ top: output.scrollHeight, behavior: scrollBehavior() })
      setFollow(true)
    } else if (follow && history?.followingLatest) {
      output.scrollTop = output.scrollHeight
    } else if (anchor.current) {
      // A stable event ID survives prepends and trimming the opposite window edge.
      // Disable native anchoring below so it does not compete with this adjustment.
      const row = output.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(anchor.current.id)}"]`)
      if (row) output.scrollTop += row.getBoundingClientRect().top - output.getBoundingClientRect().top - anchor.current.offset
      else if (completed && !history?.error) {
        const index = displayedRows.findIndex((candidate) => rowContains(candidate, anchor.current!.id))
        if (index >= 0) {
          const saved = anchor.current
          restoringAnchor.current = true
          const offset = virtualizer.getOffsetForIndex(index + 1, 'start')?.[0]
          if (offset !== undefined) output.scrollTop = Math.max(0, offset - saved.offset)
          let attempts = 0
          const settle = (): void => {
            const current = outputRef.current
            const target = current?.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(saved.id)}"]`)
            if (!current) {
              restoringAnchor.current = false
              pending.current = null
              return
            }
            if (!target && attempts++ < 2) {
              anchorFrame.current = window.requestAnimationFrame(settle)
              return
            }
            if (target) {
              current.scrollTop += target.getBoundingClientRect().top - current.getBoundingClientRect().top - saved.offset
              if (attempts++ < 2) {
                anchorFrame.current = window.requestAnimationFrame(settle)
                return
              }
            }
            restoringAnchor.current = false
            pending.current = null
            captureAnchor()
          }
          anchorFrame.current = window.requestAnimationFrame(settle)
          return
        }
        output.scrollTop = output.scrollHeight
      }
    }
    if (completed) pending.current = null
    if (jump || (follow && history?.followingLatest)) anchor.current = null
    else captureAnchor()
  }, [events, history, follow, visible, task.id, task.status, task.deliveryStatus, presentation, displayedRows, loadTaskEvents])

  const totalSize = virtualizer.getTotalSize()
  useLayoutEffect(() => {
    const output = outputRef.current
    if (!output || !visible || !follow || !history?.followingLatest) return
    if (entering.current || pending.current || restoringAnchor.current) return
    output.scrollTop = output.scrollHeight
  }, [totalSize, follow, visible, history?.followingLatest])

  // Rows animate in only when they arrive live at the tail; history pages and
  // in-place snapshot updates reuse existing IDs and stay still.
  if (events && seen.current === null && history?.loaded) seen.current = new Set(events.map((event) => event.id))
  const fresh = new Set<string>()
  if (events && seen.current) {
    for (const event of events) {
      if (seen.current.has(event.id)) continue
      if (history?.followingLatest) fresh.add(event.id)
      seen.current.add(event.id)
    }
  }

  useEffect(() => {
    if (follow || !history?.followingLatest) {
      setNewCount(0)
      return
    }
    setNewCount(Math.max(0, (events?.length ?? 0) - tailBaseline.current))
  }, [events, follow, history?.followingLatest])

  useEffect(() => {
    if (!externalJump || !visible) return
    startJump(externalJump.eventId, externalJump.sequence)
    finishOutputJump(externalJump)
  }, [externalJump, startJump, visible])

  useEffect(() => () => window.clearTimeout(jumpTimer.current), [])

  useEffect(() => {
    if (!jumpTarget || !visible || opening || !history?.loaded || history.loading) return
    const id = jumpTarget.eventId
    const fail = (): void => {
      setJumpTarget(null)
      setJumpNotice('The source event is no longer in this output')
      window.clearTimeout(jumpTimer.current)
      jumpTimer.current = window.setTimeout(() => setJumpNotice(null), 4200)
    }
    if (history.error) return fail()
    const index = displayedRows.findIndex((row) => rowContains(row, id))
    const row = displayedRows[index]
    if (row && !(row.kind === 'tool' && row.result.id === id && eventHidden(row.result))) {
      const output = outputRef.current
      if (!output) return
      setJumpTarget(null)
      window.cancelAnimationFrame(anchorFrame.current)
      restoringAnchor.current = true
      anchor.current = null
      pending.current = null
      tailBaseline.current = events?.length ?? 0
      setFollow(false)
      virtualizer.scrollToIndex(index + 1, { align: 'center' })
      let attempts = 0
      const settle = (): void => {
        const current = outputRef.current
        if (!current) {
          restoringAnchor.current = false
          return
        }
        const target = current.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(id)}"]`)
        if (target) {
          const bounds = target.getBoundingClientRect()
          current.scrollTop += bounds.top - current.getBoundingClientRect().top - Math.max(12, (current.clientHeight - bounds.height) / 2)
        } else {
          virtualizer.scrollToIndex(index + 1, { align: 'center' })
        }
        if (attempts++ < 5) {
          anchorFrame.current = window.requestAnimationFrame(settle)
          return
        }
        restoringAnchor.current = false
        captureAnchor()
        target?.focus({ preventScroll: true })
      }
      anchorFrame.current = window.requestAnimationFrame(settle)
      setHighlightId(id)
      window.clearTimeout(jumpTimer.current)
      jumpTimer.current = window.setTimeout(() => setHighlightId(null), 2200)
      return
    }
    if (rows.some((candidate) => rowContains(candidate, id))) {
      const clearable = silentCategories.size > 0 || normalizedQuery.length > 0 || (workerFilter !== null && !embedded)
      if (!clearable) return fail()
      setSilentCategories(new Set())
      setQuery('')
      if (!embedded) crew?.onChange(null)
      return
    }
    const sequence = jumpTarget.sequence
    const oldest = history.oldestCursor?.sequence
    const newest = history.newestCursor?.sequence
    if (jumpPages.current++ >= JUMP_MAX_PAGES) return fail()
    if (sequence !== undefined && newest !== undefined && sequence > newest && history.hasNewer) load('latest')
    else if (history.hasOlder && (sequence === undefined || oldest === undefined || sequence < oldest)) load('older')
    else fail()
  }, [jumpTarget, visible, opening, history, displayedRows, rows, eventHidden])

  const scrollToTail = (): void => {
    const output = outputRef.current
    if (!output) return
    output.scrollTo({ top: output.scrollHeight, behavior: scrollBehavior() })
    setFollow(true)
    setNewCount(0)
  }

  const copyEvent = useCallback((id: string, text: string): void => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id)
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 1200)
    }).catch(() => {
      // Clipboard unavailable (permissions); the button simply stays idle.
    })
  }, [])

  return (
    <MediaActionsProvider value={mediaActions}>
    <section id={embedded ? undefined : 'task-panel-output'} aria-label="Output" className={cn('relative flex flex-1 min-h-0 min-w-0', !visible && 'hidden')}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
        const target = event.target as HTMLElement
        if (target.closest('input, textarea, select, [contenteditable="true"]')) return
        if (event.key !== 'e' && event.key !== 'r') return
        event.preventDefault()
        toggleDetail(event.key === 'e' ? 'edits' : 'results')
      }}>
      {visible && <div className="flex flex-1 min-h-0 min-w-0 flex-col">
        <nav aria-label="Output history" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-5 py-1.5 font-mono text-[11px]">
          <span role="status" className="text-dim">{history?.loading ? 'Loading output…' : history?.loaded ? `${filtering ? `${visibleCount} of ` : ''}${events?.length ?? 0} events · ${history.followingLatest ? 'Latest' : 'History'}` : ''}</span>
          {jumpNotice && <span role="status" className="text-warn">{jumpNotice}</span>}
        </nav>
        <div role="toolbar" aria-label="Output filters" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-5 py-1.5">
          {OUTPUT_FILTER_CATEGORIES.map((category) => {
            const silent = silentCategories.has(category)
            const label = category === 'mcp_tool' ? 'mcp_tool' : CATEGORY_LABEL[category]
            return <button key={category} aria-pressed={!silent}
              title={`${silent ? 'Show' : 'Hide'} ${label} events`}
              className={cn('flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[11px] leading-[16.5px] transition-colors',
                silent ? 'border-line/50 text-faint/60' : 'border-line-strong bg-overlay text-dim hover:text-fg')}
              onClick={() => setSilentCategories((current) => {
                const next = new Set(current)
                if (next.has(category)) next.delete(category)
                else next.add(category)
                return next
              })}>
              <span aria-hidden className={cn('flex w-3 shrink-0 items-center justify-center', category === 'mcp_tool' ? 'text-warn' : KIND_TONE[category])}>
                {category === 'mcp_tool' ? MCP_GLYPH : KIND_GLYPH[category]}
              </span>
              {label}
              <span aria-hidden className="text-faint">{categoryCounts.get(category) ?? 0}</span>
            </button>
          })}
          <span className="ml-1.5 flex items-center gap-1.5">
            <DetailToggle label="edits" shortcut="e" pressed={details.edits} onToggle={() => toggleDetail('edits')} />
            <DetailToggle label="results" shortcut="r" pressed={details.results} onToggle={() => toggleDetail('results')} />
          </span>
          <label className="flex items-center gap-1.5 text-dim">
            <Icon icon="search" size={12} aria-hidden="true" />
            <input type="text" value={query} aria-label="Filter output" placeholder="Filter output…"
              onChange={(event) => setQuery(event.target.value)}
              className="w-40 bg-transparent font-mono text-xs text-fg outline-none placeholder:text-faint" />
          </label>
        </div>
        {crew && !embedded && crew.workers.length > 0 && <div role="toolbar" aria-label="Crew workers" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-5 py-1.5">
          <button aria-pressed={workerFilter === null} onClick={() => crew.onChange(null)}
            className={cn('border px-2 py-0.5 font-mono text-[11px] transition-colors',
              workerFilter === null ? 'border-line-strong bg-overlay text-fg' : 'border-line/50 text-dim hover:text-fg')}>All agents</button>
          {crew.workers.map((worker) => <button key={worker.id} aria-pressed={workerFilter === worker.id}
            title={`Show only ${worker.label}'s output`} onClick={() => crew.onChange(workerFilter === worker.id ? null : worker.id)}
            className={cn('flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[11px] transition-colors',
              workerFilter === worker.id ? 'border-line-strong bg-overlay text-fg' : 'border-line/50 text-dim hover:text-fg')}>
            <CrewWorkerLogo worker={worker} size={12} />
            {worker.label}
          </button>)}
        </div>}
        {history?.error && <div role="alert" className="shrink-0 px-5 py-2 text-xs text-danger">
          {history.error}
          <button className={cn(btn.ghost, 'ml-3')} onClick={() => load(attempt.current)}>Retry output</button>
        </div>}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={outputRef} role="log" aria-label="Task output" aria-busy={!!history?.loading} tabIndex={0}
            className="flex-1 min-h-0 min-w-0 px-5 pb-3 overflow-y-auto overscroll-contain [overflow-anchor:none] font-mono text-[12.5px] leading-[1.55] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
            onScroll={(event) => {
              if (!visible || restoringAnchor.current) return
              const output = event.currentTarget
              const atTail = history?.followingLatest === true && output.scrollHeight - output.scrollTop - output.clientHeight < 40
              if (atTail) {
                setFollow(true)
                setNewCount(0)
                anchor.current = null
              } else {
                if (follow) tailBaseline.current = events?.length ?? 0
                setFollow(false)
                captureAnchor()
              }
            }}>
            <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const row = item.index > 0 && item.index <= displayedRows.length ? displayedRows[item.index - 1] : null
                return <div key={item.key} ref={virtualizer.measureElement} data-index={item.index}
                  className="absolute left-0 top-0 w-full flow-root" style={{ transform: `translateY(${item.start}px)` }}>
                  {item.index === 0 ? <>
                    <PromptBlock label="Prompt" text={task.prompt} />
                    {!history?.loaded && !history?.error && <div role="status" aria-label="Loading output" className="space-y-2.5 py-6">
                      {[72, 88, 54, 80, 63].map((width) => (
                        <div key={width} className="h-3 bg-line/60 motion-safe:animate-breathe" style={{ width: `${width}%` }} />
                      ))}
                    </div>}
                    {history?.loaded && events?.length === 0 && task.status !== 'running' && <p className={PLACEHOLDER}>No output recorded.</p>}
                    {history?.loaded && history.hasOlder && <div className="flex justify-center py-1.5">
                      <button className={cn(btn.ghost, 'py-1 text-xs')} disabled={!!history.loading} onClick={() => load('older')}>
                        {history.loading === 'older' ? 'Loading earlier…' : 'Load earlier events'}
                      </button>
                    </div>}
                  </> : item.index === displayedRows.length + 1 ? <>
                    {filtering && visibleCount === 0 && (events?.length ?? 0) > 0 && <p className={PLACEHOLDER}>No events match the current filters.</p>}
                    <TaskActivity task={task} presentation={presentation} event={history?.followingLatest ? events?.at(-1) : undefined} className="mb-2 mt-2 ml-[26px]" />
                  </> : row?.kind === 'tool'
                    ? <ToolRow use={row.use} result={row.result} cwd={task.cwd} onOpenChanges={onOpenChanges}
                      useExpanded={isExpanded(row.use)} resultExpanded={isExpanded(row.result)}
                      useHidden={false} resultHidden={eventHidden(row.result)}
                      useCopied={copiedId === row.use.id} resultCopied={copiedId === row.result.id}
                      animate={fresh.has(row.use.id)} onToggle={toggleExpanded} onCopy={copyEvent}
                      highlight={highlightId !== null && rowContains(row, highlightId)}
                      media={media.groups.get(row.result.id)} mediaAnimate={mediaFresh(media.groups.get(row.result.id))} onOpenMedia={openMedia} />
                    : row && <EventRow event={row.event} expanded={isExpanded(row.event)} cwd={task.cwd} onOpenChanges={onOpenChanges}
                      hidden={false} copied={copiedId === row.event.id}
                      animate={fresh.has(row.event.id)} onToggle={toggleExpanded} onCopy={copyEvent}
                      highlight={highlightId === row.event.id}
                      media={media.groups.get(row.event.id)} mediaAnimate={mediaFresh(media.groups.get(row.event.id))} onOpenMedia={openMedia} />}
                </div>
              })}
            </div>
          </div>
          {newCount > 0 && !follow && history?.followingLatest === true ? <button
            className="absolute bottom-3 right-4 z-10 border border-line-strong bg-overlay px-3 py-1 text-xs text-fg shadow-[0_0_0_1px_var(--color-void)] hover:bg-hover motion-safe:animate-row-in"
            onClick={() => {
              if (history?.hasNewer) load('latest')
              else scrollToTail()
            }}>
            ↓ {newCount} new event{newCount === 1 ? '' : 's'}
          </button> : (!follow || history?.hasNewer || history?.followingLatest === false) && <button
            aria-label="Jump to latest" disabled={!!history?.loading}
            className="absolute bottom-3 right-4 z-10 flex size-7 items-center justify-center border border-line-strong bg-overlay text-dim shadow-[0_0_0_1px_var(--color-void)] hover:text-fg disabled:opacity-45 motion-safe:animate-row-in"
            onClick={() => load('latest')}>
            <Icon icon="chevron-down" size={14} aria-hidden="true" />
          </button>}
        </div>
        {lightboxKey !== null && <MediaLightbox items={media.items} currentKey={lightboxKey} onChange={openMedia} onClose={closeMedia} />}
      </div>}
    </section>
    </MediaActionsProvider>
  )
}

/**
 * The prompt opens the transcript rather than sitting above it: long prompts
 * clamp instead of squeezing the output, and reading one is a scroll away.
 */
function PromptBlock({ label, text }: { label: string; text: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => {
      if (!expanded) setClamped(element.scrollHeight > element.clientHeight + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [expanded, text])

  return (
    <section role="region" aria-label="Task prompt" tabIndex={0} className="corner-marks my-3 border border-line bg-raised px-4 py-3 font-sans focus-visible:outline focus-visible:outline-accent">
      <div className="mb-1.5 flex items-center gap-3 font-mono text-[11px] text-dim">
        <span className="font-medium tracking-[0.12em] uppercase"><span aria-hidden="true" className="text-accent">▸ </span>{label}</span>
        {(clamped || expanded) && <button className="text-ember-400 hover:text-ember-300 hover:underline" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>}
      </div>
      <div ref={ref} className={cn('text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]', !expanded && 'line-clamp-6')}>
        {text}
      </div>
    </section>
  )
}

const CATEGORY_LABEL: Record<TaskEventCategory, string> = {
  message: 'message',
  thinking: 'thinking',
  tool_use: 'tool_use',
  tool_result: 'tool_result',
  system: 'system',
  error: 'error'
}

const KIND_TONE: Record<TaskEventCategory, string> = {
  message: 'text-accent',
  thinking: 'text-run',
  tool_use: 'text-review',
  tool_result: 'text-cyan',
  system: 'text-ok',
  error: 'text-danger'
}

const KIND_GLYPH: Record<TaskEventCategory, string> = {
  message: '◇',
  thinking: '∴',
  tool_use: '$',
  tool_result: '✓',
  system: '•',
  error: '✕'
}

const MCP_GLYPH = '◈'
const EDIT_GLYPH = <Icon icon="pencil" size={12} />
const READ_GLYPH = <Icon icon="file" size={12} />
const READ_TOOL = /^read\b/i

const TEXT_TONE: Record<TaskEventCategory, string> = {
  message: 'text-fg',
  thinking: 'italic text-dim',
  tool_use: '',
  tool_result: 'text-dim',
  system: 'text-dim',
  error: 'text-danger'
}

const PROSE: Partial<Record<TaskEventCategory, string>> = {
  message: 'font-sans text-[13px] leading-[21px]',
  thinking: 'font-sans text-[13px] leading-[21px]'
}

const CLAMP_LINES: Record<TaskEventCategory, number> = {
  message: 15,
  thinking: 6,
  tool_use: 2,
  tool_result: 1,
  system: 2,
  error: 3
}

const LINE_CLAMP: Record<number, string> = {
  1: 'line-clamp-1',
  2: 'line-clamp-2',
  3: 'line-clamp-3',
  6: 'line-clamp-6',
  15: 'line-clamp-15'
}

const EVENT_ROW = 'group relative grid grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-2.5 py-[5px] outline-none transition-[background-color,box-shadow] duration-300 hover:bg-hover/40 focus-visible:bg-hover/40'

function toggleFromClick(event: ReactMouseEvent<HTMLElement>, onToggle: () => void): void {
  if (event.defaultPrevented) return
  const interactive = (event.target as HTMLElement).closest('a, button, input, textarea, select, summary, [tabindex]')
  if (interactive && interactive !== event.currentTarget) return
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return
  event.stopPropagation()
  onToggle()
}

function toggleFromKey(event: ReactKeyboardEvent<HTMLElement>, onToggle: () => void): void {
  if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
  event.preventDefault()
  onToggle()
}

function rowToggleProps(expandable: boolean, expanded: boolean, onToggle: () => void): HTMLAttributes<HTMLElement> {
  if (!expandable) return {}
  return {
    tabIndex: 0,
    'aria-expanded': expanded,
    title: expanded ? 'Click to collapse' : 'Click to expand',
    onClick: (event) => toggleFromClick(event, onToggle),
    onKeyDown: (event) => toggleFromKey(event, onToggle)
  }
}

function CopyButton({ copied, onCopy, group = 'row' }: { copied: boolean; onCopy: () => void; group?: 'row' | 'result' }): JSX.Element {
  return (
    <button type="button" aria-label={copied ? 'Copied' : 'Copy event'}
      onClick={(event) => {
        event.stopPropagation()
        onCopy()
      }}
      className={cn('absolute right-0 z-10 flex size-5 items-center justify-center border border-line-strong bg-overlay text-dim transition-opacity hover:text-fg focus-visible:opacity-100',
        group === 'row' ? 'top-[5px]' : 'top-0.5 right-1',
        copied ? 'opacity-100 text-ok' : group === 'row' ? 'opacity-0 group-hover:opacity-100' : 'opacity-0 group-hover/result:opacity-100')}>
      <Icon icon={copied ? 'check' : 'copy'} size={11} aria-hidden="true" />
    </button>
  )
}

function EventGlyph({ label, glyph, tone, tall }: { label: string; glyph: ReactNode; tone: string; tall?: boolean }): JSX.Element {
  return (
    <span title={label} className={cn('grid select-none place-items-center font-mono text-xs', tall ? 'h-[30px]' : 'h-[21px]', tone)}>
      <span aria-hidden="true" className="grid place-items-center">{glyph}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}

function EventTime({ ts, tall }: { ts: number; tall?: boolean }): JSX.Element {
  return (
    <time dateTime={new Date(ts).toISOString()} className={cn('select-none whitespace-nowrap font-mono text-[11px] text-dim tabular-nums max-[700px]:hidden', tall ? 'leading-[30px]' : 'leading-[21px]')}>
      {timeFormat.format(ts)}
    </time>
  )
}

const PREVIEW_CHARS_PER_LINE = 600
const EXPANDED_LINES = 400
const EXPANDED_CHARS = 40_000

function headLines(text: string, lines: number, chars: number): string {
  let end = -1
  for (let line = 0; line < lines; line++) {
    const next = text.indexOf('\n', end + 1)
    if (next < 0 ? text.length > chars : next > chars) return text.slice(0, end > 0 ? end : chars)
    if (next < 0) return text
    end = next
  }
  return end >= text.length - 1 ? text : text.slice(0, end)
}

function countLines(text: string): number {
  if (!text) return 0
  let count = 1
  for (let index = text.indexOf('\n'); index >= 0 && index < text.length - 1; index = text.indexOf('\n', index + 1)) count++
  return count
}

function ClampedText({ text, lines, expanded, className, markdown, cwd, showMoreLink, onToggle, onTruncated }: {
  text: string
  lines: number
  expanded: boolean
  className?: string
  markdown?: boolean
  cwd?: string
  showMoreLink?: boolean
  onToggle?: () => void
  onTruncated?: (truncated: boolean) => void
}): JSX.Element {
  const textRef = useRef<HTMLDivElement>(null)
  const [truncated, setTruncated] = useState(false)
  const [complete, setComplete] = useState(false)
  const shown = useMemo(() => {
    if (markdown || (expanded && complete)) return text
    return expanded ? headLines(text, EXPANDED_LINES, EXPANDED_CHARS) : headLines(text, lines + 1, lines * PREVIEW_CHARS_PER_LINE)
  }, [complete, expanded, markdown, text, lines])
  const shortened = shown.length < text.length
  const remainingLines = useMemo(() => expanded && shortened ? countLines(text) - countLines(shown) : 0, [expanded, shortened, shown, text])
  useLayoutEffect(() => {
    const element = textRef.current
    if (!element) return
    let clamped = shortened
    if (!clamped && expanded) {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight)
      clamped = Number.isFinite(lineHeight) && element.scrollHeight > lineHeight * lines + 1
    } else if (!clamped) {
      clamped = element.scrollHeight > element.clientHeight + 1
    }
    setTruncated(clamped)
    onTruncated?.(clamped)
  }, [expanded, shown, shortened, lines, onTruncated])
  return (
    <span className="relative block min-w-0">
      {markdown
        ? <div ref={textRef} className={cn('break-words [overflow-wrap:anywhere] [&>*+*]:mt-2', expanded ? 'block' : LINE_CLAMP[lines], className)}>
          {text ? <MessageMarkdown text={text} cwd={cwd} /> : ' '}
        </div>
        : <div ref={textRef} className={cn('whitespace-pre-wrap break-words [overflow-wrap:anywhere]', expanded ? 'block' : LINE_CLAMP[lines], className)}>
          {shown || ' '}
        </div>}
      {expanded && shortened && <button type="button"
        onClick={(event) => {
          event.stopPropagation()
          setComplete(true)
        }}
        className="mt-0.5 block text-[11px] text-faint hover:text-fg">
        … {remainingLines > 0 ? `${remainingLines} more line${remainingLines === 1 ? '' : 's'}` : 'more'} · show all
      </button>}
      {showMoreLink && truncated && onToggle && <button type="button" aria-expanded={expanded}
        onClick={(event) => {
          event.stopPropagation()
          onToggle()
        }}
        className="mt-0.5 font-mono text-[11px] text-accent hover:underline">
        {expanded ? 'Show less' : 'Show more'}
      </button>}
    </span>
  )
}

function relativePath(path: string, cwd: string): string {
  const root = cwd.endsWith('/') ? cwd : `${cwd}/`
  return path.startsWith(root) ? path.slice(root.length) : path
}

function PathLabel({ path }: { path: string }): JSX.Element {
  const slash = path.lastIndexOf('/')
  return <span className="min-w-0 truncate">{slash >= 0 && <span className="text-dim">{path.slice(0, slash + 1)}</span>}{path.slice(slash + 1)}</span>
}

function DetailToggle({ label, shortcut, pressed, onToggle }: { label: string; shortcut: string; pressed: boolean; onToggle: () => void }): JSX.Element {
  return (
    <button type="button" aria-pressed={pressed} title={`${pressed ? 'Hide' : 'Show'} ${label} by default (${shortcut})`} onClick={onToggle}
      className={cn('flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[11px] leading-[16.5px] transition-colors',
        pressed ? 'border-accent bg-ember-950 text-ember-300' : 'border-line-strong bg-overlay text-dim hover:text-fg')}>
      <span aria-hidden="true" className={cn("grid size-3 place-items-center border text-[9px] leading-none", pressed ? "border-accent text-accent after:content-['✓']" : 'border-faint')} />
      {label}
    </button>
  )
}

const EDIT_PREVIEW_LINES = 12

function EditDiff({ edits, cwd, onOpenChanges }: { edits: TaskEventEdit[]; cwd: string; onOpenChanges?: () => void }): JSX.Element {
  const [complete, setComplete] = useState<ReadonlySet<string>>(new Set())
  return (
    <div className="cursor-default border-t border-line text-[12px] leading-5">
      {edits.map((edit, editIndex) => {
        const lines = taskEventEditLines(edit)
        const showAll = complete.has(edit.path)
        const shown = showAll ? lines : lines.slice(0, EDIT_PREVIEW_LINES)
        const hidden = lines.slice(shown.length)
        const hiddenAdds = hidden.filter((line) => line.kind === 'add').length
        const hiddenChanges = hidden.filter((line) => line.kind !== 'hunk').length
        const omitted = edit.omitted ?? 0
        return <div key={edit.path} aria-label={`Changes in ${relativePath(edit.path, cwd)}`} role="group" className={cn(editIndex > 0 && 'border-t border-line')}>
          {edits.length > 1 && <div className="flex h-[23px] min-w-0 items-center gap-2.5 px-2.5 text-soft">
            <PathLabel path={relativePath(edit.path, cwd)} />
            <span className="ml-auto flex shrink-0 gap-2.5">
              {edit.additions > 0 && <span className="text-ok">+{edit.additions}</span>}
              {edit.deletions > 0 && <span className="text-danger-text">−{edit.deletions}</span>}
            </span>
          </div>}
          <div className="py-1">
            {shown.map((line, index) => line.kind === 'hunk'
              ? line.text === '@@' ? (index > 0 && <div key={index} aria-hidden="true" className="px-2.5 text-dim">⋯</div>)
                : <div key={index} className="truncate px-2.5 text-dim">{line.text}</div>
              : <div key={index} className={cn('grid grid-cols-[34px_34px_16px_minmax(0,1fr)] whitespace-pre',
                line.kind === 'add' ? 'bg-ok/11 text-fg' : line.kind === 'delete' ? 'bg-danger/11 text-fg' : 'text-soft')}>
                <span className="select-none pr-2 text-right text-dim tabular-nums">{line.oldLine ?? ''}</span>
                <span className="select-none pr-2 text-right text-dim tabular-nums">{line.newLine ?? ''}</span>
                <span aria-hidden="true" className={cn('select-none text-center', line.kind === 'add' ? 'text-ok' : line.kind === 'delete' ? 'text-danger-text' : '')}>
                  {line.kind === 'add' ? '+' : line.kind === 'delete' ? '−' : ' '}
                </span>
                <code className="overflow-hidden text-ellipsis font-[inherit]">{line.text || ' '}</code>
              </div>)}
          </div>
          {hiddenChanges > 0 && <button type="button" onClick={() => setComplete((current) => new Set(current).add(edit.path))}
            className="flex h-[26px] w-full items-center gap-1.5 border-t border-line px-2.5 text-left text-[11px] text-dim hover:bg-hover hover:text-fg">
            <Icon icon="chevron-down" size={13} aria-hidden="true" />
            {hiddenAdds === hiddenChanges ? `Show ${hiddenAdds} more added line${hiddenAdds === 1 ? '' : 's'}` : `Show ${hiddenChanges} more line${hiddenChanges === 1 ? '' : 's'}`}
          </button>}
          {hiddenChanges === 0 && omitted > 0 && <div className="flex h-[26px] items-center gap-3 border-t border-line px-2.5 text-[11px] text-dim">
            <span>… {omitted} more lines</span>
            {onOpenChanges && <button type="button" className="text-ember-400 hover:text-ember-300 hover:underline" onClick={onOpenChanges}>open in Diff ↗</button>}
          </div>}
        </div>
      })}
    </div>
  )
}

function toolParts(event: TaskEvent, cwd: string): { verb: string; target: string; description: string } {
  const [toolName, ...rest] = event.text.split('\n')
  const description = rest.join('\n')
  const edits = event.edits
  if (edits?.length) {
    const more = edits.length > 1 ? ` +${edits.length - 1} ${edits.length === 2 ? 'file' : 'files'}` : ''
    return { verb: toolName, target: `${relativePath(edits[0].path, cwd)}${more}`, description }
  }
  return { verb: toolName, target: relativePath(description.split('\n', 1)[0] ?? '', cwd), description }
}

function EditCounts({ edits }: { edits: TaskEventEdit[] }): JSX.Element {
  const additions = edits.reduce((sum, edit) => sum + edit.additions, 0)
  const deletions = edits.reduce((sum, edit) => sum + edit.deletions, 0)
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2.5">
      {additions > 0 && <span className="text-ok">+{additions}</span>}
      {deletions > 0 && <span className="text-danger-text">−{deletions}</span>}
    </span>
  )
}

function ToolOutcome({ use, result }: { use: TaskEvent; result: TaskEvent }): JSX.Element {
  const failed = result.category === 'error'
  const pending = !failed && !result.text && !result.media?.length
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2.5 text-dim">
      {use.edits?.length ? <EditCounts edits={use.edits} /> : null}
      {use.edits?.length ? !pending && !failed && <span>applied</span> : null}
      {pending ? <StatusGlyph glyph="running" className="text-run" /> : failed
        ? <span className="text-danger" title="Failed">✕</span>
        : <span className="text-ok" title="Succeeded">✓</span>}
    </span>
  )
}

function ToolResultRow({ result, read, readPaths, expanded, hidden, copied, onToggle, onCopy }: {
  result: TaskEvent
  read: boolean
  readPaths: string[]
  expanded: boolean
  hidden: boolean
  copied: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
}): JSX.Element {
  const failed = result.category === 'error'
  const lineCount = useMemo(() => countLines(result.text), [result.text])
  const files = read && !failed && !expanded && readPaths.length > 0
  return (
    <div data-event-id={result.id} data-output-category={result.category} {...rowToggleProps(true, expanded, () => onToggle(result.id))}
      className={cn('group/result relative flex cursor-pointer items-start gap-2.5 border-t border-line px-2.5 py-0.5 outline-none hover:bg-hover/60 focus-visible:bg-hover/60',
        (hidden || (!result.text && !result.media?.length)) && 'hidden')}>
      <span className="sr-only">{failed ? 'Error' : 'Result'}</span>
      <span className="min-w-0 flex-1">
        {files
          ? readPaths.map((path) => <span key={path} className="flex h-[23px] min-w-0 items-center text-soft"><PathLabel path={path} /></span>)
          : <ClampedText text={result.text} lines={CLAMP_LINES.tool_result} expanded={expanded}
            className={failed ? 'text-danger' : 'text-dim'} onToggle={() => onToggle(result.id)} />}
      </span>
      {!expanded && lineCount > 1 && <span className={cn('shrink-0 select-none text-dim tabular-nums', files && 'leading-[23px]')}>{lineCount} lines</span>}
      <CopyButton copied={copied} group="result" onCopy={() => onCopy(result.id, result.text)} />
    </div>
  )
}

const ToolRow = memo(function ToolRow({ use, result, cwd, onOpenChanges, useExpanded, resultExpanded, useHidden, resultHidden, useCopied, resultCopied, animate, highlight, onToggle, onCopy, media, mediaAnimate, onOpenMedia }: {
  use: TaskEvent
  result: TaskEvent
  cwd: string
  onOpenChanges?: () => void
  useExpanded: boolean
  resultExpanded: boolean
  useHidden: boolean
  resultHidden: boolean
  useCopied: boolean
  resultCopied: boolean
  animate: boolean
  highlight: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
  media?: MediaGroup
  mediaAnimate: boolean
  onOpenMedia: (key: string) => void
}): JSX.Element {
  const mcpTool = isMcpTool(use)
  const edits = use.edits?.length ? use.edits : undefined
  const { verb, target, description } = toolParts(use, cwd)
  const read = !edits && !mcpTool && READ_TOOL.test(verb)
  const readPaths = read ? description.split('\n').map((line) => relativePath(line.trim(), cwd)).filter(Boolean) : []
  const label = mcpTool ? 'mcp_tool' : edits ? 'edit' : 'tool_use'
  const glyph = mcpTool ? MCP_GLYPH : edits ? EDIT_GLYPH : read ? READ_GLYPH : KIND_GLYPH.tool_use
  return (
    <div data-output-category={mcpTool ? 'mcp_tool' : 'tool_use'} data-event-id={use.id} data-jump-highlight={highlight ? '' : undefined} {...rowToggleProps(true, useExpanded, () => onToggle(use.id))}
      className={cn(EVENT_ROW, 'cursor-pointer', animate && 'motion-safe:animate-row-in', useHidden && 'hidden', highlight && JUMP_HIGHLIGHT)}>
      <EventGlyph label={label} glyph={glyph} tone={mcpTool ? 'text-warn' : KIND_TONE.tool_use} tall />
      <div className="min-w-0">
        <div className="border border-line bg-raised font-mono text-xs leading-5">
          <div className="flex h-7 min-w-0 items-center gap-2.5 px-2.5">
            <span className="shrink-0 font-semibold">{verb}</span>
            {target && <span className="min-w-0 truncate text-soft">{target}</span>}
            <ToolOutcome use={use} result={result} />
          </div>
          {useExpanded && !edits && description && <div className="border-t border-line px-2.5 py-1">
            <ClampedText text={description} lines={CLAMP_LINES.tool_use} expanded className="text-soft" />
          </div>}
          {edits && useExpanded && <EditDiff edits={edits} cwd={cwd} onOpenChanges={onOpenChanges} />}
          <ToolResultRow result={result} read={read} readPaths={readPaths} expanded={resultExpanded} hidden={resultHidden} copied={resultCopied} onToggle={onToggle} onCopy={onCopy} />
        </div>
        {media && !resultHidden && <MediaGroupView group={media} animate={mediaAnimate} onOpen={onOpenMedia} className="mt-1.5 mb-0.5 cursor-default" />}
      </div>
      <EventTime ts={use.ts} tall />
      <CopyButton copied={useCopied} onCopy={() => onCopy(use.id, use.text)} />
    </div>
  )
})

const EventRow = memo(function EventRow({ event, expanded, cwd, onOpenChanges, hidden, copied, animate, highlight, onToggle, onCopy, media, mediaAnimate, onOpenMedia }: {
  event: TaskEvent
  expanded: boolean
  cwd: string
  onOpenChanges?: () => void
  hidden: boolean
  copied: boolean
  animate: boolean
  highlight: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
  media?: MediaGroup
  mediaAnimate: boolean
  onOpenMedia: (key: string) => void
}): JSX.Element {
  const uncommitted = event.kind === 'did_not_commit'
  const tool = event.category === 'tool_use'
  const mcpTool = isMcpTool(event)
  const toolResult = isToolResult(event)
  const lines = toolResult ? CLAMP_LINES.tool_result : CLAMP_LINES[event.category]
  const prose = PROSE[event.category]
  const [truncated, setTruncated] = useState(false)
  const onTruncated = useCallback((value: boolean): void => setTruncated(value), [])
  const expandable = tool || toolResult || truncated
  const edits = tool && event.edits?.length ? event.edits : undefined
  const parts = tool ? toolParts(event, cwd) : null
  return (
    <div data-output-category={mcpTool ? 'mcp_tool' : event.category} data-event-id={event.id} data-jump-highlight={highlight ? '' : undefined} {...rowToggleProps(expandable, expanded, () => onToggle(event.id))}
      className={cn(EVENT_ROW, expandable && 'cursor-pointer', highlight && JUMP_HIGHLIGHT,
        animate && 'motion-safe:animate-row-in', hidden && 'hidden')}>
      <EventGlyph label={mcpTool ? 'mcp_tool' : edits ? 'edit' : CATEGORY_LABEL[event.category]}
        glyph={uncommitted ? '▲' : mcpTool ? MCP_GLYPH : edits ? EDIT_GLYPH : KIND_GLYPH[event.category]}
        tone={uncommitted ? 'text-warn' : mcpTool ? 'text-warn' : KIND_TONE[event.category]} tall={tool} />
      <div className="min-w-0">
        {parts ? <div className="border border-line bg-raised font-mono text-xs leading-5">
          <div className="flex h-7 min-w-0 items-center gap-2.5 px-2.5">
            <span className="shrink-0 font-semibold">{parts.verb}</span>
            {parts.target && <span className="min-w-0 truncate text-soft">{parts.target}</span>}
            {edits && <EditCounts edits={edits} />}
          </div>
          {expanded && !edits && parts.description && <div className="border-t border-line px-2.5 py-1">
            <ClampedText text={parts.description} lines={CLAMP_LINES.tool_use} expanded className="text-soft" />
          </div>}
          {edits && expanded && <EditDiff edits={edits} cwd={cwd} onOpenChanges={onOpenChanges} />}
        </div>
          : <ClampedText text={event.text} lines={lines} expanded={expanded}
            className={cn(prose ?? 'leading-[21px]', uncommitted ? 'text-warn' : TEXT_TONE[event.category])}
            markdown={event.category === 'message' || event.category === 'thinking'}
            cwd={cwd}
            showMoreLink={event.category === 'message' || event.category === 'thinking'}
            onToggle={() => onToggle(event.id)} onTruncated={onTruncated} />}
        {media && <MediaGroupView group={media} animate={mediaAnimate} onOpen={onOpenMedia} className="mt-1.5 mb-0.5 cursor-default" />}
      </div>
      <EventTime ts={event.ts} tall={tool} />
      <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
    </div>
  )
})
