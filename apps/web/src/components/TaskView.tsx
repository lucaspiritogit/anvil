import { taskIssuePresentation } from '@anvil/protocol/task-issue-presentation'
import type { JSX, ReactNode, RefObject } from 'react'
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../icons'
import { formatCost, formatDuration, formatTokens, tokenBreakdown } from '../format'
import { useStore, type TaskPanel } from '../state/store'
import { useModelLabel } from '../state/agent-models'
import { btn, cn, toolbar, deliveryTone, dot, field, ISSUE_STATUS, statusTone } from '../ui'
import { AgentIcon } from './AgentIcon'
import { OpenPullRequestModal } from './OpenPullRequestModal'
import { CopyableText } from './CopyableText'
import { TaskSteeringComposer } from './TaskSteeringComposer'
import { TaskIssues } from './TaskIssues'
import { CrewPanel } from './CrewPanel'
import { crewIssues } from '@anvil/protocol/crews'
import { useCrew } from '../hooks/use-crew'
import { taskName } from '../task-name'
import { SessionTitle } from './SessionTitle'
import { useTaskIssues } from '../hooks/use-task-issues'
import { ChatBrowser } from './MessageMarkdown'
import { TaskOutput } from './TaskOutput'
import { useComposerScreenshots } from '../state/composer-screenshots'
import { BrowserPane, BrowserToggle, useBrowserPane } from './TaskBrowser'
import { TaskPorts } from './TaskPorts'
import { ShipButton } from './ShipButton'
import { useShipTarget } from '../state/ship-target'
import { ShipChecks } from './ShipChecks'
import { RiskFlags } from './RiskFlags'
import type { DiffLineAnnotation } from '@pierre/diffs/react'
import type { DiffThemes } from '@anvil/protocol/diff-themes'
import { DEFAULT_DIFF_THEMES } from '@anvil/protocol/diff-themes'
import { isTaskSettled } from '@anvil/protocol/task-settlement'
import type {
  DeliveryStatus,
  Task,
  TaskComment,
  TaskStatus
} from '@anvil/protocol/types'
import { hasRunningTaskDiff, isLocalTask } from '@anvil/protocol/task-checkout'

interface Props {
  task: Task
  initialPanel?: TaskPanel
}

/** Either a saved note or the line currently being written on. */
type NoteMetadata = { comment: TaskComment; draft?: undefined } | { comment?: undefined; draft: CommentDraft }

interface CommentDraft {
  file: string
  side: TaskComment['side']
  lineNumber: number
}

interface PatchFilesProps {
  patch: string
  comments: TaskComment[]
  draft: CommentDraft | null
  themes: DiffThemes
  trailing?: ReactNode
  onSelectLine: (draft: CommentDraft | null) => void
  onSubmit: (draft: CommentDraft, body: string) => void
  onRemove: (id: string) => void
}

/** The note and its composer share a card that hangs off a coloured spine. */
const NOTE_CARD = 'px-3 py-2.5 my-1.5 bg-raised border-l-2'
const EMPTY_PANEL = 'grid flex-1 place-content-center gap-2 p-6 text-center text-sm text-dim'

const loadDiffRenderer = () => Promise.all([
  import('@pierre/diffs/react'),
  import('@pierre/diffs')
])
const DIFF_MOUNT_DELAY_MS = 400
const DIFF_FILES_FIRST_BATCH = 6
const NO_ANNOTATIONS: DiffLineAnnotation<NoteMetadata>[] = []
const NO_COMMENTS: TaskComment[] = []
const DIFF_FILES_BATCH = 4

function whenIdle(callback: () => void, timeout: number): () => void {
  if (typeof window.requestIdleCallback !== 'function') {
    const timer = window.setTimeout(callback, 16)
    return () => window.clearTimeout(timer)
  }
  const idle = window.requestIdleCallback(callback, { timeout })
  return () => window.cancelIdleCallback(idle)
}

const PatchFiles = lazy(async () => {
  const [{ FileDiff }, { parsePatchFiles }] = await loadDiffRenderer()
  type ParsedFile = ReturnType<typeof parsePatchFiles>[number]['files'][number]

  const PatchFileSection = memo(function PatchFileSection({
    file, viewed, collapsed, pendingRender, annotations, draft, themes,
    onToggleCollapsed, onMarkViewed, onSelectLine, onSubmit, onRemove
  }: {
    file: ParsedFile
    viewed: boolean
    collapsed: boolean
    pendingRender: boolean
    annotations: DiffLineAnnotation<NoteMetadata>[]
    draft: CommentDraft | null
    themes: DiffThemes
    onToggleCollapsed: (name: string) => void
    onMarkViewed: (name: string, checked: boolean) => void
    onSelectLine: (draft: CommentDraft | null) => void
    onSubmit: (draft: CommentDraft, body: string) => void
    onRemove: (id: string) => void
  }): JSX.Element {
    const name = file.name
    const options = useMemo(() => ({
      theme: themes,
      themeType: 'system' as const,
      diffStyle: 'unified' as const,
      overflow: 'wrap' as const,
      disableFileHeader: true,
      enableLineSelection: true,
      onLineSelectionEnd(range: { side?: string; end: number } | null) {
        if (range === null) return
        onSelectLine({
          file: name,
          side: range.side === 'deletions' ? 'deletions' : 'additions',
          lineNumber: range.end
        })
      }
    }), [name, onSelectLine, themes])
    const selectedLines = useMemo(() => draft
      ? { start: draft.lineNumber, end: draft.lineNumber, side: draft.side }
      : null, [draft])
    const renderAnnotation = useCallback(({ metadata }: DiffLineAnnotation<NoteMetadata>) =>
      metadata.comment ? (
        <CommentNote comment={metadata.comment} onRemove={() => onRemove(metadata.comment.id)} />
      ) : (
        <CommentComposer onCancel={() => onSelectLine(null)} onSubmit={(body) => onSubmit(metadata.draft, body)} />
      ), [onRemove, onSelectLine, onSubmit])
    return (
      <section aria-label={name} data-diff-file={name} className="border-b border-line">
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-raised px-4 py-1.5 text-xs">
          <button
            type="button"
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand file' : 'Collapse file'}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-fg"
            onClick={() => onToggleCollapsed(name)}
          >
            <Icon icon="chevron-right" size={12} aria-hidden="true"
              className={cn('shrink-0 text-dim transition-transform duration-150', !collapsed && 'rotate-90')} />
            <span className={cn('min-w-0 truncate font-mono', viewed && 'text-dim')}>{name}</span>
          </button>
          <label className="flex shrink-0 items-center gap-1.5 text-dim hover:text-fg">
            <input
              type="checkbox"
              className="accent-accent"
              checked={viewed}
              onChange={(event) => onMarkViewed(name, event.target.checked)}
            />
            Viewed
          </label>
        </div>
        {!collapsed && pendingRender && <div aria-hidden="true" className="h-24" />}
        {!collapsed && !pendingRender && (
          <FileDiff
            fileDiff={file}
            disableWorkerPool
            lineAnnotations={annotations}
            selectedLines={selectedLines}
            renderAnnotation={renderAnnotation}
            options={options}
          />
        )}
      </section>
    )
  })

  return {
    default: memo(function PatchFiles({
      patch,
      comments,
      draft,
      themes,
      trailing,
      onSelectLine,
      onSubmit,
      onRemove
    }: PatchFilesProps): JSX.Element {
      const files = useMemo(
        () => parsePatchFiles(patch).flatMap((parsed) => parsed.files),
        [patch]
      )
      const [viewed, setViewed] = useState<Set<string>>(() => new Set())
      const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
      const [rendered, setRendered] = useState(DIFF_FILES_FIRST_BATCH)
      useEffect(() => {
        if (rendered >= files.length) return
        return whenIdle(() => setRendered((count) => count + DIFF_FILES_BATCH), 200)
      }, [files.length, rendered])
      const viewedCount = files.filter((file) => viewed.has(file.name)).length

      const toggleCollapsed = useCallback((name: string): void => {
        setCollapsed((previous) => {
          const next = new Set(previous)
          if (next.has(name)) next.delete(name)
          else next.add(name)
          return next
        })
      }, [])

      const markViewed = useCallback((name: string, checked: boolean): void => {
        setViewed((previous) => {
          const next = new Set(previous)
          if (checked) next.add(name)
          else next.delete(name)
          return next
        })
        setCollapsed((previous) => {
          const next = new Set(previous)
          if (checked) next.add(name)
          else next.delete(name)
          return next
        })
      }, [])

      const annotationsByFile = useMemo(() => {
        const byFile = new Map<string, DiffLineAnnotation<NoteMetadata>[]>()
        const add = (name: string, annotation: DiffLineAnnotation<NoteMetadata>): void => {
          const list = byFile.get(name)
          if (list) list.push(annotation)
          else byFile.set(name, [annotation])
        }
        for (const comment of comments) add(comment.file, { side: comment.side, lineNumber: comment.lineNumber, metadata: { comment } })
        if (draft) add(draft.file, { side: draft.side, lineNumber: draft.lineNumber, metadata: { draft } })
        return byFile
      }, [comments, draft])

      if (files.length === 0) return <p className="p-5 text-sm text-dim">No file changes in this range.</p>
      return (
        <div className="flex flex-1 flex-col min-h-0 min-w-0">
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 border-b border-line text-xs text-dim">
            {trailing}
            <span className="ml-auto tabular-nums">{viewedCount} of {files.length} viewed</span>
          </div>
          <div data-diff-scroller className="flex-1 min-h-0 overflow-auto overscroll-contain">
            {files.map((file, index) => (
              <PatchFileSection
                key={file.name}
                file={file}
                viewed={viewed.has(file.name)}
                collapsed={collapsed.has(file.name)}
                pendingRender={index >= rendered}
                annotations={annotationsByFile.get(file.name) ?? NO_ANNOTATIONS}
                draft={draft && draft.file === file.name ? draft : null}
                themes={themes}
                onToggleCollapsed={toggleCollapsed}
                onMarkViewed={markViewed}
                onSelectLine={onSelectLine}
                onSubmit={onSubmit}
                onRemove={onRemove}
              />
            ))}
          </div>
        </div>
      )
    })
  }
})

function CommentNote({
  comment,
  onRemove
}: {
  comment: TaskComment
  onRemove: () => void
}): JSX.Element {
  return (
    <div
      className={cn(
        NOTE_CARD,
        'flex gap-3 items-start justify-between',
        comment.sentAt === null ? 'border-l-accent' : 'border-l-dim opacity-70'
      )}
    >
      <p className="text-[13px] whitespace-pre-wrap">{comment.body}</p>
      {comment.sentAt === null ? (
        <button className={btn.text} onClick={onRemove}>
          Remove
        </button>
      ) : (
        <span className="flex-none text-[11px] text-dim">Sent</span>
      )}
    </div>
  )
}

function CommentComposer({
  onCancel,
  onSubmit
}: {
  onCancel: () => void
  onSubmit: (body: string) => void
}): JSX.Element {
  const [body, setBody] = useState('')
  return (
    <div className={cn(NOTE_CARD, 'border-l-warn')}>
      <textarea
        className={field.textarea}
        autoFocus
        rows={3}
        value={body}
        placeholder="Leave a note on this line…"
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel()
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && body.trim()) onSubmit(body)
        }}
      />
      <div className="flex gap-2 justify-end mt-2">
        <button className={btn.ghost} onClick={onCancel}>
          Cancel
        </button>
        <button className={btn.primary} disabled={!body.trim()} onClick={() => onSubmit(body)}>
          Add comment
        </button>
      </div>
    </div>
  )
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled'
}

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

function StatBlock({ label, value, detail }: {
  label: string
  value: ReactNode
  detail?: string
}): JSX.Element {
  return (
    <div className="flex items-baseline gap-x-1.5 whitespace-nowrap" title={detail}>
      <span className="text-dim">{label}</span>
      <span className="font-medium tabular-nums text-fg">{value}</span>
    </div>
  )
}

function useTaskClock(task: Task): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (task.workingStartedAt === undefined) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [task.id, task.workingStartedAt])
  return now
}

function ElapsedStat({ task }: { task: Task }): JSX.Element {
  const now = useTaskClock(task)
  return <StatBlock label="Elapsed" value={formatDuration(task, now)} />
}

function TaskDetails({ task, workspaceName, projectName, projectPath, mobile = false }: {
  task: Task
  workspaceName: string
  projectName: string
  projectPath?: string
  mobile?: boolean
}): JSX.Element {
  const modelLabel = useModelLabel(task.agentId, task.model)
  return (
    <div className={mobile ? 'grid gap-3 pt-2' : 'flex flex-wrap items-center justify-between gap-x-5 gap-y-1'}>
      <div className={mobile ? 'grid min-w-0 gap-2' : 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1'}>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate" title={workspaceName} aria-label="Task workspace">{workspaceName}</span>
          <span aria-hidden="true">/</span>
          <span className="truncate" title={projectPath}>{projectName}</span>
        </span>
        <span className={cn('flex items-center gap-1.5', mobile && 'min-w-0')}>
          <AgentIcon agentId={task.agentId} label={task.agentLabel} size={14} />
          <span className={mobile ? 'shrink-0' : undefined}>{task.agentLabel}</span>
          {modelLabel && <span className={mobile ? 'min-w-0 break-all' : '[overflow-wrap:anywhere]'} title={task.model}>· {modelLabel}</span>}
        </span>
        {task.branchName && (
          <span className="flex min-w-0 items-center gap-1.5">
            {task.baseBranch && <span className="min-w-0 truncate" title={task.baseBranch}>{task.baseBranch} ←</span>}
            <CopyableText label="branch name" value={task.branchName} />
          </span>
        )}
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">ID</span>
          <CopyableText label="task ID" value={task.id} />
        </span>
      </div>
      <div aria-label="Task statistics" role="group" className={mobile
        ? 'grid grid-cols-2 gap-x-3 gap-y-2 border-t border-line pt-2'
        : 'flex flex-wrap items-center gap-x-4 gap-y-1'}>
        <ElapsedStat task={task} />
        <StatBlock label="Tokens" detail={tokenBreakdown(task)} value={
          <span className="flex gap-x-1.5">
            <span>{formatTokens(task.inputTokens)} <span className="text-dim">in</span></span>
            <span className="text-dim">/</span>
            <span>{formatTokens(task.outputTokens)} <span className="text-dim">out</span></span>
          </span>
        } />
        <StatBlock label="Cached" value={formatTokens(task.cachedTokens)} detail={`${formatTokens(task.cachedTokens)} cached input`} />
        <StatBlock label="Cost" value={formatCost(task.costUsd)} />
      </div>
    </div>
  )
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
    className="w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-accent/40 focus-visible:bg-accent/60 focus-visible:outline-none"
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
  />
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
  const { snapshot } = useTaskIssues(task.id, worktree)
  const workspaceName = useStore((s) => s.workspaces.find((workspace) => workspace.id === task.workspaceId)?.name ?? task.workspaceId)
  const project = useStore((s) => s.projects.find((item) => item.id === task.projectId))
  const diff = useStore((s) => s.diffsByTask[task.id])
  const diffError = useStore((s) => s.diffErrorsByTask[task.id])
  const loadTaskDiff = useStore((s) => s.loadTaskDiff)

  const comments = useStore((s) => s.commentsByTask[task.id])
  const loadComments = useStore((s) => s.loadComments)
  const addComment = useStore((s) => s.addComment)
  const removeComment = useStore((s) => s.removeComment)
  const sending = useStore((s) => s.sendingComments === task.id)
  const commentError = useStore((s) => s.commentError)
  const [draft, setDraft] = useState<CommentDraft | null>(null)
  const settings = useStore((s) => s.settings)
  const supportsCompaction = useStore((s) => s.agents.find((agent) => agent.id === task.agentId)?.supportsCompaction)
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
  const finalDiffPending = task.status === 'running' || task.deliveryStatus === 'finalizing' || task.deliveryStatus === 'did_not_commit'
  const crewTask = Boolean(task.crewPattern)
  const [activePanel, setActivePanel] = useState<TaskPanel>(crewTask && initialPanel === 'issues' ? 'crew' : initialPanel)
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
  const taskId = task.id
  const readOnlyDiff = approved || previewing
  const selectLine = useMemo(() => readOnlyDiff ? () => {} : setDraft, [readOnlyDiff])
  const submitComment = useCallback((target: CommentDraft, body: string) => {
    void addComment({ taskId, ...target, body })
    setDraft(null)
  }, [addComment, taskId])
  const removeTaskComment = useCallback((id: string) => void removeComment(taskId, id), [removeComment, taskId])
  const diffTrailing = useMemo(() => readOnlyDiff ? null : <span>{pending.length
    ? `${pending.length} note${pending.length === 1 ? '' : 's'} waiting in the message box`
    : 'Select a line to leave a note for the agent'}</span>, [pending.length, readOnlyDiff])
  // Submission is visible immediately, even while the turn is still stopping.
  const presentation = useMemo(() => taskIssuePresentation(task, snapshot), [task, snapshot])

  const rootRef = useRef<HTMLDivElement>(null)
  const wide = useWideLayout(rootRef)
  const [paneHidden, setPaneHidden] = useState(() => readPreference(CHANGES_PANE_KEY) !== 'shown')
  const [paneWidth, setPaneWidth] = useState(() => Number(readPreference(CHANGES_WIDTH_KEY)) || 0)
  const split = wide && showsDiff && !paneHidden
  const sidePanel: TaskPanel | null = crewTask ? 'crew' : worktree ? 'issues' : null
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
    <section id="task-panel-changes" aria-label="Code changes" className={cn('flex flex-col min-h-0 min-w-0 flex-1', !split && activePanel !== 'changes' && 'hidden')}>
      {showsDiff ? <>
        {(!diff || !changesOpened) && !diffError && <p className="p-5 text-sm text-dim">Loading code changes…</p>}
        {diffError && <div role="alert" className="p-5 text-sm text-danger">
          <p>{diffError}</p>
          <button className={cn(btn.ghost, 'mt-3')} onClick={() => void loadTaskDiff(task.id)}>Retry</button>
        </div>}
        {diff && changesOpened && <Suspense fallback={<p className="p-5 text-sm text-dim">Loading diff renderer…</p>}>
          {!approved && !previewing && <RiskFlags patch={diff.patch} expectedFiles={task.expectedFiles} />}
          <PatchFiles
            key={diff.patch}
            patch={diff.patch}
            comments={comments ?? NO_COMMENTS}
            draft={draft}
            themes={settings?.diffThemes ?? DEFAULT_DIFF_THEMES}
            trailing={diffTrailing}
            onSelectLine={selectLine}
            onSubmit={submitComment}
            onRemove={removeTaskComment}
          />
        </Suspense>}
      </> : <div className={EMPTY_PANEL}>
        <p>{done ? 'Done' : finalDiffPending ? 'The agent is working on this task.' : DELIVERY_LABEL[task.deliveryStatus]}</p>
        <p className="text-xs">{done ? 'No code changes to ship.' : finalDiffPending ? 'The task diff will appear here when the agent finishes.' : 'There is no diff available to ship.'}</p>
      </div>}
    </section>
  )

  return (
    <div ref={rootRef} className="@container relative flex flex-col h-full min-w-0 min-h-0 overflow-hidden">
      {pullRequestTaskId === task.id && (
        <OpenPullRequestModal key={task.id} task={task} onClose={() => setPullRequestTaskId(null)} />
      )}
      <header className="shrink-0 px-5 pt-3 pb-2 @max-[760px]:px-4 @max-[760px]:pt-2">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 @max-[760px]:flex-col">
          <div className="flex min-w-0 flex-1 items-center gap-2 @max-[760px]:w-full @max-[760px]:flex-none">
            <h1 className="min-w-0 truncate font-mono text-[15px] font-semibold leading-snug tracking-[-0.01em]" title={taskName(task)}><SessionTitle key={task.id} task={task} /></h1>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 text-xs @max-[760px]:w-full @max-[760px]:min-w-0 @max-[760px]:justify-start">
            <span aria-label="Task status" className="flex min-w-0 flex-wrap items-center gap-2">
              {shipping ? <>
              <span className={dot('running')} />
              <span className="font-medium text-run">{shipTarget ? `Shipping to ${shipTarget}` : 'Shipping'}</span>
              </> : presentation ? <span className={ISSUE_STATUS[presentation.status].tone}>{presentation.label}: {presentation.issue.title}</span> : task.deliveryStatus === 'merge_conflict' ? <>
              <span className={dot('running')} />
              <span className={cn('font-medium', deliveryTone(task.deliveryStatus))}>Resolving conflicts with {task.mergeConflict?.targetBranch ?? 'the target branch'}</span>
              </> : <>
              <span className={dot(task.status)} />
              <span className={cn('font-medium', statusTone(task.status))}>{done ? 'Done' : STATUS_LABEL[task.status]}</span>
              {worktree && <><span className="text-dim">·</span>
              <span className={cn('flex items-center gap-1.5', openPullRequest ? 'text-ok' : deliveryTone(task.deliveryStatus))}>
                {openPullRequest && <Icon icon="git-branch" size={14} aria-hidden="true" />}
                {openPullRequest
                  ? 'Open PR'
                  : DELIVERY_LABEL[task.deliveryStatus]}
              </span></>}
              </>}
            </span>
            {reviewable && <span className="relative ml-2 flex flex-wrap items-center gap-2 @max-[760px]:ml-0">
              {!approved && <ShipChecks task={task} />}
              <ShipButton
                task={task}
                disabled={!diff || sending || compactBusy}
                onOpenPullRequest={worktree && !approved ? () => setPullRequestTaskId(task.id) : undefined}
              />
            </span>}
          </div>
        </div>
        <div className="mt-1.5 font-mono text-[11.5px] text-dim @max-[760px]:hidden">
          <TaskDetails task={task} workspaceName={workspaceName} projectName={project?.name ?? 'No project'} projectPath={project?.path} />
        </div>
        <details className="group mt-1.5 hidden text-[11.5px] text-dim @max-[760px]:block">
          <summary className="flex w-fit cursor-pointer select-none list-none items-center gap-1 py-1 font-medium text-dim hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
            Details
            <Icon icon="chevron-down" size={14} className="transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <TaskDetails task={task} workspaceName={workspaceName} projectName={project?.name ?? 'No project'} projectPath={project?.path} mobile />
        </details>
      </header>

      {(task.error || task.deliveryError) && <Notice>{task.error || task.deliveryError}</Notice>}
      {task.contextCompactionError && <Notice>{task.contextCompactionError}</Notice>}
      {reviewable && commentError && <Notice>{commentError}</Notice>}

      <div className="flex flex-1 min-h-0 min-w-0">
      <div className="flex flex-1 min-h-0 min-w-0 flex-col">
      <div className="flex min-w-0 shrink-0 items-stretch gap-1 border-b border-line pl-2 pr-5 @max-[760px]:gap-0 @max-[760px]:px-2" role="tablist" aria-label="Task panels">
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
                'relative flex min-w-0 items-center gap-1.5 px-3 py-2.5 text-[13px] font-medium focus-visible:outline focus-visible:outline-accent @max-[760px]:flex-1 @max-[760px]:justify-center @max-[760px]:gap-1 @max-[760px]:px-1',
                selected ? 'text-fg' : 'text-dim hover:text-fg'
              )}
              onClick={() => setActivePanel(panel)}
            >
              {selected && <span aria-hidden="true" className="absolute inset-x-0 -bottom-px h-0.5 bg-accent" />}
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
          <Icon icon={split ? 'arrow-right-to-line' : 'arrow-left-to-line'} size={13} aria-hidden="true" />
          {split ? 'Hide changes' : 'Changes beside output'}
        </button>}
        <div className={cn('flex items-center gap-1.5 self-center', !(wide && showsDiff) && 'ml-auto')}>
          <TaskPorts taskId={task.id}
            onOpenBrowser={window.anvil.browser.navigate ? (url) => {
              browser.setShown(true)
              void window.anvil.browser.navigate?.({ taskId: task.id, action: 'open', url }).catch((error: unknown) => console.warn('Could not open the task browser:', error))
            } : undefined} />
          {browser.available && <BrowserToggle shown={browser.shown} open={browser.state.open}
            onToggle={() => browser.setShown((value) => !value)} />}
        </div>
      </div>

      <div className="relative flex flex-1 min-h-0 min-w-0">
        {worktree && !crewTask && <TaskIssues taskId={task.id} title={taskName(task)} active={visiblePanel === 'issues'} />}
        {crewTask && <CrewPanel task={task} presentation={presentation} snapshot={crew.snapshot} error={crew.error} active={visiblePanel === 'crew'}
          onOpenChanges={showsDiff && !split ? openChanges : undefined} />}

        {!split && changesSection}

        <ChatBrowser.Provider value={{ taskId: task.id, show: () => browser.setShown(true) }}>
          <TaskOutput key={task.id} task={task} visible={visiblePanel === 'output'} presentation={presentation} onOpenChanges={openChanges}
            crew={outputCrew} />
        </ChatBrowser.Provider>

        {browser.shown && <BrowserPane state={browser.state} visible onClose={() => browser.setShown(false)}
          hint="The agent shares this browser through anvil_browser." />}
      </div>

      {isTaskSettled(task) ? <ArchivedSession key={task.id} taskId={task.id} /> : <TaskSteeringComposer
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
      />}
      </div>
      {split && <>
        <ResizeHandle containerRef={rootRef} width={paneWidth} onResize={(width) => {
          setPaneWidth(width)
          writePreference(CHANGES_WIDTH_KEY, String(Math.round(width)))
        }} />
        <aside aria-label="Changes pane" className="flex min-h-0 min-w-0 shrink-0 flex-col border-l border-line"
          style={{ width: paneWidth ? `${paneWidth}px` : '50%', maxWidth: 'calc(100% - 360px)', minWidth: 360 }}>
          {changesSection}
        </aside>
      </>}
      </div>
    </div>
  )
})
