import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { BudgetPause } from './RunBudget'
import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { JSX, ReactNode, RefObject } from 'react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../icons'
import { useStore, type TaskPanel } from '../state/store'
import { btn, cn, toolbar, deliveryTone, ISSUE_STATUS } from '../ui'
import { OpenPullRequestModal } from './OpenPullRequestModal'
import { SessionRunsButton } from './SessionRunCard'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { TaskSteeringComposer } from './TaskSteeringComposer'
import { TaskHeader } from './TaskHeader'
import { ConversationBranch, ConversationSource } from './ConversationBranch'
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
import { BrowserPane, BrowserToggle, useBrowserPane } from './TaskBrowser'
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
const CHANGES_PANE_KEY = 'anvil.changesPane'
const CHANGES_WIDTH_KEY = 'anvil.changesPaneWidth'

function readPreference(key: string): string | null {
  try { return window.localStorage.getItem(key) } catch { return null }
}

function writePreference(key: string, value: string): void {
  try { window.localStorage.setItem(key, value) } catch {}
}

const DETAILS_DOCK_QUERY = '(min-width: 1240px)'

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

function useWideLayout(ref: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => setWide(element.getBoundingClientRect().width >= WIDE_LAYOUT_PX)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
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

function ArchivedSession({ taskId }: { taskId: string }): JSX.Element {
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
        This session is archived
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
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsDocked = useMediaQuery(DETAILS_DOCK_QUERY)
  const toggleDetails = useCallback(() => setDetailsOpen((open) => !open), [])
  const closeDetails = useCallback(() => setDetailsOpen(false), [])
  useEffect(() => setDetailsOpen(false), [task.id])
  useEscape(detailsOpen, closeDetails)

  const rootRef = useRef<HTMLDivElement>(null)
  const wide = useWideLayout(rootRef)
  const [paneHidden, setPaneHidden] = useState(() => readPreference(CHANGES_PANE_KEY) !== 'shown')
  const [paneWidth, setPaneWidth] = useState(() => Number(readPreference(CHANGES_WIDTH_KEY)) || 0)
  const split = wide && showsDiff && !paneHidden
  const sidePanel: TaskPanel | null = crewTask ? 'crew' : hasIssues ? 'issues' : null
  const panels: readonly TaskPanel[] = split
    ? sidePanel ? ['output', sidePanel] : ['output']
    : sidePanel ? ['output', 'changes', sidePanel] : ['output', 'changes']
  const visiblePanel = split && activePanel === 'changes' ? 'output' : activePanel
  const browser = useBrowserPane(task.id)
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
  const showOverview = session && wide && !detailsOpen && !browser.shown
  const [overviewOpen, setOverviewOpen] = useState(false)
  const overlayOverview = session && !showOverview && overviewOpen
  const closeOverview = useCallback(() => setOverviewOpen(false), [])
  useEscape(overlayOverview, closeOverview)
  const showComposer = !isTaskSettled(task)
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
        status={shipping ? (
          <span className="font-medium text-run">{shipTarget ? `Shipping to ${shipTarget}` : 'Shipping'}</span>
        ) : presentation ? (
          <span className={ISSUE_STATUS[presentation.status].tone}>{presentation.label}: {presentation.issue.title}</span>
        ) : task.deliveryStatus === 'merge_conflict' ? (
          <span className={cn('font-medium', deliveryTone(task.deliveryStatus))}>Resolving conflicts with {task.mergeConflict?.targetBranch ?? 'the target branch'}</span>
        ) : worktree && !done && (!task.factoryRun || openPullRequest) ? (
          <span className={cn('flex items-center gap-1.5', openPullRequest ? 'text-ok' : deliveryTone(task.deliveryStatus))}>
            {openPullRequest && <Icon icon="p-pr" size={14} aria-hidden="true" />}
            {openPullRequest ? 'Open PR' : DELIVERY_LABEL[task.deliveryStatus]}
          </span>
        ) : undefined}
        actions={reviewable ? <>
          {!approved && <ShipChecks task={task} />}
          <ShipButton
            task={task}
            disabled={!diff || sending || compactBusy}
            onOpenPullRequest={worktree && !approved ? () => setPullRequestTaskId(task.id) : undefined}
          />
        </> : undefined}
        details={{ open: detailsOpen, plan, onToggle: toggleDetails }}
      />

      {(task.error || task.deliveryError) && !(task.error || task.deliveryError)?.startsWith('Budget paused') &&
        <Notice tone={task.deliveryError?.startsWith('Waiting') ? 'warn' : 'danger'}>{task.error || task.deliveryError}</Notice>}
      {(task.budget || (task.error || task.deliveryError)?.startsWith('Budget paused')) && <BudgetPause task={task} />}
      {task.contextCompactionError && <Notice>{task.contextCompactionError}</Notice>}
      {reviewable && commentError && <Notice>{commentError}</Notice>}
      {task.origin && <ConversationSource task={task} />}

      <div className="relative flex flex-1 min-h-0 min-w-0">
      <div className="flex flex-1 min-h-0 min-w-0 flex-col">
      <div className="flex min-w-0 shrink-0 items-center gap-1 border-b border-line px-3 pb-2 @max-[760px]:gap-0 @max-[760px]:px-2" role="tablist" aria-label="Task panels">
        {panels.map((panel) => {
          const selected = visiblePanel === panel
          return (
            <button
              key={panel}
              role="tab"
              id={`task-tab-${panel}`}
              aria-controls={`task-panel-${panel}`}
              aria-selected={selected}
              className={cn(
                'relative flex min-w-0 items-center gap-1.5 rounded-ui-md px-2.5 py-1.5 text-[13px] font-medium focus-visible:outline focus-visible:outline-accent @max-[760px]:flex-1 @max-[760px]:justify-center @max-[760px]:gap-1 @max-[760px]:px-1',
                selected ? 'bg-hover text-fg' : 'text-dim hover:bg-raised hover:text-fg'
              )}
              onClick={() => setActivePanel(panel)}
            >
              {panel === 'output' && 'Output'}
              {panel === 'issues' && 'Issues'}
              {panel === 'crew' && <>
                Crew{' '}
                {crewNeeds > 0 && <span className="font-mono text-[11px] font-normal tabular-nums text-warn">{crewNeeds}</span>}
              </>}
              {panel === 'changes' && <>
                Changes{' '}
                <span className="font-mono text-[11px] font-normal tabular-nums text-dim">{showsDiff && !diff ? 'Loading…' : task.filesChanged}</span>
                {(!showsDiff || diff) && task.filesChanged > 0 && <>{' '}<span className="font-mono text-[11px] font-normal tabular-nums">
                  <span className="text-ok">+{task.additions}</span> <span className="text-danger">−{task.deletions}</span>
                </span></>}
              </>}
            </button>
          )
        })}
        {wide && showsDiff && <button
          type="button"
          className={cn(toolbar.toggle, 'ml-auto self-center')}
          aria-pressed={split}
          title={split ? 'Show changes as a tab' : 'Show changes beside the output'}
          onClick={togglePane}
        >
          <Icon icon="p-diff" size={14} aria-hidden="true" />
          {split ? 'Hide changes' : 'Changes beside output'}
        </button>}
        <div className={cn('flex items-center gap-1.5 self-center', !(wide && showsDiff) && 'ml-auto')}>
          {session && !showOverview && <SessionRunsButton sessionId={task.id} open={overviewOpen} onToggle={() => setOverviewOpen((open) => !open)} />}
          <ConversationBranch task={task} />
          <TaskPorts taskId={task.id}
            onOpenBrowser={window.anvil.browser.navigate ? (url) => {
              browser.setShown(true)
              void window.anvil.browser.navigate?.({ taskId: task.id, action: 'open', url }).catch((error: unknown) => console.warn('Could not open the task browser:', error))
            } : undefined} />
          {browser.available && <BrowserToggle shown={browser.shown} open={browser.state.open}
            onToggle={() => browser.setShown((value) => !value)} />}
        </div>
      </div>

      <div className="relative flex flex-1 min-h-0 min-w-0 flex-col">
      <div className="relative flex flex-1 min-h-0 min-w-0" style={floating && visiblePanel !== 'output' ? { paddingBottom: composerHeight } : undefined}>
        {hasIssues && !crewTask && <TaskIssues taskId={task.id} title={taskName(task)} active={visiblePanel === 'issues'} />}
        {crewTask && <CrewPanel task={task} presentation={presentation} snapshot={crew.snapshot} error={crew.error} active={visiblePanel === 'crew'}
          onOpenChanges={showsDiff && !split ? openChanges : undefined} />}

        {!split && changesSection}

        <ChatBrowser.Provider value={{ taskId: task.id, show: () => browser.setShown(true) }}>
          <TaskOutput key={task.id} task={task} visible={visiblePanel === 'output'} presentation={presentation} onOpenChanges={openChanges}
            crew={outputCrew} plan={plan} bottomInset={floating ? composerHeight : 0} />
        </ChatBrowser.Provider>

        {browser.shown && <BrowserPane state={browser.state} visible onClose={() => browser.setShown(false)}
          hint="The agent shares this browser through anvil_browser." />}
      </div>

      {showComposer ? <div ref={composerRef} className={cn('pointer-events-none z-20',
        floating ? 'absolute inset-x-0 bottom-0' : 'relative shrink-0 pt-3')}>
        <TaskSteeringComposer
          key={`composer-${task.id}`}
          task={task}
          workers={crewTask ? crew.snapshot?.workers : undefined}
          notes={pending}
          onRemoveNote={(id) => void removeComment(task.id, id)}
          onSent={() => void loadComments(task.id)}
          contextControl={{
            compactVisible: Boolean(supportsCompaction && task.sessionId),
            busy: compactBusy,
            disabled: task.status === 'running' || compactBusy || task.deliveryStatus === 'finalizing',
            error: compactError,
            contextUsed: task.contextUsed,
            contextSize: task.contextSize,
            warningThreshold: settings?.contextCompactionThreshold,
            danger: Boolean(task.contextCompactionError || /context[._ ]window|context window|context length/i.test(task.error ?? '')),
            onCompact: () => void compact()
          }}
        />
      </div> : <ArchivedSession key={task.id} taskId={task.id} />}
      </div>
      </div>
      {showOverview && <SessionOverview task={task} />}
      {overlayOverview && <>
        <div aria-hidden="true" className="absolute inset-0 z-[25] bg-black/35" onClick={closeOverview} />
        <SessionOverview task={task} onClose={closeOverview} />
      </>}
      {detailsOpen && !detailsDocked && <div aria-hidden="true" className="absolute inset-0 z-[25] bg-black/35" onClick={closeDetails} />}
      {detailsOpen && <TaskDetails task={task} snapshot={snapshot} docked={detailsDocked} onClose={closeDetails}
        onOpenChanges={showsDiff ? () => { if (!split) setActivePanel('changes'); if (!detailsDocked) closeDetails() } : undefined} />}
      </div>
      </div>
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
