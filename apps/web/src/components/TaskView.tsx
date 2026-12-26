import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { BudgetPause } from './RunBudget'
import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { JSX, ReactNode, RefObject } from 'react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { useStore, type TaskPanel } from '../state/store'
import { btn, cn, deliveryTone } from '../ui'
import { OpenPullRequestModal } from './OpenPullRequestModal'
import { CurrentSessionRuns, SessionRunsButton } from './SessionRunCard'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { SessionComposer } from './SessionComposer'
import { SessionReviewPane } from './SessionReviewPane'
import { TaskSteeringComposer } from './TaskSteeringComposer'
import { ContextButton, ContextPanel, type ContextCompaction } from './ContextPanel'
import { HeaderToggle, TaskHeader, TaskTabs, type TaskTab } from './TaskHeader'
import { ConversationSource } from './ConversationBranch'
import { TaskDetails } from './TaskDetails'
import { planProgress } from './task-details'
import { TaskIssues } from './TaskIssues'
import { CrewPanel } from './CrewPanel'
import { crewIssues } from '@anvil/protocol/crews'
import { useCrew } from '../hooks/use-crew'
import { taskName } from '../task-name'
import { useTaskIssues } from '../hooks/use-task-issues'
import { ChatBrowser } from './MessageMarkdown'
import { SessionOverview } from './SessionOverview'
import { TaskOutput } from './TaskOutput'
import { useComposerScreenshots } from '../state/composer-screenshots'
import { BrowserPane, useBrowserPane } from './TaskBrowser'
import { TaskPorts } from './TaskPorts'
import { ShipButton } from './ShipButton'
import { useShipTarget } from '../state/ship-target'
import { ShipChecks } from './ShipChecks'
import { ChangesPanel, loadDiffRenderer, whenIdle, type CommentDraft } from './changes/ChangesPanel'
import { isTaskSettled } from '@anvil/protocol/task-settlement'
import type {
  DeliveryStatus,
  Task,
  TaskComment
} from '@anvil/protocol/types'
import { hasRunningTaskDiff, isLocalTask } from '@anvil/protocol/task-checkout'

interface Props {
  task: Task
  initialPanel?: TaskPanel
}

const DIFF_MOUNT_DELAY_MS = 400
const NO_COMMENTS: TaskComment[] = []

const DELIVERY_LABEL: Record<DeliveryStatus, string> = {
  preparing: 'Preparing branch',
  working: 'Branch active',
  finalizing: 'Branch active',
  did_not_commit: 'Branch active',
  reviewable: 'Ready to ship',
  merge_conflict: 'Resolving merge conflicts',
  approved: 'Shipped',
  no_changes: 'No code changes',
  agent_failed: 'Nothing to ship',
  failed: 'Delivery failed',
  unavailable: 'Not tracked by Git'
}

function Notice({ tone = 'danger', children }: { tone?: 'danger' | 'warn'; children: ReactNode }): JSX.Element {
  return (
    <div role="alert" className={cn('shrink-0 max-h-20 overflow-auto px-5 py-2 text-xs [overflow-wrap:anywhere]', tone === 'danger' ? 'text-danger bg-danger/8' : 'text-warn bg-warn/8')}>
      {children}
    </div>
  )
}

const WIDE_LAYOUT_PX = 1100
const OVERVIEW_DOCK_PX = 900
const OVERVIEW_KEY = 'anvil.sessionOverview'
const CHANGES_PANE_KEY = 'anvil.changesPane'
const CHANGES_WIDTH_KEY = 'anvil.changesPaneWidth'

function readPreference(key: string): string | null {
  try { return window.localStorage.getItem(key) } catch { return null }
}

function writePreference(key: string, value: string): void {
  try { window.localStorage.setItem(key, value) } catch {}
}

const SIDE_PANEL_DOCK_QUERY = '(min-width: 1240px)'

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = (): void => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

function useEscape(active: boolean, close: () => void): void {
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="dialog"], dialog[open]')) return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, close])
}

function useWideLayout(ref: RefObject<HTMLElement | null>, minWidth = WIDE_LAYOUT_PX): boolean {
  const [wide, setWide] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => setWide(element.getBoundingClientRect().width >= minWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, minWidth])
  return wide
}

function ResizeHandle({ containerRef, width, onResize }: {
  containerRef: RefObject<HTMLElement | null>
  width: number
  onResize: (width: number) => void
}): JSX.Element {
  const clamp = (value: number): number => {
    const total = containerRef.current?.getBoundingClientRect().width ?? 0
    return Math.max(360, Math.min(value, total - 360))
  }
  return <div
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize changes pane"
    tabIndex={0}
    className="group/resize grid w-2 shrink-0 cursor-col-resize place-items-center focus-visible:outline-none"
    onPointerDown={(event) => {
      const container = containerRef.current
      if (!container) return
      event.currentTarget.setPointerCapture(event.pointerId)
      const right = container.getBoundingClientRect().right
      const move = (moveEvent: PointerEvent): void => onResize(clamp(right - moveEvent.clientX))
      const up = (): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    }}
    onKeyDown={(event) => {
      const current = width || (containerRef.current?.getBoundingClientRect().width ?? 0) / 2
      if (event.key === 'ArrowLeft') onResize(clamp(current + 40))
      if (event.key === 'ArrowRight') onResize(clamp(current - 40))
    }}
  >
    <span aria-hidden="true" className="h-10 w-1 rounded-full bg-transparent group-hover/resize:bg-line-strong group-focus-visible/resize:bg-accent" />
  </div>
}

function ArchivedNotice({ taskId, session }: { taskId: string; session: boolean }): JSX.Element {
  const unarchiveTask = useStore((state) => state.unarchiveTask)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const unarchive = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await unarchiveTask(taskId)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
      setBusy(false)
    }
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-t border-line bg-canvas px-4 py-3 text-sm">
      <span className="flex items-center gap-2 text-dim">
        <Icon icon="archive" size={16} aria-hidden="true" />
        This {session ? 'session' : 'task'} is archived
      </span>
      <button className={btn.ghost} disabled={busy} onClick={() => void unarchive()}>
        {busy ? 'Unarchiving…' : 'Unarchive'}
      </button>
      {error && <p role="alert" className="basis-full text-center text-xs text-danger-text">{error}</p>}
    </div>
  )
}

export const TaskView = memo(function TaskView({ task, initialPanel = 'output' }: Props): JSX.Element {
  const worktree = !isLocalTask(task)
  const hasIssues = worktree && !task.factoryRun
  const { snapshot } = useTaskIssues(task.id, hasIssues)
  const workspaceName = useStore((s) => s.workspaces.find((workspace) => workspace.id === task.workspaceId)?.name ?? task.workspaceId)
  const project = useStore((s) => s.projects.find((item) => item.id === task.projectId))
  const diff = useStore((s) => s.diffsByTask[task.id])
  const diffError = useStore((s) => s.diffErrorsByTask[task.id])
  const loadTaskDiff = useStore((s) => s.loadTaskDiff)

  const comments = useStore((s) => s.commentsByTask[task.id])
  const loadComments = useStore((s) => s.loadComments)
  const removeComment = useStore((s) => s.removeComment)
  const sending = useStore((s) => s.sendingComments === task.id)
  const commentError = useStore((s) => s.commentError)
  const [draft, setDraft] = useState<CommentDraft | null>(null)
  const settings = useStore((s) => s.settings)
  const supportsCompaction = useStore((s) => agentCapabilities(s.agents.find((agent) => agent.id === task.agentId)).compaction)
  const [compacting, setCompacting] = useState(false)
  const [compactError, setCompactError] = useState('')
  const compactBusy = compacting || task.contextCompacting === true
  const compact = async (): Promise<void> => {
    setCompacting(true)
    setCompactError('')
    try { await window.anvil.tasks.compact(task.id) }
    catch (error) { setCompactError(error instanceof Error ? error.message : String(error)) }
    finally { setCompacting(false) }
  }
  const compaction: ContextCompaction = {
    visible: Boolean(supportsCompaction && task.sessionId),
    busy: compactBusy,
    disabled: task.status === 'running' || compactBusy || task.deliveryStatus === 'finalizing',
    error: compactError || task.contextCompactionError || '',
    automatic: settings?.autoCompactContext !== false,
    threshold: settings?.contextCompactionThreshold ?? 75,
    danger: Boolean(task.contextCompactionError || /context[._ ]window|context window|context length/i.test(task.error ?? '')),
    onCompact: () => void compact()
  }
  const [pullRequestTaskId, setPullRequestTaskId] = useState<string | null>(null)
  const approved = task.deliveryStatus === 'approved'
  const openPullRequest = task.deliveryStatus === 'reviewable' ? task.pullRequest : undefined
  const shipping = useStore((s) => Boolean(s.shippingTaskIds[task.id]))
  const shipTarget = useShipTarget(task)

  const done = task.status === 'succeeded' && (task.deliveryStatus === 'no_changes' || !worktree)
  const reviewable = task.deliveryStatus === 'reviewable' || approved
  const previewing = !reviewable && hasRunningTaskDiff(task)
  const showsDiff = reviewable || previewing
  const crewTask = Boolean(task.crewPattern)
  const [activePanel, setActivePanel] = useState<TaskPanel>(initialPanel === 'issues' && task.factoryRun ? 'output' : crewTask && initialPanel === 'issues' ? 'crew' : initialPanel)
  const crew = useCrew(task.id, crewTask)
  const crewNeeds = crew.snapshot
    ? crew.snapshot.items.filter((item) => item.kind === 'question').length +
      crewIssues(crew.snapshot.results).filter((issue) => issue.state === 'open' && issue.severity !== 'low').length
    : 0
  const [outputWorker, setOutputWorker] = useState<string | null>(null)
  const openChanges = useCallback(() => setActivePanel('changes'), [])
  const crewWorkers = crewTask ? crew.snapshot?.workers : undefined
  const outputCrew = useMemo(() => crewWorkers
    ? { workers: crewWorkers, workerId: outputWorker, onChange: setOutputWorker }
    : undefined, [crewWorkers, outputWorker])
  const outputJump = useComposerScreenshots((state) => state.jump?.taskId === task.id ? state.jump : null)
  useEffect(() => {
    if (!outputJump) return
    setOutputWorker(null)
    setActivePanel('output')
  }, [outputJump])
  const conflictId = task.deliveryStatus === 'merge_conflict' ? task.mergeConflict?.id : undefined

  useEffect(() => {
    if (conflictId) setActivePanel('output')
  }, [conflictId])

  useEffect(() => {
    if (showsDiff && !diff && !diffError) void loadTaskDiff(task.id)
  }, [diff, diffError, loadTaskDiff, showsDiff, task.id, task.headCommit, task.baseCommit])

  useEffect(() => {
    if ((worktree || reviewable) && !comments) void loadComments(task.id)
  }, [comments, loadComments, reviewable, task.id, worktree])

  const pending = useMemo(() => (comments ?? NO_COMMENTS).filter((comment) => comment.sentAt === null), [comments])
  // Submission is visible immediately, even while the turn is still stopping.
  const presentation = useMemo(() => taskIssuePresentation(task, snapshot), [task, snapshot])
  const plan = useMemo(() => planProgress(snapshot?.children), [snapshot])
  const [openPanel, setOpenPanel] = useState<'details' | 'context' | null>(null)
  const panelDocked = useMediaQuery(SIDE_PANEL_DOCK_QUERY)
  const togglePanel = (panel: 'details' | 'context'): void => setOpenPanel((open) => open === panel ? null : panel)
  const closePanel = useCallback(() => setOpenPanel(null), [])
  useEffect(() => setOpenPanel(null), [task.id])
  useEscape(openPanel !== null, closePanel)

  const rootRef = useRef<HTMLDivElement>(null)
  const wide = useWideLayout(rootRef)
  const [paneHidden, setPaneHidden] = useState(() => readPreference(CHANGES_PANE_KEY) !== 'shown')
  const [paneWidth, setPaneWidth] = useState(() => Number(readPreference(CHANGES_WIDTH_KEY)) || 0)
  const [reviewId, setReviewId] = useState<string>()
  const reviewed = useStore((s) => reviewId ? s.tasks.find((entry) => entry.id === reviewId && entry.parentTaskId === task.id
    && entry.deliveryStatus === 'reviewable' && entry.settledAt === undefined) : undefined)
  const [requested, setRequested] = useState<{ id: string }>()
  const openRequest = useCallback((id: string) => setRequested({ id }), [])
  const closeReview = useCallback(() => setReviewId(undefined), [])
  useEscape(Boolean(reviewed), closeReview)
  const split = wide && showsDiff && !paneHidden && !reviewed
  const sidePanel: TaskPanel | null = crewTask ? 'crew' : hasIssues ? 'issues' : null
  const tabs: TaskTab[] = [
    { panel: 'output' },
    ...(split ? [] : [{ panel: 'changes' as const, loading: showsDiff && !diff }]),
    ...(sidePanel ? [{ panel: sidePanel, attention: crewNeeds }] : [])
  ]
  const visiblePanel = split && activePanel === 'changes' ? 'output' : activePanel
  const browser = useBrowserPane(task.id)
  const toggleBrowser = (): void => browser.setShown((shown) => !shown)
  const togglePane = (): void => {
    const next = !paneHidden
    setPaneHidden(next)
    writePreference(CHANGES_PANE_KEY, next ? 'hidden' : 'shown')
    if (!next && activePanel === 'changes') setActivePanel('output')
  }

  const changesVisible = split || activePanel === 'changes'
  const [changesOpened, setChangesOpened] = useState(false)
  const diffLoaded = Boolean(diff)
  useEffect(() => {
    if (changesOpened || !diffLoaded) return
    void loadDiffRenderer().catch(() => {})
    let cancelIdle = (): void => {}
    const timer = window.setTimeout(() => {
      cancelIdle = whenIdle(() => setChangesOpened(true), changesVisible ? 150 : 1000)
    }, changesVisible ? 0 : DIFF_MOUNT_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      cancelIdle()
    }
  }, [changesOpened, changesVisible, diffLoaded])

  const changesSection = (
    <ChangesPanel task={task} hidden={!split && activePanel !== 'changes'} diff={diff} diffError={diffError} opened={changesOpened}
      comments={comments} draft={draft} onDraftChange={setDraft} deliveryLabels={DELIVERY_LABEL} />
  )

  const session = isSessionTask(task)
  const overviewFits = useWideLayout(rootRef, OVERVIEW_DOCK_PX)
  const [overviewHidden, setOverviewHidden] = useState(() => readPreference(OVERVIEW_KEY) === 'hidden')
  const reviewBeside = Boolean(reviewed) && overviewFits
  const canDockOverview = session && overviewFits && !reviewed && !openPanel && !browser.shown
  const showOverview = canDockOverview && !overviewHidden
  const hideOverview = (hidden: boolean): void => {
    setOverviewHidden(hidden)
    setOverviewOpen(false)
    writePreference(OVERVIEW_KEY, hidden ? 'hidden' : 'shown')
  }
  const [overviewOpen, setOverviewOpen] = useState(false)
  const overlayOverview = session && !showOverview && overviewOpen
  const closeOverview = useCallback(() => setOverviewOpen(false), [])
  useEscape(overlayOverview, closeOverview)
  const showComposer = !isTaskSettled(task)
  const composerProps = {
    task, notes: pending,
    onRemoveNote: (id: string) => void removeComment(task.id, id),
    onSent: () => void loadComments(task.id)
  }
  const floating = showComposer && !browser.shown && !task.parentTaskId
  const composerRef = useRef<HTMLDivElement>(null)
  const [composerHeight, setComposerHeight] = useState(0)
  useLayoutEffect(() => {
    const element = composerRef.current
    if (!floating || !element) return
    const measure = (): void => setComposerHeight(element.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [floating])

  return (
    <div ref={rootRef} className="relative flex h-full min-w-0 min-h-0">
      <div className="@container tile relative flex min-h-0 min-w-0 flex-1 flex-col">
      {pullRequestTaskId === task.id && (
        <OpenPullRequestModal key={task.id} task={task} onClose={() => setPullRequestTaskId(null)} />
      )}
      <TaskHeader
        task={task}
        projectName={project?.name ?? 'No project'}
        workspaceName={workspaceName}
        status={shipping ? (shipTarget ? `Shipping to ${shipTarget}` : 'Shipping')
          : presentation ? `${presentation.label}: ${presentation.issue.title}`
          : task.deliveryStatus === 'merge_conflict' ? `Resolving conflicts with ${task.mergeConflict?.targetBranch ?? 'the target branch'}`
          : openPullRequest && worktree ? (
            <span className="flex items-center gap-1.5 text-ok">
              <Icon icon="p-pr" size={14} aria-hidden="true" />
              Open PR
            </span>
          ) : worktree && !done && !task.factoryRun && DELIVERY_LABEL[task.deliveryStatus] !== DELIVERY_LABEL.working
            ? <span className={task.deliveryStatus === 'reviewable' ? undefined : deliveryTone(task.deliveryStatus)}>{DELIVERY_LABEL[task.deliveryStatus]}</span>
          : undefined}
        actions={reviewable ? <>
          {!approved && <ShipChecks task={task} />}
          <ShipButton
            task={task}
            disabled={!diff || sending || compactBusy}
            onOpenPullRequest={worktree && !approved ? () => setPullRequestTaskId(task.id) : undefined}
          />
        </> : undefined}
        tabs={<TaskTabs task={task} tabs={tabs} selected={visiblePanel} onSelect={(panel) => { setActivePanel(panel); if (!reviewBeside) closeReview() }} />}
        tools={<>
          {wide && showsDiff && <HeaderToggle icon="columns-2" label={split ? 'Hide changes' : 'Changes beside output'} pressed={split} onClick={togglePane} />}
          {session && !showOverview && <SessionRunsButton sessionId={task.id} open={overviewOpen} onToggle={() => canDockOverview ? hideOverview(false) : setOverviewOpen((open) => !open)} />}
          <TaskPorts taskId={task.id}
            onOpenBrowser={window.anvil.browser.navigate ? (url) => {
              browser.setShown(true)
              void window.anvil.browser.navigate?.({ taskId: task.id, action: 'open', url }).catch((error: unknown) => console.warn('Could not open the task browser:', error))
            } : undefined} />
          {browser.available && (browser.shown || browser.state.open) && <HeaderToggle icon={FEATURE_ICON.browser} label={browser.shown ? 'Hide browser' : 'Show browser'}
            pressed={browser.shown} badge={browser.state.open} onClick={toggleBrowser} />}
        </>}
        browser={browser.available ? { shown: browser.shown, onToggle: toggleBrowser } : undefined}
        context={<ContextButton task={task} compaction={compaction} open={openPanel === 'context'} onToggle={() => togglePanel('context')} />}
        details={{ open: openPanel === 'details', plan, onToggle: () => togglePanel('details') }}
      />

      {(task.error || task.deliveryError) && !(task.error || task.deliveryError)?.startsWith('Budget paused') &&
        <Notice tone={task.deliveryError?.startsWith('Waiting') ? 'warn' : 'danger'}>{task.error || task.deliveryError}</Notice>}
      {(task.budget || (task.error || task.deliveryError)?.startsWith('Budget paused')) && <BudgetPause task={task} />}
      {task.contextCompactionError && <Notice>{task.contextCompactionError}</Notice>}
      {reviewable && commentError && <Notice>{commentError}</Notice>}
      {session && !canDockOverview && <CurrentSessionRuns sessionId={task.id} onShowAll={() => setOverviewOpen(true)} />}
      {task.origin && <ConversationSource task={task} />}

      <div className="relative flex flex-1 min-h-0 min-w-0">
      <div className="flex flex-1 min-h-0 min-w-0 flex-col">
      <div className="relative flex flex-1 min-h-0 min-w-0 flex-col">
      <div className="relative flex flex-1 min-h-0 min-w-0" style={floating && (visiblePanel !== 'output' || reviewed && !reviewBeside) ? { paddingBottom: composerHeight } : undefined}>
        {hasIssues && !crewTask && <TaskIssues taskId={task.id} title={taskName(task)} active={visiblePanel === 'issues'} />}
        {crewTask && <CrewPanel task={task} presentation={presentation} snapshot={crew.snapshot} error={crew.error} active={visiblePanel === 'crew'}
          onOpenChanges={showsDiff && !split ? openChanges : undefined} />}

        {!split && changesSection}

        <ChatBrowser.Provider value={{ taskId: task.id, show: () => browser.setShown(true) }}>
          <TaskOutput key={task.id} task={task} visible={visiblePanel === 'output' && (!reviewed || reviewBeside)} presentation={presentation} onOpenChanges={openChanges} onOpenRequest={openRequest}
            crew={outputCrew} plan={plan} bottomInset={floating ? composerHeight : 0} />
        </ChatBrowser.Provider>

        {reviewed && !reviewBeside && <SessionReviewPane key={reviewed.id} task={reviewed} deliveryLabels={DELIVERY_LABEL} className="flex-1" onClose={closeReview} />}

        {browser.shown && <BrowserPane state={browser.state} visible onClose={() => browser.setShown(false)}
          hint="The agent shares this browser through anvil_browser." />}
      </div>

      {showComposer ? <div ref={composerRef} className={cn('pointer-events-none z-20',
        floating ? 'absolute inset-x-0 bottom-0' : 'relative shrink-0 pt-3')}>
        {session
          ? <SessionComposer key={`composer-${task.id}`} {...composerProps} requested={requested} reviewing={reviewed?.id} onReview={(id) => { setReviewId(id); if (id) setActivePanel('output') }} />
          : <TaskSteeringComposer key={`composer-${task.id}`} {...composerProps} workers={crewTask ? crew.snapshot?.workers : undefined} />}
      </div> : <ArchivedNotice key={task.id} taskId={task.id} session={session} />}
      </div>
      </div>
      {showOverview && <SessionOverview task={task} docked onClose={() => hideOverview(true)} />}
      {overlayOverview && <>
        <div aria-hidden="true" className="absolute inset-0 z-[25] bg-black/35" onClick={closeOverview} />
        <SessionOverview task={task} docked={false} onClose={closeOverview} />
      </>}
      {openPanel && !panelDocked && <div aria-hidden="true" className="absolute inset-0 z-[25] bg-black/35" onClick={closePanel} />}
      {openPanel === 'details' && <TaskDetails task={task} projectName={project?.name ?? 'No project'} snapshot={snapshot} docked={panelDocked} onClose={closePanel}
        onOpenChanges={showsDiff ? () => { if (!split) setActivePanel('changes'); if (!panelDocked) closePanel() } : undefined} />}
      {openPanel === 'context' && <ContextPanel key={task.id} task={task} compaction={compaction} docked={panelDocked} onClose={closePanel} />}
      </div>
      </div>
      {reviewed && reviewBeside && <>
        <ResizeHandle containerRef={rootRef} width={paneWidth} onResize={(width) => {
          setPaneWidth(width)
          writePreference(CHANGES_WIDTH_KEY, String(Math.round(width)))
        }} />
        <SessionReviewPane key={reviewed.id} task={reviewed} deliveryLabels={DELIVERY_LABEL} className="tile shrink-0" onClose={closeReview}
          style={{ width: paneWidth ? `${paneWidth}px` : '50%', maxWidth: 'calc(100% - 360px)', minWidth: 360 }} />
      </>}
      {split && <>
        <ResizeHandle containerRef={rootRef} width={paneWidth} onResize={(width) => {
          setPaneWidth(width)
          writePreference(CHANGES_WIDTH_KEY, String(Math.round(width)))
        }} />
        <aside aria-label="Changes pane" className="flex tile min-h-0 min-w-0 shrink-0 flex-col"
          style={{ width: paneWidth ? `${paneWidth}px` : '50%', maxWidth: 'calc(100% - 360px)', minWidth: 360 }}>
          {changesSection}
        </aside>
      </>}
    </div>
  )
})
