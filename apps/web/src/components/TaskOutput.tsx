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
import { activityLabel, FinishWaitingButton, StreamCursor, TaskActivity } from './TaskActivity'
import { FOLLOW_THRESHOLD, atBottom, followReceived, followScrolled, initialFollow, jumpLabel, pauseFollow, resumeFollow } from './output-follow'
import { factoryMessage } from '@anvil/protocol/factories'
import { SessionRunCard } from './SessionRunCard'
import { sessionConversation } from './session-conversation'
import { FactoryGate } from './FactoryGate'
import { taskName } from '../task-name'
import { sessionRunPositions, sessionRunState } from './session-runs'
import { MessageMarkdown } from './MessageMarkdown'
import { ConversationBranch } from './ConversationBranch'
import { groupMediaBursts, type MediaGroup } from './media/media-bursts'
import { MediaGroupView } from './media/MediaGroupView'
import { MediaLightbox } from './media/MediaLightbox'
import { MediaActionsProvider, useScreenshotAsk, type MediaActions } from './media/media-actions'
import { finishOutputJump, useComposerScreenshots } from '../state/composer-screenshots'
import {
  buildRows, finalResultId, firstLine, foldContaining, foldStream, isMcpTool, isToolResult, rawLines, rawText, rowContains, rowHead, rowId,
  rowStepKind, rowStepType, STEP_TYPE_LABEL, STEP_TYPES, tailLines, toolKind,
  type OutputMode, type RawLine, type Permission, type Row, type StepKind, type StepType, type StreamItem
} from './output-steps'

const JUMP_MAX_PAGES = 80
const JUMP_HIGHLIGHT = 'rounded-ui-md bg-accent/10 shadow-[inset_2px_0_0_0_var(--color-accent)]'

const PLACEHOLDER = 'py-8 text-center text-dim'
type Direction = 'initial' | 'latest' | 'older'
type Anchor = { id: string; offset: number }

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'

function SourceTaskLink({ taskId }: { taskId: string }) {
  const title = useStore(state => state.tasks.find(candidate => candidate.id === taskId)?.title)
  const openTask = useStore(state => state.openTask)
  return <button type="button" className="mb-1 block max-w-full truncate text-xs text-dim hover:text-fg" onClick={() => void openTask(taskId)}>
    From task · {title} ↗
  </button>
}

interface TaskOutputProps {
  task: Task
  visible: boolean
  presentation: ReturnType<typeof taskIssuePresentation>
  onOpenChanges?: () => void
  crew?: CrewOutputFilter
  plan?: OutputPlan | null
  /** Shown inside another surface, such as a dialog: no tab panel id and no worker picker. */
  embedded?: boolean
  bottomInset?: number
}

export interface OutputPlan {
  done: number
  total: number
}

/** Narrows the output to one crew worker's session. */
export interface CrewOutputFilter {
  workers: CrewWorker[]
  workerId: string | null
  onChange: (workerId: string | null) => void
}

export const TaskOutput = memo(function TaskOutput({ task, visible, presentation, onOpenChanges, crew, plan, embedded, bottomInset }: TaskOutputProps): JSX.Element {
  const frozenEvents = useRef<TaskEvent[] | undefined>(undefined)
  const events = useStore(useCallback((state) => visible ? state.eventsByTask[task.id] : frozenEvents.current, [task.id, visible]))
  useLayoutEffect(() => {
    if (visible) frozenEvents.current = events
  }, [events, visible])
  return <TaskOutputHistory task={task} visible={visible} presentation={presentation} events={events} onOpenChanges={onOpenChanges} crew={crew} plan={plan} embedded={embedded} bottomInset={bottomInset} />
}, (previous, next) => previous.task.id === next.task.id && !previous.visible && !next.visible || sameProps(previous, next))

function sameProps(previous: TaskOutputProps, next: TaskOutputProps): boolean {
  const keys = Object.keys(next) as (keyof TaskOutputProps)[]
  return keys.length === Object.keys(previous).length && keys.every((key) => previous[key] === next[key])
}

type OutputFilterCategory = TaskEventCategory | 'mcp_tool'
const OUTPUT_FILTER_CATEGORIES: OutputFilterCategory[] = [...TASK_EVENT_CATEGORIES, 'mcp_tool']

function outputFilterCategory(event: TaskEvent): OutputFilterCategory {
  return isMcpTool(event) ? 'mcp_tool' : event.category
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

function TaskOutputHistory({ task, visible, presentation, events, onOpenChanges, crew, plan, embedded, bottomInset = 0 }: {
  plan?: OutputPlan | null
  bottomInset?: number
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
  const entryTop = useRef(0)
  const [followState, setFollowState] = useState(initialFollow)
  const follow = followState.following
  const newCount = followState.newLines
  const eventTotal = useRef(0)
  eventTotal.current = events?.length ?? 0
  const setFollow = useCallback((on: boolean): void => setFollowState((current) => on ? (current.following && current.newLines === 0 ? current : resumeFollow(eventTotal.current)) : pauseFollow(current, eventTotal.current)), [])
  const attempt = useRef<Direction>('initial')
  const pending = useRef<Direction | null>(null)
  const needsHistory = history === null
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(new Set())
  const [silentCategories, setSilentCategories] = useState<ReadonlySet<OutputFilterCategory>>(new Set())
  const [details, setDetails] = useState(storedOutputDetails)
  const [query, setQuery] = useState('')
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

  const [mode, setMode] = useState<OutputMode>('focus')
  const conversation = task.kind === 'session' && mode === 'focus'
  const tasks = useStore(state => task.kind === 'session' && visible && mode !== 'raw' ? state.tasks : null)
  const approvals = useMemo(() => {
    if (embedded || mode === 'raw' || history?.hasNewer) return []
    const candidates = tasks ? tasks.filter(run => run.parentTaskId === task.id) : [task]
    return candidates.filter(run => run.factoryRun?.gateKind === 'approval' && sessionRunState(run).question)
  }, [embedded, mode, history?.hasNewer, tasks, task])
  const planText = approvals.find(run => run.id === task.id)?.factoryRun?.waitingFor
  const rows = useMemo(() => {
    if (conversation) return buildRows(sessionConversation(events ?? [], task.id, tasks ?? []))
    if (!task.factoryRun || mode === 'raw') return buildRows(events)
    const output = planText ? events?.filter(event => event.category !== 'system' || event.text !== 'Waiting for your reply: ' + planText) : events
    return buildRows(output?.map(event => {
      if (event.category !== 'message') return event
      const text = factoryMessage(event.text)
      return text === event.text ? event : { ...event, text }
    }))
  }, [events, task.factoryRun, task.id, conversation, tasks, mode, planText])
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
  const [hiddenTypes, setHiddenTypes] = useState<ReadonlySet<StepType>>(new Set())
  const normalizedQuery = query.trim().toLowerCase()
  const workerFilter = crew?.workerId ?? null
  const filtering = !conversation && (silentCategories.size > 0 || hiddenTypes.size > 0 || normalizedQuery.length > 0 || workerFilter !== null)
  const eventHidden = useCallback((event: TaskEvent): boolean => {
    if (workerFilter !== null && event.workerId !== workerFilter) return true
    if (silentCategories.has(outputFilterCategory(event))) return true
    return normalizedQuery.length > 0 && !event.text.toLowerCase().includes(normalizedQuery)
  }, [silentCategories, normalizedQuery, workerFilter])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(new Set())
  const running = task.status === 'running'
  const workerRows = useMemo(() => workerFilter === null ? rows : rows.filter((row) => rowHead(row).workerId === workerFilter), [rows, workerFilter])
  const typeCounts = useMemo(() => {
    const counts = new Map<StepType, number>()
    for (const row of workerRows) {
      const type = rowStepType(row)
      counts.set(type, (counts.get(type) ?? 0) + 1)
    }
    return counts
  }, [workerRows])
  const matchedRows = useMemo(() => conversation ? rows : rows.filter((row) => !eventHidden(rowHead(row)) && !hiddenTypes.has(rowStepType(row))), [rows, eventHidden, hiddenTypes, conversation])
  const items = useMemo<StreamItem[]>(() => {
    if (mode === 'raw') return []
    return foldStream(matchedRows, { mode: normalizedQuery ? 'all' : mode, open: openFolds, live: running })
  }, [matchedRows, mode, normalizedQuery, openFolds, running])
  const showRuns = !embedded && !filtering && history?.loaded
  const runs = useMemo(() => showRuns && tasks && history ? sessionRunPositions(task.id, tasks, items, history, events) : null,
    [showRuns, task.id, tasks, items, history, events])
  const displayedRows = useMemo(() => items.flatMap((item) => item.type === 'row' ? [item.row] : []), [items])
  const resultId = useMemo(() => finalResultId(matchedRows, running), [matchedRows, running])
  const planIndex = planText && resultId ? items.findIndex(item => item.type === 'row' && item.row.kind === 'event' &&
    item.row.event.id === resultId && item.row.event.text.trim() === planText.trim()) : -1
  const raw = useMemo(() => mode === 'raw' ? rawLines(matchedRows.flatMap((row) => row.kind === 'tool' ? [row.use, row.result] : [row.event])) : [], [mode, matchedRows])
  const toggleFold = useCallback((key: string): void => {
    setOpenFolds((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])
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
    if (index === items.length + 1) return 'output-footer'
    return items[index - 1].key
  }, [items])
  const [opening, setOpening] = useState(true)
  const tailFirst = opening && history?.loaded === true && !history.loading && !history.error
  const rangeExtractor = useCallback((range: Range): number[] => {
    const span = range.endIndex - range.startIndex + 2 * range.overscan
    const indexes = tailFirst && range.startIndex === 0 && span < range.count - 1
      ? Array.from({ length: span + 1 }, (_, index) => range.count - 1 - span + index)
      : defaultRangeExtractor(range)
    const review = planIndex < 0 ? range.count - 1 : planIndex + 1
    if (approvals.length && !indexes.includes(review)) return [...indexes, review].sort((a, b) => a - b)
    return indexes
  }, [tailFirst, planIndex, approvals.length])
  const virtualizer = useVirtualizer({
    count: items.length + 2,
    enabled: visible,
    getScrollElement: () => outputRef.current,
    getItemKey,
    rangeExtractor,
    scrollMargin: headHeight,
    estimateSize: (index) => index === 0 ? 150 : index === items.length + 1 ? 80 : estimateItem(items[index - 1]),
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
        entryTop.current = current.scrollTop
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
        const index = itemIndex(items, anchor.current.id)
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
  }, [events, history, follow, visible, task.id, task.status, task.deliveryStatus, presentation, items, loadTaskEvents])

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
    setFollowState((current) => history?.followingLatest ? followReceived(current, events?.length ?? 0) : current.newLines ? { ...current, newLines: 0 } : current)
  }, [events, history?.followingLatest])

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
    if (mode === 'raw' || conversation) {
      setMode('all')
      return
    }
    const fold = foldContaining(items, id)
    if (fold) {
      setOpenFolds((current) => new Set(current).add(fold))
      return
    }
    const index = itemIndex(items, id)
    const item = items[index]
    const row = item?.type === 'row' ? item.row : undefined
    if (row && !(row.kind === 'tool' && row.result.id === id && eventHidden(row.result))) {
      const output = outputRef.current
      if (!output) return
      setJumpTarget(null)
      window.cancelAnimationFrame(anchorFrame.current)
      restoringAnchor.current = true
      anchor.current = null
      pending.current = null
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
      const clearable = silentCategories.size > 0 || hiddenTypes.size > 0 || normalizedQuery.length > 0 || (workerFilter !== null && !embedded)
      if (!clearable) return fail()
      setSilentCategories(new Set())
      setHiddenTypes(new Set())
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
  }, [jumpTarget, visible, opening, history, items, mode, rows, eventHidden])

  useLayoutEffect(() => {
    const output = outputRef.current
    if (!output || !visible || !follow || history?.followingLatest !== true) return
    output.scrollTop = output.scrollHeight
  }, [bottomInset])

  const scrollToTail = (): void => {
    const output = outputRef.current
    if (!output) return
    output.scrollTo({ top: output.scrollHeight, behavior: scrollBehavior() })
    setFollow(true)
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

  const reviewPlan = (run: Task, eventId = 'plan-' + run.id) => <div key={run.id + ':' + run.endedAt}
    className="group relative my-2 min-w-0 rounded-ui-xl border border-accent/40 bg-raised px-4 py-3">
    <div className="mb-2 flex flex-wrap items-center gap-x-2 pr-6 text-xs text-dim">
      <span className="font-medium text-warn-text">Approval required</span>
      <span>{run.id === task.id ? run.factoryRun?.name : taskName(run)}</span>
    </div>
    <FactoryGate task={run} />
    <CopyButton copied={copiedId === eventId} onCopy={() => copyEvent(eventId, run.factoryRun?.waitingFor ?? '')} />
  </div>

  return (
    <MediaActionsProvider value={mediaActions}>
    <section id={embedded ? undefined : 'task-panel-output'} aria-label="Output" className={cn('relative flex flex-1 min-h-0 min-w-0', !visible && 'hidden')}
      onKeyDown={(event) => {
        if (conversation || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
        const target = event.target as HTMLElement
        if (target.closest('input, textarea, select, [contenteditable="true"]')) return
        if (event.key !== 'e' && event.key !== 'r') return
        event.preventDefault()
        toggleDetail(event.key === 'e' ? 'edits' : 'results')
      }}>
      {visible && <div className="flex flex-1 min-h-0 min-w-0 flex-col">
        <div role="toolbar" aria-label="Output filters" className="shrink-0 border-b border-line">
          <div className="flex min-w-0 items-center gap-3 px-5 py-2">
            <div role="group" aria-label="Output mode" className="flex shrink-0 rounded-ui-lg bg-raised p-0.5">
              {OUTPUT_MODES.map(({ value, label, icon }) => (
                <button key={value} aria-pressed={mode === value} onClick={() => setMode(value)}
                  className={cn('flex items-center gap-1.5 rounded-ui-md px-2.5 py-1 text-[12.5px] leading-[18px]', mode === value ? 'bg-hover font-medium text-fg' : 'text-dim hover:text-fg')}>
                  <Icon icon={icon} size={14} aria-hidden="true" className="max-[520px]:hidden" />
                  {label}
                </button>
              ))}
            </div>
            {!conversation && <>
            <div role="group" aria-label="Step types" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {STEP_TYPES.filter((type) => typeCounts.get(type)).map((type) => {
                const hidden = hiddenTypes.has(type)
                const count = typeCounts.get(type) ?? 0
                return <button key={type} aria-pressed={!hidden} aria-label={`${STEP_TYPE_LABEL[type]}, ${count} step${count === 1 ? '' : 's'}`}
                  title={`${hidden ? 'Show' : 'Hide'} ${STEP_TYPE_LABEL[type].toLowerCase()}`}
                  onClick={() => setHiddenTypes((current) => {
                    const next = new Set(current)
                    if (next.has(type)) next.delete(type)
                    else next.add(type)
                    return next
                  })}
                  style={stepColor(TYPE_KIND[type])}
                  className={cn('flex shrink-0 items-center gap-1.5 rounded-ui-sm px-1.5 py-1 text-[12.5px] leading-[18px] transition-colors hover:bg-hover focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
                    hidden ? 'text-faint line-through' : 'text-soft hover:text-fg')}>
                  <Icon icon={STEP_STYLE[TYPE_KIND[type]].icon} size={14} aria-hidden="true" className={hidden ? undefined : '[color:var(--step-color)]'} />
                  <span className="max-[1100px]:hidden">{STEP_TYPE_LABEL[type]}</span>
                  <span aria-hidden="true" className="font-mono text-[11px] text-dim">{count}</span>
                </button>
              })}
            </div>
            <label title="Filter steps" className="flex shrink-0 items-center gap-2 py-1 text-dim focus-within:text-fg">
              <Icon icon="p-search" size={14} aria-hidden="true" />
              <input type="text" value={query} aria-label="Filter output" placeholder="Filter steps"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    event.preventDefault()
                    setQuery('')
                  }
                }}
                className="w-24 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint focus:w-36 transition-[width]" />
            </label>
            <button aria-expanded={filtersOpen} aria-label="Filters" title="Event filters and defaults" onClick={() => setFiltersOpen(!filtersOpen)}
              className={cn('relative flex size-7 shrink-0 items-center justify-center rounded-ui-md hover:bg-hover', filtersOpen || silentCategories.size || workerFilter ? 'text-accent' : 'text-dim hover:text-fg')}>
              <Icon icon={filtersOpen ? 'p-collapse' : 'p-expand'} size={14} aria-hidden="true" />
              {silentCategories.size > 0 && <span aria-hidden="true" className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-accent" />}
            </button>
            </>}
          </div>
          <nav aria-label="Output history" className={cn('flex flex-wrap items-center gap-2 px-5 pb-1.5 font-mono text-[11px]', !history?.loading && !jumpNotice && 'sr-only')}>
            <span role="status" className="text-dim">{history?.loading ? 'Loading output…' : history?.loaded ? `${filtering ? `${visibleCount} of ` : ''}${events?.length ?? 0} events · ${history.followingLatest ? 'Latest' : 'History'}` : ''}</span>
            {jumpNotice && <span role="status" className="text-warn">{jumpNotice}</span>}
          </nav>
          {!conversation && filtersOpen && <div className="max-h-[30vh] overflow-y-auto bg-raised">
            <div className="flex flex-wrap items-center gap-1.5 px-5 py-2">
              {OUTPUT_FILTER_CATEGORIES.map((category) => {
                const silent = silentCategories.has(category)
                const label = category === 'mcp_tool' ? 'mcp_tool' : CATEGORY_LABEL[category]
                return <button key={category} aria-pressed={!silent}
                  title={`${silent ? 'Show' : 'Hide'} ${label} events`}
                  className={cn('flex items-center gap-1.5 rounded-ui-sm border px-2 py-0.5 font-mono text-[11px] leading-[16.5px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
                    silent ? 'border-line/50 text-faint/60' : 'border-line-strong bg-overlay text-dim hover:text-fg')}
                  onClick={() => setSilentCategories((current) => {
                    const next = new Set(current)
                    if (next.has(category)) next.delete(category)
                    else next.add(category)
                    return next
                  })}>
                  <span aria-hidden className={cn('flex w-3.5 shrink-0 items-center justify-center', category === 'mcp_tool' ? 'text-warn' : KIND_TONE[category])}>
                    <Icon icon={category === 'mcp_tool' ? MCP_ICON : KIND_ICON[category]} size={14} />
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
                className={cn('rounded-ui-sm border px-2 py-0.5 font-mono text-[11px] transition-colors',
                  workerFilter === null ? 'border-line-strong bg-overlay text-fg' : 'border-line/50 text-dim hover:text-fg')}>All agents</button>
              {crew.workers.map((worker) => <button key={worker.id} aria-pressed={workerFilter === worker.id}
                title={`Show only ${worker.label}'s output`} onClick={() => crew.onChange(workerFilter === worker.id ? null : worker.id)}
                className={cn('flex items-center gap-1.5 rounded-ui-sm border px-2 py-0.5 font-mono text-[11px] transition-colors',
                  workerFilter === worker.id ? 'border-line-strong bg-overlay text-fg' : 'border-line/50 text-dim hover:text-fg')}>
                <CrewWorkerLogo worker={worker} size={12} />
                {worker.label}
              </button>)}
            </div>}
          </div>}
        </div>
        {history?.error && <div role="alert" className="shrink-0 px-5 py-2 text-xs text-danger">
          {history.error}
          <button className={cn(btn.ghost, 'ml-3 inline-flex items-center gap-1.5 rounded-ui-md')} onClick={() => load(attempt.current)}><Icon icon="p-retry" size={14} aria-hidden="true" />Retry output</button>
        </div>}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={outputRef} role="log" aria-label="Task output" aria-busy={!!history?.loading} tabIndex={0}
            style={{ paddingBottom: bottomInset + 16 }}
            className="relative flex-1 min-h-0 min-w-0 px-2.5 overflow-y-auto overscroll-contain [scrollbar-gutter:stable_both-edges] [overflow-anchor:none] text-[13px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
            onScroll={(event) => {
              const output = event.currentTarget
              if (visible && settlingEntry.current && output.scrollTop < entryTop.current - FOLLOW_THRESHOLD) {
                window.cancelAnimationFrame(anchorFrame.current)
                entering.current = false
                settlingEntry.current = false
                restoringAnchor.current = false
                pending.current = null
                setOpening(false)
              }
              if (!visible || restoringAnchor.current) return
              const metrics = { scrollTop: output.scrollTop, scrollHeight: output.scrollHeight, clientHeight: output.clientHeight }
              if (history?.followingLatest === true) setFollowState((current) => followScrolled(current, metrics, events?.length ?? 0))
              else setFollow(false)
              if (history?.followingLatest === true && atBottom(metrics)) anchor.current = null
              else captureAnchor()
            }}>
            <div ref={headRef} className={cn('-mx-2.5 bg-canvas px-2.5 pt-3 pb-2', !conversation && 'border-b border-line')}>
              <div className={cn('flex flex-col gap-2', mode !== 'raw' && READING_COLUMN)}>
              {task.prompt && (!task.parentTaskId || embedded || mode === 'raw') && <PromptBlock text={task.prompt} ts={task.startedAt} conversation={conversation} />}
              {!conversation && <TurnHead worker={turnWorker ?? { agentId: task.agentId, model: task.model }} label={turnWorker?.label ?? task.agentLabel}
                steps={turn.steps} live={live && !!history?.followingLatest} partial={!!history?.hasOlder} files={turn.files}
                duration={Math.max(0, (task.endedAt ?? turn.last) - task.startedAt)} />}
              </div>
            </div>
            <div className={cn('relative', mode !== 'raw' && READING_COLUMN)} style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const entry = item.index > 0 && item.index <= items.length ? items[item.index - 1] : null
                const row = entry?.type === 'row' ? entry.row : null
                const railStart = item.index === 1
                const railEnd = item.index === items.length
                const use = row?.kind === 'tool' ? row.use : row?.event.category === 'tool_use' ? row.event : null
                const result = row?.kind === 'tool' ? row.result : undefined
                const mediaGroup = row ? media.groups.get(result?.id ?? rowId(row)) : undefined
                return <div key={item.key} ref={virtualizer.measureElement} data-index={item.index}
                  className={cn('group/row absolute left-0 top-0 w-full flow-root', item.index === 0 ? 'pt-1.5' : item.index === items.length + 1 && 'pt-2')} style={{ transform: `translateY(${item.start - headHeight}px)` }}>
                  {item.index === 0 ? <>
                    {!history?.loaded && !history?.error && <div role="status" aria-label="Loading output" className="space-y-2.5 py-6">
                      {[72, 88, 54, 80, 63].map((width) => (
                        <div key={width} className="h-3 rounded-ui-xs bg-line/60 motion-safe:animate-breathe" style={{ width: `${width}%` }} />
                      ))}
                    </div>}
                    {history?.loaded && !runs?.size && events?.length === 0 && task.status !== 'running' && <p className={PLACEHOLDER}>{conversation && !task.prompt ? 'Send your first message to start the conversation.' : 'No output recorded.'}</p>}
                    {history?.loaded && history.hasOlder && <div className="flex justify-center pt-3">
                      <button className={cn(btn.ghost, 'rounded-ui-md py-1 text-xs')} disabled={!!history.loading} onClick={() => load('older')}>
                        {history.loading === 'older' ? 'Loading earlier…' : 'Load earlier events'}
                      </button>
                    </div>}
                    {mode === 'raw' && history?.loaded && <RawLog lines={raw} copied={copiedId === RAW_COPY_ID} onCopy={() => copyEvent(RAW_COPY_ID, rawText(raw))} />}
                  </> : item.index === items.length + 1 ? <>
                    {planIndex < 0 && approvals.map(run => reviewPlan(run))}
                    {filtering && visibleCount === 0 && (events?.length ?? 0) > 0 && <p className={PLACEHOLDER}>No events match the current filters.</p>}
                    {conversation && history?.followingLatest !== false && running && <div className="flex flex-wrap items-center gap-x-3 px-3.5 py-2 text-xs text-dim">
                      <div role="status" className="flex min-w-0 items-center gap-2"><StreamCursor className="text-run" />
                        <span className="truncate">{task.backgroundJobs?.length ? activityLabel(task) : 'Working…'}</span></div>
                      <FinishWaitingButton task={task} />
                    </div>}
                    {!conversation && history?.followingLatest !== false && <TaskActivity task={task} presentation={presentation} event={history?.followingLatest ? events?.at(-1) : undefined}
                      steps={turn.steps.length} partial={!!history?.hasOlder} plan={plan} className="mb-2" />}
                  </> : conversation && row?.kind === 'event' ? <div data-event-id={row.event.id} className="group relative my-2">
                    {row.event.kind === 'delivery'
                      ? <>
                        {row.event.sourceTaskId && <SourceTaskLink taskId={row.event.sourceTaskId} />}
                        <PromptBlock text={row.event.text} ts={row.event.ts} conversation />
                      </>
                      : <div className="px-3.5 pt-2 font-sans text-[15px] leading-[25px] text-fg [overflow-wrap:anywhere] [&>*+*]:mt-3.5">
                        <MessageMarkdown text={row.event.text} cwd={task.cwd} />
                        <CopyButton copied={copiedId === row.event.id} onCopy={() => copyEvent(row.event.id, row.event.text)} />
                      </div>}
                    {mediaGroup && <MediaGroupView group={mediaGroup} animate={mediaFresh(mediaGroup)} onOpen={openMedia} className="mt-4 px-3.5" />}
                  </div> : entry?.type === 'fold' ? <FoldRow fold={entry} railStart={railStart} railEnd={railEnd} onToggle={toggleFold} />
                  : row && (use
                    ? <ToolRow use={use} result={result} permission={row.permission} railStart={railStart} railEnd={railEnd} cwd={task.cwd} live={live} onOpenChanges={onOpenChanges}
                      open={result && !use.edits?.length ? isExpanded(result) : isExpanded(use)} resultOpen={!!result && isExpanded(result)}
                      resultHidden={!!result && eventHidden(result)}
                      useCopied={copiedId === use.id} resultCopied={!!result && copiedId === result.id}
                      animate={fresh.has(use.id)} onToggle={toggleExpanded} onCopy={copyEvent}
                      highlight={highlightId !== null && rowContains(row, highlightId)}
                      media={mediaGroup} mediaAnimate={mediaFresh(mediaGroup)} onOpenMedia={openMedia} />
                    : row.kind === 'event' && item.index === planIndex + 1
                      ? <div data-event-id={row.event.id} data-output-category="message">
                        {reviewPlan(task, row.event.id)}
                        {mediaGroup && <MediaGroupView group={mediaGroup} animate={mediaFresh(mediaGroup)} onOpen={openMedia} />}
                      </div>
                    : row.kind === 'event' && <EventRow event={row.event} railStart={railStart} railEnd={railEnd} expanded={isExpanded(row.event)} cwd={task.cwd}
                      copied={copiedId === row.event.id} thinking={thinkingLabels.get(row.event.id) === 'Thinking…' && !(live && history?.followingLatest) ? 'Thought' : thinkingLabels.get(row.event.id)}
                      result={row.event.id === resultId}
                      animate={fresh.has(row.event.id)} onToggle={toggleExpanded} onCopy={copyEvent}
                      highlight={highlightId === row.event.id}
                      media={mediaGroup} mediaAnimate={mediaFresh(mediaGroup)} onOpenMedia={openMedia} />)}
                  {row?.kind === 'event' && row.event.category === 'message' && row.event.sequence !== undefined &&
                    <div className={cn('transition-opacity [@media(hover:hover)]:opacity-0 group-hover/row:opacity-100 focus-within:opacity-100', conversation ? 'pl-1.5' : 'pl-7')}><ConversationBranch task={task} sequence={row.event.sequence} /></div>}
                  {runs?.get(item.index)?.map(run => <SessionRunCard key={run.id} task={run} />)}
                </div>
              })}
            </div>
          </div>
          {(!follow || history?.hasNewer || history?.followingLatest === false) && <button type="button"
            style={{ bottom: bottomInset + 12 }}
            disabled={!!history?.loading} title={live ? 'Return to the live end of the output' : 'Return to the latest output'}
            className="absolute left-1/2 z-30 flex h-7 -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-ui-lg border border-line-strong bg-overlay px-3 text-[12px] text-fg shadow-[0_0_0_1px_var(--color-void)] hover:bg-hover disabled:opacity-45 motion-safe:animate-row-in focus-visible:outline focus-visible:outline-accent"
            onClick={() => {
              if (history?.hasNewer || history?.followingLatest === false) load('latest')
              else scrollToTail()
            }}>
            {live ? <StreamCursor className="text-run" /> : <Icon icon="p-expand" size={14} aria-hidden="true" className="text-dim" />}
            <span className="tabular-nums">{jumpLabel(!conversation && history?.followingLatest ? newCount : 0, live)}</span>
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
      <span className="flex shrink-0 items-center gap-1.5 font-sans text-[12.5px] font-semibold text-soft">
        <CrewWorkerLogo worker={worker} size={14} />
        {label}
      </span>
      {steps.length > 0 && <span role="img" aria-label={`${summary}: ${steps.map((step) => step.failed ? `${STEP_STYLE[step.kind].label} failed` : STEP_STYLE[step.kind].label).join(', ')}`}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
        {hidden > 0 && <span aria-hidden="true" className="mr-1 shrink-0">+{hidden}</span>}
        {shown.map((step, index) => <i key={index} aria-hidden="true"
          className={cn('h-3.5 min-w-1 max-w-7 flex-1 rounded-[3px] [color:var(--step-color)]',
            live && step.pending && index === shown.length - 1 ? 'dither-tail [--tail:100%] motion-safe:animate-breathe' : 'bg-current')}
          style={stepColor(step.kind, step.failed)} />)}
      </span>}
      <span className="ml-auto shrink-0 truncate">{summary}</span>
    </div>
  )
}

const promptTimeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })

function PromptBlock({ text, ts, conversation }: { text: string; ts: number; conversation: boolean }): JSX.Element {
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
  }, [expanded, text, conversation])

  return (
    <section role="region" aria-label={conversation ? 'Your message' : 'Task prompt'} tabIndex={0}
      className={cn(
        'flex min-w-0 flex-wrap items-end gap-x-4 gap-y-1 rounded-ui-lg border border-line px-3.5 py-2.5 font-sans focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-accent',
        conversation ? 'ml-auto w-fit max-w-[min(90%,72ch)] rounded-br-ui-xs bg-overlay' : 'bg-raised'
      )}>
      <div ref={ref} className={cn('min-w-0 max-w-full text-sm leading-[22px] whitespace-pre-wrap text-fg [overflow-wrap:anywhere]',
        !expanded && (conversation ? 'line-clamp-6' : 'line-clamp-1'))}>
        {text}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 font-mono text-[11px] leading-5 text-dim">
        {(clamped || expanded) && <button type="button" className="rounded-ui-xs text-ember-400 hover:text-ember-300 hover:underline focus-visible:outline focus-visible:outline-accent"
          aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>}
        <time className="tabular-nums" dateTime={new Date(ts).toISOString()}>{promptTimeFormat.format(ts)}</time>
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
  message: 'p-assistant',
  thinking: 'p-thought',
  tool_use: 'p-tool',
  tool_result: 'p-check',
  system: 'p-system',
  error: 'p-x'
}

const MCP_ICON: IconName = 'p-cpu'

const OUTPUT_MODES: { value: OutputMode; label: string; icon: IconName }[] = [
  { value: 'focus', label: 'Focus', icon: 'p-collapse' },
  { value: 'all', label: 'All steps', icon: 'p-expand' },
  { value: 'raw', label: 'Raw', icon: 'p-shell' }
]

const TYPE_KIND: Record<StepType, StepKind> = {
  command: 'shell',
  edit: 'edit',
  read: 'read',
  search: 'search',
  thought: 'think',
  tool: 'tool',
  mcp: 'mcp',
  message: 'msg',
  system: 'system',
  error: 'error'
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
  4: 'line-clamp-4',
  6: 'line-clamp-6',
  15: 'line-clamp-15'
}

const OUTPUT_PREVIEW_LINES = 4
const READING_COLUMN = 'mx-auto w-full max-w-[832px]'
const STEP_INDENT = 'ml-[calc(7ch+10px)]'
const STEP_BLOCK = 'mt-2 mb-0.5 overflow-clip rounded-ui-lg bg-raised font-mono text-xs leading-5 step-chip'
const STEP_TOGGLE = "flex h-[26px] w-full items-center gap-2 border-t border-line px-3.5 text-left font-mono text-[11px] text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-accent"
const ROW_FOCUS = 'outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent'

function isStepRow(row: Row): boolean {
  return row.kind === 'tool' || row.event.category === 'tool_use' || isToolResult(row.event)
}

function estimateItem(item: StreamItem): number {
  if (item.type === 'fold') return 30
  return isStepRow(item.row) ? 38 : 50
}

function itemIndex(items: readonly StreamItem[], id: string): number {
  return items.findIndex((item) => item.type === 'row' && rowContains(item.row, id))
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
      className={cn('z-10 flex size-6 shrink-0 items-center justify-center rounded-ui-sm border border-line-strong bg-overlay text-dim transition-opacity hover:text-fg focus-visible:opacity-100',
        placement === 'row' && 'absolute right-0 top-0.5',
        placement === 'result' && 'absolute right-1 top-1',
        placement === 'inline' && 'self-center',
        copied ? 'opacity-100 text-ok' : placement === 'result' ? 'opacity-0 group-hover/result:opacity-100' : 'opacity-0 group-hover:opacity-100')}>
      <Icon icon={copied ? 'p-check' : 'p-copy'} size={14} aria-hidden="true" />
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
      className={cn('flex items-center gap-1.5 rounded-ui-sm border px-2 py-0.5 font-mono text-[11px] leading-[16.5px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
        pressed ? 'border-accent bg-ember-950 text-ember-300' : 'border-line-strong bg-overlay text-dim hover:text-fg')}>
      <span aria-hidden="true" className={cn('grid size-3.5 place-items-center rounded-ui-xs border', pressed ? 'border-accent text-accent' : 'border-dim')}>{pressed && <Icon icon="p-check" size={12} />}</span>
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
            <Icon icon="p-chev" size={14} aria-hidden="true" />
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
        <Icon icon="p-chev" size={14} aria-hidden="true" className={cn('transition-transform duration-150', more && 'rotate-90')} />
        {more ? 'Show less' : `Show ${extra} more line${extra === 1 ? '' : 's'}`}
      </button>}
      <CopyButton copied={copied} placement="result" onCopy={() => onCopy(result.id, result.text)} />
    </div>
  )
}

const STEP_STYLE: Record<StepKind, { label: string; color: string; icon: IconName }> = {
  think: { label: 'Think', color: 'var(--color-review)', icon: 'p-thought' },
  search: { label: 'Search', color: 'var(--color-cyan)', icon: 'p-search' },
  read: { label: 'Read', color: 'var(--color-run)', icon: 'p-read' },
  edit: { label: 'Edit', color: 'var(--color-ember-400)', icon: 'p-edit' },
  shell: { label: 'Shell', color: 'var(--color-warn)', icon: 'p-shell' },
  msg: { label: 'Message', color: 'var(--color-accent)', icon: 'p-assistant' },
  tool: { label: 'Tool', color: 'var(--color-soft)', icon: 'p-tool' },
  mcp: { label: 'MCP', color: 'var(--color-soft)', icon: MCP_ICON },
  system: { label: 'System', color: 'var(--color-ok)', icon: 'p-system' },
  error: { label: 'Error', color: 'var(--color-danger)', icon: 'p-x' },
  note: { label: 'Note', color: 'var(--color-warn)', icon: 'p-warn' },
  result: { label: 'Result', color: 'var(--color-cyan)', icon: 'p-check' }
}

const RAIL_ROW = 'step-rail relative grid rounded-ui-md grid-cols-[24px_minmax(0,1fr)] gap-x-3 py-[7px]'
const STEP_LABEL = 'w-[7ch] shrink-0 font-mono text-[11px] font-semibold uppercase leading-6 tracking-[.08em]'
const STEP_META = 'ml-auto flex shrink-0 items-center gap-3 font-mono text-[11px] text-dim'

function stepColor(kind: StepKind, failed = false): CSSProperties {
  return { '--step-color': failed ? 'var(--color-danger)' : STEP_STYLE[kind].color } as CSSProperties
}

function railProps(kind: StepKind, failed: boolean, start: boolean, end: boolean): HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined> {
  return { style: stepColor(kind, failed), 'data-rail-start': start ? '' : undefined, 'data-rail-end': end ? '' : undefined }
}

function StepTile({ kind, failed = false, running = false }: { kind: StepKind; failed?: boolean; running?: boolean }): JSX.Element {
  const style = STEP_STYLE[failed ? 'error' : kind]
  return (
    <span aria-hidden="true" className={cn('step-tile relative isolate z-[1] grid size-6 place-items-center leading-none', running && 'motion-safe:animate-blink')}>
      <Icon icon={style.icon} size={15} />
    </span>
  )
}

function StepTimeLabel({ ts }: { ts: number }): JSX.Element {
  return <time dateTime={new Date(ts).toISOString()} className="w-14 shrink-0 select-none text-right tabular-nums max-[700px]:hidden">{timeFormat.format(ts)}</time>
}

function PermissionBadge({ permission }: { permission: Permission }): JSX.Element {
  const allowed = permission === 'allowed'
  return (
    <span className={cn('inline-flex h-[18px] items-center gap-1 rounded-ui-xs px-1.5', allowed ? 'bg-ok/13 text-ok' : 'bg-danger/13 text-danger-text')}>
      <Icon icon={allowed ? 'p-check' : 'p-x'} size={12} aria-hidden="true" />
      {allowed ? 'allowed' : 'denied'}
    </span>
  )
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1) || path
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
  const shell = kind === 'shell'
  const input = shell ? (description.trim() ? `$ ${description}` : undefined)
    : kind !== 'edit' && kind !== 'read' && (description.includes('\n') || description.length > 120) ? description : undefined
  const tail = useMemo(() => shell && result?.text && !failed ? tailLines(result.text, COMMAND_TAIL_LINES) : null, [shell, result?.text, failed])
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
          {shell && step.mono && <span aria-hidden="true" className="-mr-1 shrink-0 font-mono text-[12.5px] text-ember-400">$</span>}
          <span title={step.title} className={cn('min-w-0 truncate', step.mono ? 'font-mono text-[12.5px] text-soft' : 'text-[13.5px] text-fg', shell && step.mono && 'text-fg')}>{step.title}</span>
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
          {shell && step.command && <span aria-hidden="true" className="mr-2 text-ember-400">$</span>}{step.command ? <span>{step.command}</span> : <StepPath path={paths[0]} />}
        </div>}
        {tail && tail.lines.length > 0 && !resultOpen && !resultHidden && <div aria-label="Latest output" title="Show full output"
          className={cn(STEP_INDENT, 'mt-1 border-l border-line-strong pl-3 font-mono text-xs leading-5 text-dim whitespace-pre-wrap break-words [overflow-wrap:anywhere] group-hover:text-soft')}>
          {tail.hidden > 0 && <span className="block text-faint">… {tail.hidden} earlier line{tail.hidden === 1 ? '' : 's'}</span>}
          {tail.lines.join('\n')}
        </div>}
        {!diffOpen && paths.length > 1 && <div className={cn(STEP_INDENT, 'mt-1.5 flex flex-wrap gap-1.5')}>
          {paths.map((path) => <span key={path} title={path} className="step-chip inline-flex h-6 max-w-full items-center truncate rounded-ui-sm bg-raised px-2 font-mono text-xs text-soft">{basename(path)}</span>)}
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

const EventRow = memo(function EventRow({ event, expanded, cwd, copied, animate, highlight, thinking, result = false, railStart, railEnd, onToggle, onCopy, media, mediaAnimate, onOpenMedia }: {
  event: TaskEvent
  result?: boolean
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
        <span className="sr-only">{kind === 'note' ? 'warning' : kind === 'shell' ? 'command' : CATEGORY_LABEL[category]}</span>
        {category === 'thinking' ? <>
          <div className="flex min-h-6 min-w-0 items-center gap-2.5">
            <span className={cn(STEP_LABEL, '[color:var(--step-color)]')}>{STEP_STYLE.think.label}</span>
            <span className="min-w-0 truncate text-[13.5px] text-soft group-hover:text-fg">{thinking}</span>
            <Icon icon="p-chev" size={14} aria-hidden="true" className={cn('shrink-0 text-dim transition-transform duration-150', expanded && 'rotate-90')} />
            <span className={STEP_META}>
              <StepTimeLabel ts={event.ts} />
              <CopyButton copied={copied} placement="inline" onCopy={() => onCopy(event.id, event.text)} />
            </span>
          </div>
          {expanded
            ? <div className={cn(STEP_INDENT, 'mt-1 pr-7 font-sans text-[13px] leading-[21px] text-dim')}><ClampedText text={event.text} lines={lines} expanded markdown cwd={cwd} onTruncated={onTruncated} /></div>
            : <div hidden>{headLines(event.text, lines, lines * PREVIEW_CHARS_PER_LINE)}</div>}
        </>
          : category === 'message' && !uncommitted ? result
            ? <section aria-label="Result" className="relative rounded-ui-xl border border-accent/40 bg-raised py-3 pl-4 pr-8">
              <div className="mb-1.5 flex items-center gap-2 text-[12px] text-dim">
                <Icon icon="p-assistant" size={14} aria-hidden="true" className="text-accent" />
                <span>Result</span>
                <StepTimeLabel ts={event.ts} />
              </div>
              <ClampedText text={event.text} lines={lines} expanded={expanded}
                className="font-sans text-[15px] leading-[25px] text-fg [&>*+*]:mt-3 [&_code]:rounded-ui-xs [&_code]:bg-overlay [&_code]:text-ember-300"
                markdown cwd={cwd} showMoreLink onToggle={toggle} onTruncated={onTruncated} />
              <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
            </section>
            : <div className="relative pr-8 pt-0.5">
              <ClampedText text={event.text} lines={lines} expanded={expanded}
                className="font-sans text-[14px] leading-[22px] text-fg [&_code]:rounded-ui-xs [&_code]:bg-raised [&_code]:text-ember-300"
                markdown cwd={cwd} showMoreLink onToggle={toggle} onTruncated={onTruncated} />
              <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
            </div>
          : <div className="flex min-w-0 items-start gap-2.5 pr-7">
            <span className={cn(STEP_LABEL, category === 'error' ? 'text-danger-text' : '[color:var(--step-color)]')}>{STEP_STYLE[kind].label}</span>
            <div className={cn('min-w-0 flex-1 pt-0.5', toolResult && 'rounded-ui-lg bg-raised px-3 py-0.5 step-chip')}>
              <ClampedText text={event.text} lines={lines} expanded={expanded}
                className={cn('font-mono text-xs leading-5', kind === 'note' ? 'text-warn' : category === 'error' ? 'text-danger-text' : toolResult || kind === 'shell' ? 'text-soft' : 'text-dim')}
                markdown={markdown} cwd={cwd} showMoreLink={markdown} onToggle={toggle} onTruncated={onTruncated} />
            </div>
            <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
          </div>}
        {media && <div data-no-toggle className="cursor-default"><MediaGroupView group={media} animate={mediaAnimate} onOpen={onOpenMedia} className="mt-1.5 mb-0.5" /></div>}
      </div>
    </div>
  )
})

const COMMAND_TAIL_LINES = 3
const RAW_COPY_ID = 'output:raw'

function FoldRow({ fold, railStart, railEnd, onToggle }: {
  fold: Extract<StreamItem, { type: 'fold' }>
  railStart: boolean
  railEnd: boolean
  onToggle: (key: string) => void
}): JSX.Element {
  const head = rowId(fold.rows[0])
  const last = fold.rows[fold.rows.length - 1]
  const duration = (last.kind === 'tool' ? last.result : last.event).ts - rowHead(fold.rows[0]).ts
  return (
    <div {...railProps('system', false, railStart, railEnd)} className={cn(RAIL_ROW, 'py-0.5')}>
      <span aria-hidden="true" className="relative z-[1] grid h-6 w-6 place-items-center rounded-ui-sm bg-canvas font-mono text-[12px] leading-none tracking-[1px] text-faint">···</span>
      <button type="button" aria-expanded={fold.open} data-event-id={fold.open ? undefined : head}
        title={fold.open ? 'Fold these steps' : 'Show these steps'}
        onClick={() => onToggle(fold.key)}
        className="group flex min-h-6 w-full min-w-0 items-center gap-2.5 text-left text-[13px] text-dim hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent">
        <span className="min-w-0 truncate">{fold.label}</span>
        {duration >= 1000 && <span className="shrink-0 font-mono text-xs text-faint">{formatDuration(duration)}</span>}
        <Icon icon="p-chev" size={14} aria-hidden="true" className={cn('shrink-0 text-faint transition-transform duration-150 group-hover:text-dim', fold.open && 'rotate-90')} />
      </button>
    </div>
  )
}

const rawTimeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

function RawLog({ lines, copied, onCopy }: { lines: RawLine[]; copied: boolean; onCopy: () => void }): JSX.Element {
  return (
    <section aria-label="Raw output" className="pb-3 pt-2">
      <div className="mb-1.5 flex items-center gap-3 text-[12px] text-dim">
        <span>{lines.length} event{lines.length === 1 ? '' : 's'}</span>
        <button type="button" onClick={onCopy} className="ml-auto flex items-center gap-1.5 hover:text-fg">
          <Icon icon={copied ? 'p-check' : 'p-copy'} size={14} aria-hidden="true" className={copied ? 'text-ok' : undefined} />
          {copied ? 'Copied' : 'Copy log'}
        </button>
      </div>
      <div className="border-t border-line pt-1.5 font-mono text-[12.5px] leading-5">
        {lines.map((line) => <div key={line.id} data-raw-id={line.id} className="grid grid-cols-[8ch_14ch_minmax(0,1fr)] gap-x-3 rounded-ui-xs px-1 hover:bg-hover max-[700px]:grid-cols-[12ch_minmax(0,1fr)]">
          <time dateTime={new Date(line.ts).toISOString()} className="select-none tabular-nums text-faint max-[700px]:hidden">{rawTimeFormat.format(line.ts)}</time>
          <span className={cn('truncate', RAW_TONE[line.label.split('.')[0]] ?? 'text-dim')}>{line.label}</span>
          <span className="whitespace-pre-wrap break-words text-soft [overflow-wrap:anywhere]">{line.text || ' '}</span>
        </div>)}
      </div>
    </section>
  )
}

const RAW_TONE: Record<string, string> = {
  message: 'text-accent',
  thinking: 'text-review',
  tool_use: 'text-cyan',
  tool_result: 'text-dim',
  mcp_tool: 'text-warn',
  system: 'text-ok',
  error: 'text-danger-text'
}
