import type { JSX } from 'react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import type { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { CrewWorker } from '@anvil/protocol/crews'
import { CrewWorkerLogo } from './CrewWorkerChip'
import { useStore } from '../state/store'
import { btn, cn } from '../ui'
import { Icon } from '../icons'
import { activityLabel, FinishWaitingButton, TaskActivity } from './TaskActivity'
import { FOLLOW_THRESHOLD, atBottom, followReceived, followScrolled, initialFollow, jumpLabel, pauseFollow, resumeFollow } from './output-follow'
import { factoryMessage } from '@anvil/protocol/factories'
import { SessionRunCard } from './SessionRunCard'
import { sessionConversation, sessionReplyMarks } from './session-conversation'
import { SessionPills } from './SessionPills'
import { FactoryGate } from './FactoryGate'
import { sessionRunPositions, sessionRunState } from './session-runs'
import { groupMediaBursts, type MediaGroup } from './media/media-bursts'
import { MediaGroupView } from './media/MediaGroupView'
import { MediaLightbox } from './media/MediaLightbox'
import { MediaActionsProvider, useScreenshotAsk, type MediaActions } from './media/media-actions'
import { finishOutputJump, useComposerScreenshots } from '../state/composer-screenshots'
import {
  buildRows, chainVisibleFrom, finalResultId, foldContaining, foldStream, isChainRow, isMcpTool, isStepRow, isToolResult, rawLines, rawText, rowContains, rowHead, rowId, rowStepType, userTurnPrefix, type Row,
  type OutputMode, type RawLine, type StepType, type StreamItem
} from './output-steps'
import { FOLD_MS } from './transcript/Fold'
import { OutputMenu, type OutputFilterCategory } from './transcript/OutputMenu'
import { CopyButton, FoldRow, MessageRow, NoticeRow, PromptBubble, ThinkingRow, ToolRow } from './transcript/rows'
import { StepStrip, stepSignature } from './transcript/StepStrip'
import { formatDuration } from './transcript/text'
import { useTailGlide } from './transcript/use-tail-glide'
import './transcript/transcript.css'

const JUMP_MAX_PAGES = 80

const PLACEHOLDER = 'py-8 text-center text-dim'
type Direction = 'initial' | 'latest' | 'older'
type Anchor = { id: string; offset: number }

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
  onOpenRequest?: (requestId: string) => void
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

export const TaskOutput = memo(function TaskOutput({ task, visible, presentation, onOpenChanges, onOpenRequest, crew, plan, embedded, bottomInset }: TaskOutputProps): JSX.Element {
  const frozenEvents = useRef<TaskEvent[] | undefined>(undefined)
  const events = useStore(useCallback((state) => visible ? state.eventsByTask[task.id] : frozenEvents.current, [task.id, visible]))
  useLayoutEffect(() => {
    if (visible) frozenEvents.current = events
  }, [events, visible])
  return <TaskOutputHistory task={task} visible={visible} presentation={presentation} events={events} onOpenChanges={onOpenChanges} onOpenRequest={onOpenRequest} crew={crew} plan={plan} embedded={embedded} bottomInset={bottomInset} />
}, (previous, next) => previous.task.id === next.task.id && !previous.visible && !next.visible || sameProps(previous, next))

function sameProps(previous: TaskOutputProps, next: TaskOutputProps): boolean {
  const keys = Object.keys(next) as (keyof TaskOutputProps)[]
  return keys.length === Object.keys(previous).length && keys.every((key) => previous[key] === next[key])
}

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

function TaskOutputHistory({ task, visible, presentation, events, onOpenChanges, onOpenRequest, crew, plan, embedded, bottomInset = 0 }: {
  plan?: OutputPlan | null
  bottomInset?: number
  task: Task
  visible: boolean
  presentation: ReturnType<typeof taskIssuePresentation>
  events: TaskEvent[] | undefined
  onOpenChanges?: () => void
  onOpenRequest?: (requestId: string) => void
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
  const arrivals = useRef(new Map<string, number>())
  const holdTimer = useRef(0)
  const [holding, setHolding] = useState(false)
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

  const holdPlace = useCallback((): void => {
    setHolding(true)
    setFollow(false)
    window.clearTimeout(holdTimer.current)
    holdTimer.current = window.setTimeout(() => {
      setHolding(false)
      const output = outputRef.current
      if (output) setFollowState((current) => atBottom(output) ? resumeFollow(eventTotal.current) : current)
    }, FOLD_MS + 80)
  }, [setFollow])
  useEffect(() => () => window.clearTimeout(holdTimer.current), [])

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
    return [task].filter(run => run.factoryRun?.gateKind === 'approval' && sessionRunState(run).question)
  }, [embedded, mode, history?.hasNewer, task])
  const planText = approvals[0]?.factoryRun?.waitingFor
  const rows = useMemo(() => {
    if (conversation) return buildRows(sessionConversation(events ?? [], task.id, tasks ?? []))
    if (!task.factoryRun || mode === 'raw') return buildRows(events)
    const output = planText ? events?.filter(event => event.category !== 'system' || event.text !== 'Waiting for your reply: ' + planText) : events
    let lastMessage = ''
    return buildRows(output?.map(event => {
      if (event.category === 'message') lastMessage = factoryMessage(event.text).trim()
      if (event.category === 'system' && event.text.startsWith('Waiting for your reply: ') && lastMessage && event.text.trim().endsWith(lastMessage)) {
        return { ...event, text: 'Waiting for your reply' }
      }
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
  const [folding, setFolding] = useState<string | null>(null)
  const foldTimer = useRef(0)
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
  const visibleFrom = useRef<string | undefined>(undefined)
  const items = useMemo<StreamItem[]>(() => {
    if (mode === 'raw') return []
    return foldStream(matchedRows, { mode: normalizedQuery ? 'all' : mode, open: openFolds, visibleFrom: follow ? undefined : visibleFrom.current })
  }, [matchedRows, mode, normalizedQuery, openFolds, follow])
  useEffect(() => {
    if (follow) visibleFrom.current = chainVisibleFrom(items)
  }, [follow, items])
  const showRuns = !embedded && !filtering && history?.loaded
  const runs = useMemo(() => showRuns && tasks && history ? sessionRunPositions(task.id, tasks, items, history, events) : null,
    [showRuns, task.id, tasks, items, history, events])
  const replyMarks = useMemo(() => showRuns && tasks && events && history ? sessionReplyMarks(events, task, tasks, history) : null, [showRuns, tasks, events, history, task])
  const unfolded = useMemo(() => {
    const fold = items.find((item) => item.type === 'fold' && item.key === folding)
    return new Set(fold?.type === 'fold' ? fold.rows.map(rowId) : [])
  }, [items, folding])
  const displayedRows = useMemo(() => items.flatMap((item) => item.type === 'row' ? [item.row] : []), [items])
  const resultId = useMemo(() => finalResultId(matchedRows, running), [matchedRows, running])
  const planIndex = planText && resultId ? items.findIndex(item => item.type === 'row' && item.row.kind === 'event' &&
    item.row.event.id === resultId && planText.trim().endsWith(item.row.event.text.trim())) : -1
  const raw = useMemo(() => mode === 'raw' ? rawLines(matchedRows.flatMap((row) => row.kind === 'tool' ? [row.use, row.result] : [row.event])) : [], [mode, matchedRows])
  const toggleFold = useCallback((key: string): void => {
    setFolding(key)
    window.clearTimeout(foldTimer.current)
    foldTimer.current = window.setTimeout(() => setFolding(null), FOLD_MS + 40)
    setOpenFolds((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])
  useEffect(() => () => window.clearTimeout(foldTimer.current), [])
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
  const mediaFresh = (group: MediaGroup | undefined): boolean => !!group && group.events.some((event) => isFresh(event.id))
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
      if (!next) labels.set(event.id, 'Thinking')
      else labels.set(event.id, next.ts - event.ts >= 1000 ? `Thought for ${formatDuration(next.ts - event.ts)}` : 'Thought')
    })
    return labels
  }, [events])
  const latest = running && history?.followingLatest ? events?.at(-1) : undefined
  const turn = useMemo(() => {
    const files = new Set<string>()
    const steps: Row[] = []
    let last = 0
    for (const row of rows) {
      const head = rowHead(row)
      if (workerFilter !== null && head.workerId !== workerFilter) continue
      last = Math.max(last, head.ts)
      for (const edit of head.edits ?? []) files.add(edit.path)
      if (isStepRow(row)) steps.push(row)
    }
    return { steps, files: files.size, last }
  }, [rows, workerFilter])
  const turnWorker = workerFilter !== null ? crew?.workers.find((worker) => worker.id === workerFilter) : undefined
  const jumpToStep = useCallback((id: string): void => startJump(id), [startJump])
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
    estimateSize: (index) => index === 0 ? 0 : index === items.length + 1 ? 60 : itemGap(items[index - 2], items[index - 1]) + estimateItem(items[index - 1]),
    overscan: 8
  })

  const captureAnchor = (): void => {
    const output = outputRef.current
    if (!output || !visible) return
    const top = output.getBoundingClientRect().top
    const row = Array.from(output.querySelectorAll<HTMLElement>('[data-event-id]'))
      .find((row) => row.getClientRects().length > 0 && row.getBoundingClientRect().bottom > top)
    anchor.current = row ? { id: row.dataset.eventId!, offset: row.getBoundingClientRect().top - top - glide.current.offset } : null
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
      if (row) output.scrollTop += row.getBoundingClientRect().top - output.getBoundingClientRect().top - glide.current.offset - anchor.current.offset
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
              current.scrollTop += target.getBoundingClientRect().top - current.getBoundingClientRect().top - glide.current.offset - saved.offset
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

  const rowsRef = useRef<HTMLDivElement>(null)
  const totalSize = virtualizer.getTotalSize()
  useLayoutEffect(() => {
    const output = outputRef.current
    if (!output || !visible || !follow || !history?.followingLatest) return
    if (entering.current || pending.current || restoringAnchor.current) return
    output.scrollTop = output.scrollHeight
  }, [totalSize, follow, visible, history?.followingLatest])
  const glide = useTailGlide(rowsRef, totalSize, running && follow && !opening && mode !== 'raw', bottomInset)

  // Rows animate in only when they arrive live at the tail; history pages and
  // in-place snapshot updates reuse existing IDs and stay still.
  if (events && seen.current === null && history?.loaded) seen.current = new Set(events.map((event) => event.id))
  const now = performance.now()
  if (events && seen.current) {
    for (const event of events) {
      if (seen.current.has(event.id)) continue
      if (history?.followingLatest) arrivals.current.set(event.id, now)
      seen.current.add(event.id)
    }
  }
  for (const [id, at] of arrivals.current) if (now - at > ARRIVAL_MS) arrivals.current.delete(id)
  const isFresh = (id: string): boolean => arrivals.current.has(id)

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
    className="group relative min-w-0 rounded-ui-xl bg-raised px-4 py-3">
    <div className="mb-2 flex flex-wrap items-center gap-x-2 pr-8 text-xs text-dim">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
      <span className="font-medium text-fg">Approval required</span>
      <span>{run.factoryRun?.name}</span>
    </div>
    <FactoryGate task={run} />
    <CopyButton copied={copiedId === eventId} onCopy={() => copyEvent(eventId, run.factoryRun?.waitingFor ?? '')}
      className="absolute right-2 top-2 opacity-0 group-hover:opacity-100" />
  </div>

  const live = running && !conversation && history?.followingLatest !== false
  const chained = live && onChain(items.at(-1))
  const renderItem = (item: StreamItem, index: number): JSX.Element => {
    const up = onChain(items[index - 1])
    const down = index === items.length - 1 ? chained : onChain(items[index + 1])
    if (item.type === 'fold') return <FoldRow fold={item} cwd={task.cwd} running={running && index === items.length - 1} up={up} down={down} onToggle={toggleFold} />
    const { row } = item
    const use = row.kind === 'tool' ? row.use : row.event.category === 'tool_use' ? row.event : null
    const result = row.kind === 'tool' ? row.result : undefined
    const mediaGroup = media.groups.get(result?.id ?? rowId(row))
    const mediaView = mediaGroup && <MediaGroupView group={mediaGroup} animate={mediaFresh(mediaGroup)} onOpen={openMedia} className="mt-3" />
    if (use) {
      return <ToolRow use={use} up={up} down={down} result={result} permission={row.permission} cwd={task.cwd} running={running} onOpenChanges={onOpenChanges}
        active={!!latest && latest.id === (result ?? use).id}
        open={result && !use.edits?.length ? isExpanded(result) : isExpanded(use)} resultOpen={!!result && isExpanded(result)}
        resultHidden={!!result && eventHidden(result)}
        useCopied={copiedId === use.id} resultCopied={!!result && copiedId === result.id}
        animate={isFresh(use.id)} onToggle={toggleExpanded} onCopy={copyEvent}
        highlight={highlightId !== null && rowContains(row, highlightId)}
        media={mediaGroup} mediaAnimate={mediaFresh(mediaGroup)} onOpenMedia={openMedia} />
    }
    const event = rowHead(row)
    if (index === planIndex) return <div data-event-id={event.id} data-output-category="message">{reviewPlan(task, event.id)}{mediaView}</div>
    const highlight = highlightId === event.id
    const copied = copiedId === event.id
    const turnText = userTurnText(event, conversation)
    if (turnText) {
      return <div data-event-id={event.id} data-output-category={conversation ? undefined : event.category}>
        {event.sourceTaskId && <SourceTaskLink taskId={event.sourceTaskId} />}
        <PromptBubble text={turnText.text} ts={event.ts} label="Your message" note={turnText.note} />
        {mediaView}
      </div>
    }
    if (event.category === 'thinking') {
      const active = latest?.id === event.id
      const label = thinkingLabels.get(event.id)
      return <ThinkingRow event={event} up={up} down={down} label={!label || label === 'Thinking' && !active ? 'Thought' : label} active={active} fresh={isFresh(event.id)}
        expanded={isExpanded(event)} cwd={task.cwd} copied={copied} animate={isFresh(event.id)} highlight={highlight} onToggle={toggleExpanded} onCopy={copyEvent} />
    }
    if (event.category === 'message' && event.kind !== 'did_not_commit') {
      return <MessageRow event={event} task={task} cwd={task.cwd} live={latest?.id === event.id} fresh={isFresh(event.id)} expanded={isExpanded(event)}
        copied={copied} highlight={highlight} media={mediaView} result={event.id === resultId} onToggle={toggleExpanded} onCopy={copyEvent} />
    }
    return <>
      <NoticeRow event={event} up={up} down={down} expanded={isExpanded(event)} copied={copied} animate={isFresh(event.id)} highlight={highlight} onToggle={toggleExpanded} onCopy={copyEvent} />
      {mediaView}
    </>
  }
  const showJump = !holding && (!follow || history?.hasNewer || history?.followingLatest === false)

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
        <div role="toolbar" aria-label="Output filters" className="flex h-9 shrink-0 items-center gap-1 px-3">
          {!conversation && turn.steps.length > 0 && <TurnSummary worker={turnWorker ?? { agentId: task.agentId, model: task.model }} label={turnWorker?.label ?? task.agentLabel}
            steps={turn.steps} running={!!latest && turn.steps.at(-1) === rows.at(-1)} cwd={task.cwd} onJump={jumpToStep} partial={!!history?.hasOlder} files={turn.files}
            duration={Math.max(0, (running ? turn.last : task.endedAt ?? turn.last) - task.startedAt)} />}
          <nav aria-label="Output history" className={cn('shrink-0 px-1.5 text-xs tabular-nums', !history?.loading && !jumpNotice && !filtering && 'sr-only')}>
            <span role="status" className="text-faint">{history?.loading ? 'Loading output…' : history?.loaded ? `${filtering ? `${visibleCount} of ` : ''}${events?.length ?? 0} events · ${history.followingLatest ? 'Latest' : 'History'}` : ''}</span>
            {jumpNotice && <span role="status" className="ml-3 text-soft">{jumpNotice}</span>}
          </nav>
          {!conversation && <label title="Filter steps" className="ml-auto flex shrink-0 h-7 items-center gap-1.5 rounded-ui-md px-2 text-dim focus-within:bg-raised focus-within:text-fg hover:text-fg">
            <Icon icon="search" size={13} aria-hidden="true" />
            <input type="text" value={query} aria-label="Filter output" placeholder="Filter"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault()
                  setQuery('')
                }
              }}
              className={cn('bg-transparent text-[12.5px] text-fg outline-none transition-[width] duration-200 placeholder:text-dim focus:w-40', query ? 'w-40' : 'w-9')} />
          </label>}
          <div className={conversation ? 'ml-auto' : undefined}>
            <OutputMenu mode={mode} onMode={setMode} filtersEnabled={!conversation} typeCounts={typeCounts} hiddenTypes={hiddenTypes}
              onType={(type) => setHiddenTypes((current) => toggled(current, type))}
              categoryCounts={categoryCounts} silentCategories={silentCategories}
              onCategory={(category) => setSilentCategories((current) => toggled(current, category))}
              details={details} onDetail={toggleDetail} crew={embedded ? undefined : crew} />
          </div>
        </div>
        {history?.error && <div role="alert" className="shrink-0 px-5 py-2 text-xs text-danger-text">
          {history.error}
          <button className={cn(btn.ghost, 'ml-3 inline-flex items-center gap-1.5 rounded-ui-md')} onClick={() => load(attempt.current)}><Icon icon="p-retry" size={14} aria-hidden="true" />Retry output</button>
        </div>}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={outputRef} role="log" aria-label="Task output" aria-busy={!!history?.loading} tabIndex={0}
            style={{ paddingBottom: bottomInset + 16 }}
            className="relative flex-1 min-h-0 min-w-0 overflow-y-auto overscroll-contain [scrollbar-gutter:stable_both-edges] [overflow-anchor:none] text-[13.5px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
            onClickCapture={(event) => {
              if (opensOnPress(event.target)) holdPlace()
            }}
            onKeyDownCapture={(event) => {
              if ((event.key === 'Enter' || event.key === ' ') && opensOnPress(event.target)) holdPlace()
            }}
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
              if (history?.followingLatest === true && !holding) setFollowState((current) => followScrolled(current, metrics, events?.length ?? 0))
              else setFollow(false)
              if (history?.followingLatest === true && !holding && atBottom(metrics)) anchor.current = null
              else captureAnchor()
            }}>
            <div ref={headRef} className={cn('px-3.5 pt-2', mode !== 'raw' && READING_COLUMN)}>
              {task.prompt && (!task.parentTaskId || embedded || mode === 'raw') && <PromptBubble text={task.prompt} ts={task.startedAt} label={conversation ? 'Your message' : 'Task prompt'} />}
            </div>
            <div ref={rowsRef} data-folding={folding === null ? undefined : ''} className={cn('transcript-rows relative', mode !== 'raw' && READING_COLUMN)} style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const entry = items[item.index - 1]
                return <div key={item.key} ref={virtualizer.measureElement} data-index={item.index}
                  data-unfolded={folding !== null && entry && entry.key !== folding && unfolded.has(entry.type === 'row' ? entry.key : rowId(entry.rows[0])) ? '' : undefined}
                  className="absolute left-0 top-0 flow-root w-full px-3.5 focus-within:z-10 hover:z-10" style={{ transform: `translateY(${item.start - headHeight}px)`, paddingTop: entry ? itemGap(items[item.index - 2], entry) : undefined }}>
                  {item.index === 0 ? <>
                    {!history?.loaded && !history?.error && <div role="status" aria-label="Loading output" className="space-y-3 py-6">
                      {[72, 88, 54, 80, 63].map((width) => (
                        <div key={width} className="h-3 rounded-ui-xs bg-overlay motion-safe:animate-breathe" style={{ width: `${width}%` }} />
                      ))}
                    </div>}
                    {history?.loaded && !runs?.size && events?.length === 0 && !running && <p className={PLACEHOLDER}>{conversation && !task.prompt ? 'Send your first message to start the conversation.' : 'No output recorded.'}</p>}
                    {history?.loaded && history.hasOlder && <div className="flex justify-center pt-3">
                      <button className="rounded-ui-md px-3 py-1 text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:opacity-60" disabled={!!history.loading} onClick={() => load('older')}>
                        {history.loading === 'older' ? 'Loading earlier…' : 'Load earlier events'}
                      </button>
                    </div>}
                    {mode === 'raw' && history?.loaded && <RawLog lines={raw} copied={copiedId === RAW_COPY_ID} onCopy={() => copyEvent(RAW_COPY_ID, rawText(raw))} />}
                  </> : entry ? renderItem(entry, item.index - 1) : <div className={cn('flex flex-col gap-3', chained ? 'pt-0.5' : 'pt-4')}>
                    {planIndex < 0 && approvals.map(run => reviewPlan(run))}
                    {filtering && visibleCount === 0 && (events?.length ?? 0) > 0 && <p className={PLACEHOLDER}>No events match the current filters.</p>}
                    {conversation && history?.followingLatest !== false && running && <div className="flex min-h-7 flex-wrap items-center gap-x-3 text-[13.5px]">
                      <div role="status" className="flex min-w-0 items-center gap-2">
                        <span className="transcript-shimmer truncate">{task.backgroundJobs?.length ? activityLabel(task) : 'Working…'}</span></div>
                      <FinishWaitingButton task={task} />
                    </div>}
                    {!conversation && history?.followingLatest !== false && <TaskActivity task={task} presentation={presentation} event={history?.followingLatest ? events?.at(-1) : undefined}
                      steps={turn.steps.length} partial={!!history?.hasOlder} plan={plan} connected={chained} />}
                  </div>}
                  {entry?.type === 'row' && replyMarks?.has(entry.key) && onOpenRequest && <SessionPills session={task} marks={replyMarks.get(entry.key)!} onOpen={onOpenRequest} />}
                  {runs?.get(item.index)?.map(run => <SessionRunCard key={run.id} task={run} />)}
                </div>
              })}
            </div>
          </div>
          <div aria-hidden="true" className="pointer-events-none absolute left-0 right-2.5 top-0 z-10 h-4 bg-linear-to-b from-canvas to-transparent" />
          {bottomInset > 0 && <div aria-hidden="true" className="transcript-tail-fade pointer-events-none absolute bottom-0 left-0 right-2.5 z-10" style={{ height: bottomInset + 28 }} />}
          {showJump && <div className="pointer-events-none absolute inset-x-0 z-30 flex justify-center" style={{ bottom: bottomInset + 12 }}>
            <button type="button" disabled={!!history?.loading} title={running ? 'Return to the live end of the output' : 'Return to the latest output'}
              className="transcript-jump pointer-events-auto flex h-8 items-center gap-2 whitespace-nowrap rounded-full border border-line-strong bg-overlay pl-2.5 pr-3.5 text-[12.5px] text-soft shadow-[0_4px_16px_var(--float-shadow)] hover:bg-hover hover:text-fg disabled:opacity-60 focus-visible:outline focus-visible:outline-accent"
              onClick={() => {
                if (history?.hasNewer || history?.followingLatest === false) load('latest')
                else scrollToTail()
              }}>
              <Icon icon="arrow-up" size={13} aria-hidden="true" className="rotate-180" />
              <span className="tabular-nums">{jumpLabel(!conversation && history?.followingLatest ? newCount : 0, running)}</span>
            </button>
          </div>}
        </div>
        {lightboxKey !== null && <MediaLightbox items={media.items} currentKey={lightboxKey} onChange={openMedia} onClose={closeMedia} />}
      </div>}
    </section>
    </MediaActionsProvider>
  )
}

function TurnSummary({ worker, label, steps, running, cwd, partial, files, duration, onJump }: {
  worker: Pick<CrewWorker, 'agentId' | 'model'>
  label: string
  steps: Row[]
  running: boolean
  cwd: string
  partial: boolean
  files: number
  duration: number
  onJump: (id: string) => void
}): JSX.Element {
  const summary = [
    `${steps.length}${partial ? '+' : ''} step${steps.length === 1 && !partial ? '' : 's'}`,
    duration >= 1000 && formatDuration(duration),
    files > 0 && `${files} file${files === 1 ? '' : 's'} changed`
  ].filter(Boolean).join(' · ')
  return (
    <div role="group" aria-label="Turn summary" className="flex min-w-0 items-center gap-2.5 px-1.5 text-xs tabular-nums text-dim">
      <span className="flex shrink-0 items-center gap-1.5 text-soft"><CrewWorkerLogo worker={worker} size={13} />{label}</span>
      <StepStrip steps={steps} signature={stepSignature(steps, running)} running={running} cwd={cwd} onJump={onJump} />
      <span className="min-w-0 truncate">{summary}</span>
    </div>
  )
}

const ARRIVAL_MS = 500
const READING_COLUMN = 'mx-auto w-full max-w-[832px]'
const CHARS_PER_LINE = 100

function userTurnText(event: TaskEvent, conversation: boolean): { text: string; note?: string } | null {
  if (conversation) return event.kind === 'delivery' ? { text: event.text } : null
  const prefix = userTurnPrefix(event)
  return prefix ? { text: event.text.slice(prefix.length), note: /\((.*)\)/.exec(prefix)?.[1] } : null
}

function opensOnPress(target: EventTarget): boolean {
  return (target as HTMLElement).closest('a, button, [data-no-toggle], [aria-expanded]')?.getAttribute('aria-expanded') === 'false'
}

function onChain(item: StreamItem | undefined): boolean {
  return !!item && (item.type === 'fold' || isChainRow(item.row))
}

type ItemTone = 'user' | 'prose' | 'activity'

function itemTone(item: StreamItem): ItemTone {
  if (item.type === 'fold' || item.row.kind === 'tool') return 'activity'
  const { event } = item.row
  if (event.kind === 'delivery' && event.category === 'message' || userTurnPrefix(event)) return 'user'
  return event.category === 'message' && event.kind !== 'did_not_commit' ? 'prose' : 'activity'
}

function itemGap(previous: StreamItem | undefined, item: StreamItem): number {
  const below = itemTone(item)
  if (!previous) return below === 'activity' ? 20 : 28
  const above = itemTone(previous)
  if (above === 'user' || below === 'user') return 28
  if (above === 'activity' && below === 'activity') return 2
  return 16
}

function estimateItem(item: StreamItem): number {
  if (itemTone(item) === 'activity' || item.type === 'fold') return 28
  return 24 * Math.max(1, Math.ceil(rowHead(item.row).text.length / CHARS_PER_LINE))
}

function itemIndex(items: readonly StreamItem[], id: string): number {
  return items.findIndex((item) => item.type === 'row' && rowContains(item.row, id))
}

function toggled<T>(current: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(current)
  if (!next.delete(value)) next.add(value)
  return next
}

const RAW_COPY_ID = 'output:raw'

const rawTimeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

function RawLog({ lines, copied, onCopy }: { lines: RawLine[]; copied: boolean; onCopy: () => void }): JSX.Element {
  return (
    <section aria-label="Raw output" className="pb-3 pt-4">
      <div className="mb-1.5 flex h-6 items-center gap-3 text-xs text-dim">
        <span className="tabular-nums">{lines.length} event{lines.length === 1 ? '' : 's'}</span>
        <button type="button" onClick={onCopy} className="ml-auto flex items-center gap-1.5 hover:text-fg">
          <Icon icon={copied ? 'check' : 'copy'} size={13} aria-hidden="true" className={copied ? 'text-ok-text' : undefined} />
          {copied ? 'Copied' : 'Copy log'}
        </button>
      </div>
      <div className="font-mono text-xs leading-5">
        {lines.map((line) => <div key={line.id} data-raw-id={line.id} className="grid grid-cols-[8ch_14ch_minmax(0,1fr)] gap-x-3 rounded-ui-xs hover:bg-hover max-[700px]:grid-cols-[12ch_minmax(0,1fr)]">
          <time dateTime={new Date(line.ts).toISOString()} className="select-none tabular-nums text-faint max-[700px]:hidden">{rawTimeFormat.format(line.ts)}</time>
          <span className={cn('truncate', line.label.startsWith('error') ? 'text-danger-text' : 'text-dim')}>{line.label}</span>
          <span className="whitespace-pre-wrap break-words text-soft [overflow-wrap:anywhere]">{line.text || ' '}</span>
        </div>)}
      </div>
    </section>
  )
}
