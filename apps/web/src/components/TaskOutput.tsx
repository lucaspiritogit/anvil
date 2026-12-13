import type { CSSProperties, HTMLAttributes, JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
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
import { Icon, type IconName } from '../icons'
import { TaskActivity } from './TaskActivity'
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
}, (previous, next) => previous.task.id === next.task.id && !previous.visible && !next.visible || sameProps(previous, next))

function sameProps(previous: TaskOutputProps, next: TaskOutputProps): boolean {
  const keys = Object.keys(next) as (keyof TaskOutputProps)[]
  return keys.length === Object.keys(previous).length && keys.every((key) => previous[key] === next[key])
}

type Permission = 'allowed' | 'cancelled'

type Row =
  | { kind: 'event'; event: TaskEvent; permission?: Permission; permissionId?: string }
  | { kind: 'tool'; use: TaskEvent; result: TaskEvent; permission?: Permission; permissionId?: string }

const PERMISSION_EVENT = /^(Allowed|Cancelled) tool permission: (.*)$/
const PERMISSION_LOOKBACK = 6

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
    const permission = event.category === 'system' ? PERMISSION_EVENT.exec(event.text) : null
    const owner = permission ? permissionOwner(rows, event, permission[2]) : undefined
    if (owner && permission) {
      owner.permission = permission[1] === 'Allowed' ? 'allowed' : 'cancelled'
      owner.permissionId = event.id
      continue
    }
    if (event.category === 'tool_use' && next && (next.category === 'tool_result' || next.id.startsWith('tool-result:'))) {
      rows.push({ kind: 'tool', use: event, result: next })
      index++
    } else {
      rows.push({ kind: 'event', event })
    }
  }
  return rows
}

function permissionOwner(rows: Row[], event: TaskEvent, title: string): Row | undefined {
  let nearest: Row | undefined
  for (let index = rows.length - 1; index >= Math.max(0, rows.length - PERMISSION_LOOKBACK); index--) {
    const row = rows[index]
    const use = row.kind === 'tool' ? row.use : row.event.category === 'tool_use' ? row.event : null
    if (!use || row.permission || use.workerId !== event.workerId) continue
    if (use.text.includes(title) || use.title === title) return row
    nearest ??= row
  }
  return nearest
}

function rowId(row: Row): string {
  return row.kind === 'tool' ? row.use.id : row.event.id
}

function rowContains(row: Row, id: string): boolean {
  return row.permissionId === id || (row.kind === 'tool' ? row.use.id === id || row.result.id === id : row.event.id === id)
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
    if (detailIds.results.has(event.id)) return (details.results || event.category === 'error') !== toggled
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
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [fullTrace, setFullTrace] = useState(false)
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const matchedRows = useMemo(() => rows.filter((row) => !eventHidden(row.kind === 'tool' ? row.use : row.event)), [rows, eventHidden])
  const { displayedRows, groups } = useMemo(() => {
    const groups = new Map<Row, { count: number; summary: string }>()
    if (fullTrace || details.results || normalizedQuery || silentCategories.size) return { displayedRows: matchedRows, groups }
    const displayedRows: Row[] = []
    const routine = (row: Row): row is Extract<Row, { kind: 'tool' }> =>
      row.kind === 'tool' && row.result.category === 'tool_result' && !!row.result.text &&
      !row.permission && !row.result.media?.length && !row.use.media?.length && !row.use.edits?.length &&
      ['read', 'search', 'shell'].includes(rowStepKind(row))
    for (let index = 0; index < matchedRows.length;) {
      const first = matchedRows[index]
      let end = index + 1
      if (routine(first)) {
        while (end < matchedRows.length) {
          const next = matchedRows[end]
          if (!routine(next) || next.use.workerId !== first.use.workerId) break
          end++
        }
      }
      const grouped = end - index >= 3
      if (grouped) {
        const counts = new Map<StepKind, number>()
        for (let i = index; i < end; i++) {
          const kind = rowStepKind(matchedRows[i])
          counts.set(kind, (counts.get(kind) ?? 0) + 1)
        }
        const summary = [...counts].map(([kind, count]) => `${STEP_STYLE[kind].label} ×${count}`).join('  ')
        groups.set(first, { count: end - index, summary })
      }
      if (grouped && !openGroups.has(rowId(first))) displayedRows.push(first)
      else for (let i = index; i < end; i++) displayedRows.push(matchedRows[i])
      index = end
    }
    return { displayedRows, groups }
  }, [matchedRows, fullTrace, openGroups, details.results, normalizedQuery, silentCategories])
  const visibleCount = useMemo(() =>
    matchedRows.reduce((count, row) => count + (row.kind === 'tool' && !eventHidden(row.result) ? 2 : 1), 0),
  [matchedRows, eventHidden])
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
  const thinkingLabels = useMemo(() => {
    const labels = new Map<string, string>()
    if (!events) return labels
    events.forEach((event, index) => {
      if (event.category !== 'thinking') return
      const next = events[index + 1]
      if (!next) labels.set(event.id, 'Thinking…')
      else labels.set(event.id, next.ts - event.ts >= 1000 ? `Thought for ${formatDuration(next.ts - event.ts)}` : 'Thought')
    })
    return labels
  }, [events])
  const live = task.status === 'running'
  const turn = useMemo(() => {
    const steps: TurnStep[] = []
    const files = new Set<string>()
    let last = 0
    for (const row of rows) {
      const head = row.kind === 'tool' ? row.use : row.event
      if (workerFilter !== null && head.workerId !== workerFilter) continue
      last = Math.max(last, head.ts)
      for (const edit of head.edits ?? []) files.add(edit.path)
      const kind = rowStepKind(row)
      if (kind === 'system') continue
      const result = row.kind === 'tool' ? row.result : undefined
      steps.push({ kind, failed: result?.category === 'error', pending: !!result && result.category !== 'error' && !result.text && !result.media?.length })
    }
    return { steps, files: files.size, last }
  }, [rows, workerFilter])
  const turnWorker = workerFilter !== null ? crew?.workers.find((worker) => worker.id === workerFilter) : undefined
  const headRef = useRef<HTMLDivElement>(null)
  const [headHeight, setHeadHeight] = useState(0)
  useLayoutEffect(() => {
    const head = headRef.current
    if (!head) return
    const measure = (): void => setHeadHeight(head.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(head)
    return () => observer.disconnect()
  }, [visible])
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
    scrollMargin: headHeight,
    estimateSize: (index) => index === 0 ? 150 : index === displayedRows.length + 1 ? 80 : isStepRow(displayedRows[index - 1]) ? 38 : 50,
    overscan: 8
  })

  const captureAnchor = (): void => {
    const output = outputRef.current
    if (!output || !visible) return
    const top = output.getBoundingClientRect().top
    const row = Array.from(output.querySelectorAll<HTMLElement>('[data-event-id]'))
      .find((row) => row.getClientRects().length > 0 && row.getBoundingClientRect().bottom > top)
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
    if (groups.size) {
      setFullTrace(true)
      return
    }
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
        const match = current.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(id)}"]`)
        const target = match && match.getClientRects().length === 0 ? match.parentElement?.closest<HTMLElement>('[data-event-id]') ?? null : match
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
        <div role="toolbar" aria-label="Output filters" className="shrink-0 border-b border-line">
          <div className="flex flex-wrap items-center gap-3 px-5 py-2">
            <div className="flex border border-line-strong">
              {[{ label: 'Focus', all: false }, { label: 'All steps', all: true }].map(({ label, all }) => (
                <button key={label} aria-pressed={fullTrace === all} onClick={() => setFullTrace(all)}
                  className={cn('px-2.5 py-1 font-mono text-[11px]', fullTrace === all ? 'bg-hover text-fg shadow-[inset_0_-2px_var(--color-accent)]' : 'text-dim hover:text-fg')}>
                  {label}
                </button>
              ))}
            </div>
            <nav aria-label="Output history" className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span role="status" className="text-dim">{history?.loading ? 'Loading output…' : history?.loaded ? `${filtering ? `${visibleCount} of ` : ''}${events?.length ?? 0} events · ${history.followingLatest ? 'Latest' : 'History'}` : ''}</span>
              {jumpNotice && <span role="status" className="text-warn">{jumpNotice}</span>}
            </nav>
            <label className="ml-auto flex items-center gap-2 border-b border-line-strong py-1 text-dim focus-within:border-accent">
              <Icon icon="search" size={12} aria-hidden="true" />
              <input type="text" value={query} aria-label="Filter output" placeholder="Filter output…"
                onChange={(event) => setQuery(event.target.value)}
                className="w-28 bg-transparent font-mono text-xs text-fg outline-none placeholder:text-dim" />
            </label>
            <button aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}
              className={cn('flex items-center gap-2 px-2 py-1 font-mono text-xs hover:bg-hover', filtersOpen || silentCategories.size || workerFilter ? 'text-accent' : 'text-soft')}>
              Filters {silentCategories.size > 0 && `(${silentCategories.size} hidden)`}
              <Icon icon="chevron-down" size={12} className={cn(filtersOpen && 'rotate-180')} />
            </button>
          </div>
          {filtersOpen && <div className="max-h-[30vh] overflow-y-auto bg-raised">
            <div className="flex flex-wrap items-center gap-1.5 px-5 py-2">
              {OUTPUT_FILTER_CATEGORIES.map((category) => {
                const silent = silentCategories.has(category)
                const label = category === 'mcp_tool' ? 'mcp_tool' : CATEGORY_LABEL[category]
                return <button key={category} aria-pressed={!silent}
                  title={`${silent ? 'Show' : 'Hide'} ${label} events`}
                  className={cn('flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[11px] leading-[16.5px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
                    silent ? 'border-line/50 text-faint/60' : 'border-line-strong bg-overlay text-dim hover:text-fg')}
                  onClick={() => setSilentCategories((current) => {
                    const next = new Set(current)
                    if (next.has(category)) next.delete(category)
                    else next.add(category)
                    return next
                  })}>
                  <span aria-hidden className={cn('flex w-3 shrink-0 items-center justify-center', category === 'mcp_tool' ? 'text-warn' : KIND_TONE[category])}>
                    <Icon icon={category === 'mcp_tool' ? MCP_ICON : KIND_ICON[category]} size={12} />
                  </span>
                  {label}
                  <span aria-hidden className={silent ? 'text-faint/60' : 'text-dim'}>{categoryCounts.get(category) ?? 0}</span>
                </button>
              })}
              <span className="ml-1.5 flex items-center gap-1.5">
                <DetailToggle label="edits" shortcut="e" pressed={details.edits} onToggle={() => toggleDetail('edits')} />
                <DetailToggle label="results" shortcut="r" pressed={details.results} onToggle={() => toggleDetail('results')} />
              </span>
            </div>
            {crew && !embedded && crew.workers.length > 0 && <div role="toolbar" aria-label="Crew workers" className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-line px-5 py-1.5">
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
          </div>}
        </div>
        {history?.error && <div role="alert" className="shrink-0 px-5 py-2 text-xs text-danger">
          {history.error}
          <button className={cn(btn.ghost, 'ml-3')} onClick={() => load(attempt.current)}>Retry output</button>
        </div>}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={outputRef} role="log" aria-label="Task output" aria-busy={!!history?.loading} tabIndex={0}
            className="relative flex-1 min-h-0 min-w-0 px-5 pb-4 overflow-y-auto overscroll-contain [overflow-anchor:none] text-[13px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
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
            <div ref={headRef} className="-mx-5 flex flex-col gap-2 border-b border-line bg-canvas px-5 pt-3 pb-2">
              <PromptBlock text={task.prompt} ts={task.startedAt} />
              <TurnHead worker={turnWorker ?? { agentId: task.agentId, model: task.model }} label={turnWorker?.label ?? task.agentLabel}
                steps={turn.steps} live={live && !!history?.followingLatest} partial={!!history?.hasOlder} files={turn.files}
                duration={Math.max(0, (task.endedAt ?? turn.last) - task.startedAt)} />
            </div>
            <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const row = item.index > 0 && item.index <= displayedRows.length ? displayedRows[item.index - 1] : null
                const grouped = row && groups.get(row)
                const groupOpen = row && openGroups.has(rowId(row))
                const railStart = item.index === 1
                const railEnd = item.index === displayedRows.length
                const use = row?.kind === 'tool' ? row.use : row?.event.category === 'tool_use' ? row.event : null
                const result = row?.kind === 'tool' ? row.result : undefined
                const mediaGroup = row ? media.groups.get(result?.id ?? rowId(row)) : undefined
                return <div key={item.key} ref={virtualizer.measureElement} data-index={item.index}
                  className={cn('absolute left-0 top-0 w-full flow-root', item.index === 0 ? 'pt-1.5' : item.index === displayedRows.length + 1 && 'pt-2')} style={{ transform: `translateY(${item.start - headHeight}px)` }}>
                  {item.index === 0 ? <>
                    {!history?.loaded && !history?.error && <div role="status" aria-label="Loading output" className="space-y-2.5 py-6">
                      {[72, 88, 54, 80, 63].map((width) => (
                        <div key={width} className="h-3 bg-line/60 motion-safe:animate-breathe" style={{ width: `${width}%` }} />
                      ))}
                    </div>}
                    {history?.loaded && events?.length === 0 && task.status !== 'running' && <p className={PLACEHOLDER}>No output recorded.</p>}
                    {history?.loaded && history.hasOlder && <div className="flex justify-center pt-3">
                      <button className={cn(btn.ghost, 'py-1 text-xs')} disabled={!!history.loading} onClick={() => load('older')}>
                        {history.loading === 'older' ? 'Loading earlier…' : 'Load earlier events'}
                      </button>
                    </div>}
                  </> : item.index === displayedRows.length + 1 ? <>
                    {filtering && visibleCount === 0 && (events?.length ?? 0) > 0 && <p className={PLACEHOLDER}>No events match the current filters.</p>}
                    <TaskActivity task={task} presentation={presentation} event={history?.followingLatest ? events?.at(-1) : undefined} className="mb-2" />
                  </> : row && <>
                    {grouped && <button aria-expanded={!!groupOpen} data-event-id={groupOpen ? undefined : rowId(row)}
                      onClick={() => setOpenGroups((current) => {
                        const next = new Set(current)
                        if (groupOpen) next.delete(rowId(row))
                        else next.add(rowId(row))
                        return next
                      })}
                      className="group flex w-full items-center gap-3 py-3 text-left font-mono text-xs text-dim hover:text-fg">
                      <span className="grid size-6 place-items-center border border-line-strong bg-raised text-accent">
                        <Icon icon={groupOpen ? "chevron-down" : "chevron-right"} size={14} />
                      </span>
                      <span className="shrink-0 text-soft">{grouped.count} tool calls</span>
                      <span className="truncate whitespace-pre">{grouped.summary}</span>
                      <span className="h-px flex-1 bg-line" />
                      <span className="text-[11px] group-hover:text-accent">{groupOpen ? 'Collapse' : 'Expand'}</span>
                    </button>}
                    {(!grouped || groupOpen) && <div>
                      {use
                        ? <ToolRow use={use} result={result} permission={row.permission} railStart={railStart} railEnd={railEnd} cwd={task.cwd} live={live} onOpenChanges={onOpenChanges}
                          open={result && !use.edits?.length ? isExpanded(result) : isExpanded(use)} resultOpen={!!result && isExpanded(result)}
                          resultHidden={!!result && eventHidden(result)}
                          useCopied={copiedId === use.id} resultCopied={!!result && copiedId === result.id}
                          animate={fresh.has(use.id)} onToggle={toggleExpanded} onCopy={copyEvent}
                          highlight={highlightId !== null && rowContains(row, highlightId)}
                          media={mediaGroup} mediaAnimate={mediaFresh(mediaGroup)} onOpenMedia={openMedia} />
                        : row.kind === 'event' && <EventRow event={row.event} railStart={railStart} railEnd={railEnd} expanded={isExpanded(row.event)} cwd={task.cwd}
                          copied={copiedId === row.event.id} thinking={thinkingLabels.get(row.event.id) === 'Thinking…' && !(live && history?.followingLatest) ? 'Thought' : thinkingLabels.get(row.event.id)}
                          animate={fresh.has(row.event.id)} onToggle={toggleExpanded} onCopy={copyEvent}
                          highlight={highlightId === row.event.id}
                          media={mediaGroup} mediaAnimate={mediaFresh(mediaGroup)} onOpenMedia={openMedia} />}
                    </div>}
                  </>}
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

type TurnStep = { kind: StepKind; failed: boolean; pending: boolean }
const STRIP_MAX = 48

function TurnHead({ worker, label, steps, live, partial, files, duration }: {
  worker: Pick<CrewWorker, 'agentId' | 'model'>
  label: string
  steps: TurnStep[]
  live: boolean
  partial: boolean
  files: number
  duration: number
}): JSX.Element {
  const shown = steps.slice(-STRIP_MAX)
  const hidden = steps.length - shown.length
  const summary = [
    (steps.length > 0 || partial) && `${steps.length}${partial ? '+' : ''} step${steps.length === 1 && !partial ? '' : 's'}`,
    duration >= 1000 && formatDuration(duration),
    files > 0 && `${files} file${files === 1 ? '' : 's'} changed`
  ].filter(Boolean).join(' · ')
  return (
    <div className="flex h-6 min-w-0 items-center gap-3 font-mono text-[11px] text-dim">
      <span className="flex shrink-0 items-center gap-1.5 font-semibold uppercase tracking-[.12em] text-soft">
        <CrewWorkerLogo worker={worker} size={13} />
        {label}
      </span>
      {steps.length > 0 && <span role="img" aria-label={`${summary}: ${steps.map((step) => step.failed ? `${STEP_STYLE[step.kind].label} failed` : STEP_STYLE[step.kind].label).join(', ')}`}
        className="flex min-w-0 items-center gap-0.5 overflow-hidden">
        {hidden > 0 && <span aria-hidden="true" className="mr-1 shrink-0">+{hidden}</span>}
        {shown.map((step, index) => <i key={index} aria-hidden="true"
          className={cn('h-3 w-1 shrink-0 [background:var(--step-color)]', live && step.pending && index === shown.length - 1 && 'motion-safe:animate-blink')}
          style={stepColor(step.kind, step.failed)} />)}
      </span>}
      <span className="ml-auto shrink-0 truncate">{summary}</span>
    </div>
  )
}

const promptTimeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })

function PromptBlock({ text, ts }: { text: string; ts: number }): JSX.Element {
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
    <section role="region" aria-label="Task prompt" tabIndex={0} className="bg-raised px-4 py-3 font-sans shadow-[inset_2px_0_0_0_var(--color-accent)] focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-accent">
      <div className="mb-1 flex items-center gap-3 font-mono text-[11px] text-dim">
        <span className="flex items-center gap-1.5"><Icon icon="user" size={12} aria-hidden="true" />You</span>
        {(clamped || expanded) && <button className="text-ember-400 hover:text-ember-300 hover:underline" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>}
        <time className="ml-auto tabular-nums" dateTime={new Date(ts).toISOString()}>{promptTimeFormat.format(ts)}</time>
      </div>
      <div ref={ref} className={cn('text-sm leading-[22px] whitespace-pre-wrap [overflow-wrap:anywhere]', !expanded && 'line-clamp-1')}>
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

const KIND_ICON: Record<TaskEventCategory, IconName> = {
  message: 'bot',
  thinking: 'brain',
  tool_use: 'wrench',
  tool_result: 'check',
  system: 'info',
  error: 'x'
}

const MCP_ICON: IconName = 'plug'
const READ_TOOL = /^read\b/i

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
  4: 'line-clamp-4',
  6: 'line-clamp-6',
  15: 'line-clamp-15'
}

const OUTPUT_PREVIEW_LINES = 4
const STEP_INDENT = 'ml-[calc(7ch+10px)]'
const STEP_BLOCK = 'mt-2 mb-0.5 bg-raised font-mono text-xs leading-5 step-chip'
const STEP_TOGGLE = "flex h-[26px] w-full items-center gap-2 border-t border-line px-3.5 text-left font-mono text-[11px] text-dim before:text-[13px] before:content-['›'] hover:bg-hover hover:text-fg focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-accent"
const ROW_FOCUS = 'outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent'

function isStepRow(row: Row): boolean {
  return row.kind === 'tool' || row.event.category === 'tool_use' || isToolResult(row.event)
}

function toggleFromClick(event: ReactMouseEvent<HTMLElement>, onToggle: () => void): void {
  if (event.defaultPrevented) return
  const target = event.target as HTMLElement
  const interactive = target.closest('a, button, input, textarea, select, summary, [tabindex]')
  if (interactive && interactive !== event.currentTarget) return
  const detached = target.closest('[data-no-toggle]')
  if (detached && event.currentTarget.contains(detached)) return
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

function CopyButton({ copied, onCopy, placement = 'row' }: { copied: boolean; onCopy: () => void; placement?: 'row' | 'result' | 'inline' }): JSX.Element {
  return (
    <button type="button" aria-label={copied ? 'Copied' : 'Copy event'}
      onClick={(event) => {
        event.stopPropagation()
        onCopy()
      }}
      className={cn('z-10 flex size-5 shrink-0 items-center justify-center border border-line-strong bg-overlay text-dim transition-opacity hover:text-fg focus-visible:opacity-100',
        placement === 'row' && 'absolute right-0 top-0.5',
        placement === 'result' && 'absolute right-1 top-1',
        placement === 'inline' && 'self-center',
        copied ? 'opacity-100 text-ok' : placement === 'result' ? 'opacity-0 group-hover/result:opacity-100' : 'opacity-0 group-hover:opacity-100')}>
      <Icon icon={copied ? 'check' : 'copy'} size={11} aria-hidden="true" />
    </button>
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

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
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
        className="mt-0.5 block font-mono text-[11px] text-dim hover:text-fg">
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

function DetailToggle({ label, shortcut, pressed, onToggle }: { label: string; shortcut: string; pressed: boolean; onToggle: () => void }): JSX.Element {
  return (
    <button type="button" aria-pressed={pressed} title={`${pressed ? 'Hide' : 'Show'} ${label} by default (${shortcut})`} onClick={onToggle}
      className={cn('flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[11px] leading-[16.5px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
        pressed ? 'border-accent bg-ember-950 text-ember-300' : 'border-line-strong bg-overlay text-dim hover:text-fg')}>
      <span aria-hidden="true" className={cn("grid size-3 place-items-center border text-[9px] leading-none", pressed ? "border-accent text-accent after:content-['✓']" : 'border-dim')} />
      {label}
    </button>
  )
}

const EDIT_PREVIEW_LINES = 12

function EditDiff({ edits, cwd, onOpenChanges }: { edits: TaskEventEdit[]; cwd: string; onOpenChanges?: () => void }): JSX.Element {
  const [complete, setComplete] = useState<ReadonlySet<string>>(new Set())
  return (
    <div data-no-toggle className={cn(STEP_INDENT, STEP_BLOCK, 'cursor-default')}>
      {edits.map((edit, editIndex) => {
        const lines = taskEventEditLines(edit)
        const showAll = complete.has(edit.path)
        const shown = showAll ? lines : lines.slice(0, EDIT_PREVIEW_LINES)
        const hiddenChanges = lines.slice(shown.length).filter((line) => line.kind !== 'hunk').length
        const omitted = edit.omitted ?? 0
        const footer = hiddenChanges > 0 || omitted > 0
        return <div key={edit.path} aria-label={`Changes in ${relativePath(edit.path, cwd)}`} role="group" className={cn('pt-1.5', !footer && 'pb-1.5', editIndex > 0 && 'border-t border-line')}>
          <div className="flex h-5 min-w-0 items-center gap-2.5 px-3.5 pb-1 text-dim">
            <span className="min-w-0 truncate">{relativePath(edit.path, cwd)}</span>
            {edits.length > 1 && <span className="ml-auto flex shrink-0 gap-2">
              {edit.additions > 0 && <span className="text-ok">+{edit.additions}</span>}
              {edit.deletions > 0 && <span className="text-danger-text">−{edit.deletions}</span>}
            </span>}
          </div>
          {shown.map((line, index) => line.kind === 'hunk'
            ? index > 0 && <div key={index} aria-hidden="true" className="px-3.5 text-dim">⋯</div>
            : <div key={index} className={cn('grid grid-cols-[24px_minmax(0,1fr)] whitespace-pre',
              line.kind === 'add' ? 'bg-ok/9 text-fg' : line.kind === 'delete' ? 'bg-danger/9 text-soft' : 'text-dim')}>
              <span aria-hidden="true" className={cn('select-none text-center', line.kind === 'add' ? 'text-ok' : line.kind === 'delete' ? 'text-danger-text' : '')}>
                {line.kind === 'add' ? '+' : line.kind === 'delete' ? '−' : ' '}
              </span>
              <span className="sr-only">{line.kind === 'add' ? 'Added: ' : line.kind === 'delete' ? 'Removed: ' : ''}</span>
              <code className="overflow-hidden text-ellipsis font-[inherit]" title={line.text}>{line.text || ' '}</code>
            </div>)}
          {hiddenChanges > 0 && <button type="button" onClick={() => setComplete((current) => new Set(current).add(edit.path))} className={cn(STEP_TOGGLE, 'mt-1.5')}>
            Show {hiddenChanges} more line{hiddenChanges === 1 ? '' : 's'}
          </button>}
          {hiddenChanges === 0 && omitted > 0 && <div className="mt-1.5 flex h-[26px] items-center gap-3 border-t border-line px-3.5 text-[11px] text-dim">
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
  if (edits?.length) return { verb: toolName.trim(), target: relativePath(edits[0].path, cwd), description }
  return { verb: toolName.trim(), target: relativePath(description.split('\n', 1)[0] ?? '', cwd), description }
}

function ToolOutput({ result, input, open, hidden, copied, onCopy }: {
  result: TaskEvent
  input?: string
  open: boolean
  hidden: boolean
  copied: boolean
  onCopy: (id: string, text: string) => void
}): JSX.Element {
  const [more, setMore] = useState(false)
  const failed = result.category === 'error'
  const lineCount = useMemo(() => countLines(result.text), [result.text])
  const extra = lineCount - OUTPUT_PREVIEW_LINES
  const toggle = extra > 0 || more
  return (
    <div data-event-id={result.id} data-output-category={result.category} data-no-toggle role="group" aria-label={failed ? 'Error output' : 'Tool output'}
      style={failed ? stepColor('error') : undefined}
      className={cn('group/result relative cursor-default pt-1.5', STEP_BLOCK, STEP_INDENT,
        !toggle && 'pb-1.5', (hidden || !open || (!result.text && !input)) && 'hidden')}>
      {input && <div className={cn('whitespace-pre-wrap break-words px-3.5 text-dim [overflow-wrap:anywhere]', result.text && 'mb-1.5 border-b border-line pb-1.5')}>{input}</div>}
      {result.text && <div className="px-3.5 pr-8">
        <ClampedText text={result.text} lines={OUTPUT_PREVIEW_LINES} expanded={more} className={failed ? 'text-danger-text' : 'text-soft'} />
      </div>}
      {toggle && <button type="button" aria-expanded={more} className={cn(STEP_TOGGLE, 'mt-1.5')} onClick={() => setMore((value) => !value)}>
        {more ? 'Show less' : `Show ${extra} more line${extra === 1 ? '' : 's'}`}
      </button>}
      <CopyButton copied={copied} placement="result" onCopy={() => onCopy(result.id, result.text)} />
    </div>
  )
}

type StepKind = 'think' | 'search' | 'read' | 'edit' | 'shell' | 'msg' | 'tool' | 'mcp' | 'system' | 'error' | 'note' | 'result'

const STEP_STYLE: Record<StepKind, { label: string; color: string; icon: IconName }> = {
  think: { label: 'Think', color: 'var(--color-review)', icon: 'brain' },
  search: { label: 'Search', color: 'var(--color-cyan)', icon: 'search' },
  read: { label: 'Read', color: 'var(--color-run)', icon: 'file' },
  edit: { label: 'Edit', color: 'var(--color-ember-400)', icon: 'pencil' },
  shell: { label: 'Shell', color: 'var(--color-warn)', icon: 'terminal' },
  msg: { label: 'Message', color: 'var(--color-accent)', icon: 'bot' },
  tool: { label: 'Tool', color: 'var(--color-soft)', icon: 'wrench' },
  mcp: { label: 'MCP', color: 'var(--color-soft)', icon: MCP_ICON },
  system: { label: 'System', color: 'var(--color-ok)', icon: 'info' },
  error: { label: 'Error', color: 'var(--color-danger)', icon: 'x' },
  note: { label: 'Note', color: 'var(--color-warn)', icon: 'triangle-alert' },
  result: { label: 'Result', color: 'var(--color-cyan)', icon: 'check' }
}

const SEARCH_TOOL = /^(?:grep|glob|search|find|ls|list|web ?search|web ?fetch|fetch|codebase_search|rg|ripgrep)\b/i
const SHELL_TOOL = /^(?:bash|shell|terminal|exec|execute|run|command|powershell|sh)\b/i
const EDIT_TOOL = /^(?:edit|multi_?edit|write|notebook_?edit|apply_?patch|str_replace|create)/i
const RAIL_ROW = 'step-rail relative grid grid-cols-[24px_minmax(0,1fr)] gap-x-3 py-[7px]'
const STEP_LABEL = 'w-[7ch] shrink-0 font-mono text-[11px] font-semibold uppercase leading-6 tracking-[.08em]'
const STEP_META = 'ml-auto flex shrink-0 items-center gap-3 font-mono text-[11px] text-dim'

function toolKind(verb: string, mcp: boolean, edits: boolean): StepKind {
  if (mcp) return 'mcp'
  if (edits) return 'edit'
  const name = verb.replace(/^mcp__.+?__/, '')
  if (READ_TOOL.test(name) || /^view\b/i.test(name)) return 'read'
  if (EDIT_TOOL.test(name)) return 'edit'
  if (SHELL_TOOL.test(name)) return 'shell'
  if (SEARCH_TOOL.test(name)) return 'search'
  return 'tool'
}

function toolUseKind(use: TaskEvent): StepKind {
  return toolKind(firstLine(use.text), isMcpTool(use), !!use.edits?.length)
}

function rowStepKind(row: Row): StepKind {
  if (row.kind === 'tool') return toolUseKind(row.use)
  const event = row.event
  if (event.category === 'tool_use') return toolUseKind(event)
  if (isToolResult(event)) return event.category === 'error' ? 'error' : 'result'
  if (event.kind === 'did_not_commit') return 'note'
  if (event.category === 'message') return 'msg'
  if (event.category === 'thinking') return 'think'
  if (event.category === 'error') return 'error'
  return 'system'
}

function stepColor(kind: StepKind, failed = false): CSSProperties {
  return { '--step-color': failed ? 'var(--color-danger)' : STEP_STYLE[kind].color } as CSSProperties
}

function railProps(kind: StepKind, failed: boolean, start: boolean, end: boolean): HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined> {
  return { style: stepColor(kind, failed), 'data-rail-start': start ? '' : undefined, 'data-rail-end': end ? '' : undefined }
}

function StepTile({ kind, failed = false, running = false }: { kind: StepKind; failed?: boolean; running?: boolean }): JSX.Element {
  const style = STEP_STYLE[failed ? 'error' : kind]
  return (
    <span aria-hidden="true" className={cn('step-tile relative z-[1] grid size-6 place-items-center font-mono text-[13px] font-semibold leading-none', running && 'motion-safe:animate-blink')}>
      <Icon icon={style.icon} size={13} />
    </span>
  )
}

function StepTimeLabel({ ts }: { ts: number }): JSX.Element {
  return <time dateTime={new Date(ts).toISOString()} className="w-14 shrink-0 select-none text-right tabular-nums max-[700px]:hidden">{timeFormat.format(ts)}</time>
}

function PermissionBadge({ permission }: { permission: Permission }): JSX.Element {
  const allowed = permission === 'allowed'
  return (
    <span className={cn('inline-flex h-[18px] items-center gap-1 px-1.5', allowed ? 'bg-ok/13 text-ok' : 'bg-danger/13 text-danger-text')}>
      <Icon icon={allowed ? 'shield-check' : 'ban'} size={11} aria-hidden="true" />
      {allowed ? 'allowed' : 'denied'}
    </span>
  )
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1) || path
}

function firstLine(text: string): string {
  return text.split('\n', 1)[0].trim()
}

function StepPath({ path }: { path: string }): JSX.Element {
  const slash = path.lastIndexOf('/')
  return <>{slash >= 0 && path.slice(0, slash + 1)}<span className="[color:var(--step-color)]">{path.slice(slash + 1)}</span></>
}

function toolStep(kind: StepKind, verb: string, target: string, use: TaskEvent, paths: string[]): { title: string; mono: boolean; command?: string; paths?: string[] } {
  const intent = use.title
  if (kind === 'edit' || kind === 'read') {
    const action = kind === 'edit' ? 'Edit' : 'Read'
    const title = intent ?? (paths.length > 1 ? `${action} ${paths.length} files` : paths[0] ? `${action} ${basename(paths[0])}` : verb)
    return { title, mono: !intent && !paths.length, paths }
  }
  if (kind === 'search') return intent ? { title: intent, mono: false, command: [verb, firstLine(target)].filter(Boolean).join(' ') } : { title: target ? `Search for ${firstLine(target)}` : verb, mono: false }
  if (kind === 'shell') return intent ? { title: intent, mono: false, command: firstLine(target) || undefined } : { title: firstLine(target) || verb, mono: true }
  if (intent) return { title: intent, mono: false, command: [verb, firstLine(target)].filter(Boolean).join(' ') }
  return { title: verb, mono: true, command: firstLine(target) || undefined }
}

const ToolRow = memo(function ToolRow({ use, result, permission, cwd, live, onOpenChanges, open, resultOpen, resultHidden, useCopied, resultCopied, animate, highlight, railStart, railEnd, onToggle, onCopy, media, mediaAnimate, onOpenMedia }: {
  use: TaskEvent
  result?: TaskEvent
  permission?: Permission
  cwd: string
  live: boolean
  onOpenChanges?: () => void
  open: boolean
  resultOpen: boolean
  resultHidden: boolean
  useCopied: boolean
  resultCopied: boolean
  animate: boolean
  highlight: boolean
  railStart: boolean
  railEnd: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
  media?: MediaGroup
  mediaAnimate: boolean
  onOpenMedia: (key: string) => void
}): JSX.Element {
  const mcpTool = isMcpTool(use)
  const edits = use.edits?.length ? use.edits : undefined
  const { verb, target, description } = toolParts(use, cwd)
  const kind = toolKind(verb, mcpTool, !!edits)
  const paths = edits ? edits.map((edit) => relativePath(edit.path, cwd))
    : kind === 'read' ? description.split('\n').map((line) => relativePath(line.trim(), cwd)).filter(Boolean)
    : kind === 'edit' && target ? [target] : []
  const failed = result?.category === 'error'
  const pending = !failed && !result?.text && !result?.media?.length
  const running = pending && live
  const lineCount = useMemo(() => countLines(result?.text ?? ''), [result?.text])
  const input = kind !== 'edit' && kind !== 'read' && (description.includes('\n') || description.length > 120) ? description : undefined
  const toggleId = edits || !result ? use.id : result.id
  const expandable = !!(edits || result || input)
  const label = mcpTool ? 'mcp_tool' : edits ? 'edit' : 'tool_use'
  const step = toolStep(kind, verb, target, use, paths)
  const diffOpen = !!edits && open
  return (
    <div data-output-category={mcpTool ? 'mcp_tool' : 'tool_use'} data-event-id={use.id} data-jump-highlight={highlight ? '' : undefined}
      {...railProps(kind, failed, railStart, railEnd)}
      {...rowToggleProps(expandable, open, () => onToggle(toggleId))}
      className={cn('group', RAIL_ROW, ROW_FOCUS, expandable && 'cursor-pointer', animate && 'motion-safe:animate-row-in', highlight && JUMP_HIGHLIGHT)}>
      <StepTile kind={kind} failed={failed} running={running} />
      <div className="min-w-0">
        <div className="flex min-h-6 min-w-0 items-center gap-2.5">
          <span className="sr-only">{label}</span>
          <span title={verb} className={cn(STEP_LABEL, failed ? 'text-danger-text' : '[color:var(--step-color)]')}>{STEP_STYLE[kind].label}</span>
          <span title={step.title} className={cn('min-w-0 truncate', step.mono ? 'font-mono text-xs text-soft' : 'text-[13.5px] text-fg')}>{step.title}</span>
          <span className={STEP_META}>
            {permission && <PermissionBadge permission={permission} />}
            <span className={cn('flex shrink-0 gap-1.5', failed ? 'text-danger-text' : running && 'text-warn')}>
              {edits && <EditCounts edits={edits} />}
              {failed ? 'failed' : running ? 'running' : !edits && lineCount > 1 && `${lineCount} ${kind === 'search' ? 'results' : 'lines'}`}
            </span>
            <StepTimeLabel ts={use.ts} />
            <CopyButton copied={useCopied} placement="inline" onCopy={() => onCopy(use.id, use.text)} />
          </span>
        </div>
        {!diffOpen && (step.command || paths.length === 1) && <div className={cn(STEP_INDENT, 'mt-0.5 min-w-0 truncate font-mono text-xs leading-[18px] text-dim')}>
          {step.command ?? <StepPath path={paths[0]} />}
        </div>}
        {!diffOpen && paths.length > 1 && <div className={cn(STEP_INDENT, 'mt-1.5 flex flex-wrap gap-1.5')}>
          {paths.map((path) => <span key={path} title={path} className="step-chip inline-flex h-6 max-w-full items-center truncate bg-raised px-2 font-mono text-xs text-soft">{basename(path)}</span>)}
        </div>}
        {diffOpen && <EditDiff edits={edits} cwd={cwd} onOpenChanges={onOpenChanges} />}
        {result && <ToolOutput result={result} input={edits ? undefined : input} open={edits ? failed && resultOpen : resultOpen} hidden={resultHidden} copied={resultCopied} onCopy={onCopy} />}
        {!result && input && open && <div data-no-toggle className={cn(STEP_INDENT, STEP_BLOCK, 'cursor-default whitespace-pre-wrap break-words px-3.5 py-1.5 text-dim [overflow-wrap:anywhere]')}>{input}</div>}
        {media && !resultHidden && <div data-no-toggle className={cn(STEP_INDENT, 'cursor-default')}>
          <MediaGroupView group={media} animate={mediaAnimate} onOpen={onOpenMedia} className="mt-2 mb-0.5" />
        </div>}
      </div>
    </div>
  )
})

function EditCounts({ edits }: { edits: TaskEventEdit[] }): JSX.Element {
  const additions = edits.reduce((sum, edit) => sum + edit.additions, 0)
  const deletions = edits.reduce((sum, edit) => sum + edit.deletions, 0)
  return <>
    {additions > 0 && <span className="text-ok">+{additions}</span>}
    {deletions > 0 && <span className="text-danger-text">−{deletions}</span>}
  </>
}

const EventRow = memo(function EventRow({ event, expanded, cwd, copied, animate, highlight, thinking, railStart, railEnd, onToggle, onCopy, media, mediaAnimate, onOpenMedia }: {
  event: TaskEvent
  expanded: boolean
  cwd: string
  copied: boolean
  animate: boolean
  highlight: boolean
  thinking?: string
  railStart: boolean
  railEnd: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
  media?: MediaGroup
  mediaAnimate: boolean
  onOpenMedia: (key: string) => void
}): JSX.Element {
  const uncommitted = event.kind === 'did_not_commit'
  const toolResult = isToolResult(event)
  const category = event.category
  const kind = rowStepKind({ kind: 'event', event })
  const lines = toolResult ? CLAMP_LINES.tool_result : CLAMP_LINES[category]
  const [truncated, setTruncated] = useState(false)
  const onTruncated = useCallback((value: boolean): void => setTruncated(value), [])
  const expandable = category === 'thinking' || toolResult || truncated
  const toggle = (): void => onToggle(event.id)
  const markdown = category === 'message' || category === 'thinking'
  return (
    <div data-output-category={category} data-event-id={event.id} data-jump-highlight={highlight ? '' : undefined}
      {...railProps(kind, false, railStart, railEnd)} {...rowToggleProps(expandable, expanded, toggle)}
      className={cn('group', RAIL_ROW, ROW_FOCUS, expandable && 'cursor-pointer', highlight && JUMP_HIGHLIGHT, animate && 'motion-safe:animate-row-in')}>
      <StepTile kind={kind} />
      <div className="relative min-w-0">
        <span className="sr-only">{uncommitted ? 'warning' : CATEGORY_LABEL[category]}</span>
        {category === 'thinking' ? <>
          <div className="flex min-h-6 min-w-0 items-center gap-2.5">
            <span className={cn(STEP_LABEL, '[color:var(--step-color)]')}>{STEP_STYLE.think.label}</span>
            <span className="min-w-0 truncate text-[13.5px] text-soft group-hover:text-fg">{thinking}</span>
            <Icon icon="chevron-right" size={12} aria-hidden="true" className={cn('shrink-0 text-dim transition-transform duration-150', expanded && 'rotate-90')} />
            <span className={STEP_META}>
              <StepTimeLabel ts={event.ts} />
              <CopyButton copied={copied} placement="inline" onCopy={() => onCopy(event.id, event.text)} />
            </span>
          </div>
          {expanded
            ? <div className={cn(STEP_INDENT, 'mt-1 pr-7 font-sans text-[13px] leading-[21px] text-dim')}><ClampedText text={event.text} lines={lines} expanded markdown cwd={cwd} onTruncated={onTruncated} /></div>
            : <div hidden>{headLines(event.text, lines, lines * PREVIEW_CHARS_PER_LINE)}</div>}
        </>
          : category === 'message' && !uncommitted ? <div className="border-l-2 border-accent bg-raised py-3 pl-4 pr-8">
            <ClampedText text={event.text} lines={lines} expanded={expanded}
              className="font-sans text-sm leading-[22px] text-fg [&_code]:bg-raised [&_code]:text-ember-300"
              markdown cwd={cwd} showMoreLink onToggle={toggle} onTruncated={onTruncated} />
            <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
          </div>
          : <div className="flex min-w-0 items-start gap-2.5 pr-7">
            <span className={cn(STEP_LABEL, category === 'error' ? 'text-danger-text' : '[color:var(--step-color)]')}>{STEP_STYLE[kind].label}</span>
            <div className={cn('min-w-0 flex-1 pt-0.5', toolResult && 'bg-raised px-3 py-0.5 step-chip')}>
              <ClampedText text={event.text} lines={lines} expanded={expanded}
                className={cn('font-mono text-xs leading-5', uncommitted ? 'text-warn' : category === 'error' ? 'text-danger-text' : toolResult ? 'text-soft' : 'text-dim')}
                markdown={markdown} cwd={cwd} showMoreLink={markdown} onToggle={toggle} onTruncated={onTruncated} />
            </div>
            <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
          </div>}
        {media && <div data-no-toggle className="cursor-default"><MediaGroupView group={media} animate={mediaAnimate} onOpen={onOpenMedia} className="mt-1.5 mb-0.5" /></div>}
      </div>
    </div>
  )
})
