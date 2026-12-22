import type { JSX, ReactNode } from 'react'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DiffLineAnnotation } from '@pierre/diffs/react'
import type { DiffThemes } from '@anvil/protocol/diff-themes'
import { DEFAULT_DIFF_THEMES } from '@anvil/protocol/diff-themes'
import type { DeliveryStatus, Task, TaskComment, TaskDiff } from '@anvil/protocol/types'
import { hasPartialTaskDiff } from '@anvil/protocol/task-checkout'
import { Icon } from '../../icons'
import { useTheme } from '../../state/theme'
import { useStore } from '../../state/store'
import { btn, cn, field } from '../../ui'
import { MessageMarkdown } from '../MessageMarkdown'
import { useReviewRange } from './ReviewRange'
import { fileFingerprint, unviewedTarget } from './review-state'
import { ChangeKindMarker, ChangesFileList, FilePath, LineStats, ReviewProgress, ViewedCheckbox, type ChangedFile } from './ChangesFileList'
import { ChangesEmptyState, FailureNote, LiveIndicator } from './ChangesEmptyState'
import { changesEmptyState, childTasksWithChanges, fileChangeKind, fileLineStats, jumpToFile, loadViewed, patchKey, reviewProgress, saveViewed, withMember } from './review-state'

type NoteMetadata = { comment: TaskComment; draft?: undefined } | { comment?: undefined; draft: CommentDraft }

export interface CommentDraft {
  file: string
  side: TaskComment['side']
  lineNumber: number
}

interface PatchFilesProps {
  task: Task
  comparing: boolean
  patch: string
  comments: TaskComment[]
  draft: CommentDraft | null
  themes: DiffThemes
  note?: ReactNode
  trailing?: ReactNode
  onSelectLine: (draft: CommentDraft | null) => void
  onSubmit: (draft: CommentDraft, body: string) => void
  onRemove: (id: string) => void
}

const NOTE_CARD = 'px-3 py-2.5 my-1.5 rounded-ui-lg bg-raised border'

export const DIFF_SURFACE_CSS = `:host {
  --diffs-dark-bg: var(--color-canvas, #0f1115);
  --diffs-light-bg: var(--color-canvas, #ffffff);
  --diffs-addition-color-override: var(--color-ok, #5fd38a);
  --diffs-deletion-color-override: var(--color-danger, #ff5f5f);
  --diffs-bg-addition-override: color-mix(in srgb, var(--color-ok, #5fd38a) var(--diff-tint, 55%), var(--color-canvas, #0f1115));
  --diffs-bg-deletion-override: color-mix(in srgb, var(--color-danger, #ff5f5f) var(--diff-tint, 55%), var(--color-canvas, #0f1115));
  --diffs-fg-number-override: var(--color-faint, #626974);
  --diffs-bg-separator-override: var(--color-raised, #121418);
  --diffs-bg-buffer-override: var(--color-raised, #121418);
}`

export const loadDiffRenderer = () => Promise.all([
  import('@pierre/diffs/react'),
  import('@pierre/diffs')
])
const DIFF_FILES_FIRST_BATCH = 6
const NO_ANNOTATIONS: DiffLineAnnotation<NoteMetadata>[] = []
const NO_COMMENTS: TaskComment[] = []
const DIFF_FILES_BATCH = 4

export function whenIdle(callback: () => void, timeout: number): () => void {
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
    file, summary, viewed, collapsed, flashing, pendingRender, annotations, draft, themes,
    onToggleCollapsed, onMarkViewed, onSelectLine, onSubmit, onRemove
  }: {
    file: ParsedFile
    summary: ChangedFile
    viewed: boolean
    collapsed: boolean
    flashing: boolean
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
    const appTheme = useTheme((state) => state.theme)
    const options = useMemo(() => ({
      theme: themes,
      themeType: appTheme,
      unsafeCSS: DIFF_SURFACE_CSS,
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
    }), [name, onSelectLine, themes, appTheme])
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
      <section aria-label={name} data-diff-file={name} className="overflow-clip rounded-ui-md border border-line">
        <div className={cn(
          'sticky top-0 z-10 flex h-9 items-center gap-2.5 border-b border-line bg-raised pr-4 pl-3 text-xs',
          flashing && 'diff-file-flash'
        )}>
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={name}
            title={collapsed ? 'Expand file' : 'Collapse file'}
            className="flex min-w-0 flex-1 items-center gap-2 text-left text-[12.5px] focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => onToggleCollapsed(name)}
          >
            <Icon icon="p-chev" size={14} aria-hidden="true"
              className={cn('shrink-0 text-dim transition-transform duration-150 motion-reduce:transition-none', !collapsed && 'rotate-90')} />
            <ChangeKindMarker kind={summary.kind} />
            <FilePath name={name} dimmed={viewed} className="flex-1" />
          </button>
          <LineStats additions={summary.additions} deletions={summary.deletions} />
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-dim hover:text-fg">
            <ViewedCheckbox checked={viewed} onChange={(checked) => onMarkViewed(name, checked)} />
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
      task,
      comparing,
      patch,
      comments,
      draft,
      themes,
      note,
      trailing,
      onSelectLine,
      onSubmit,
      onRemove
    }: PatchFilesProps): JSX.Element {
      const files = useMemo(
        () => parsePatchFiles(patch).flatMap((parsed) => parsed.files),
        [patch]
      )
      const summaries = useMemo(() => files.map((file): ChangedFile => ({
        name: file.name,
        kind: fileChangeKind(file),
        ...fileLineStats(file)
      })), [files])
      const totals = useMemo(() => summaries.reduce(
        (sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }),
        { additions: 0, deletions: 0 }
      ), [summaries])
      const storageKey = useMemo(() => patchKey(patch), [patch])
      const taskId = comparing ? `${task.id}:compare` : task.id
      const fingerprints = useMemo(() => new Map(files.map(file => [file.name, fileFingerprint(file)])), [files])
      const saved = comparing ? undefined : task.reviewState?.files
      const [saveError, setSaveError] = useState(false)
      const [onlyUnviewed, setOnlyUnviewed] = useState(false)
      const [viewed, setViewed] = useState<ReadonlySet<string>>(() => saved
        ? new Set(files.filter(file => saved[file.name] === fingerprints.get(file.name)).map(file => file.name))
        : loadViewed(taskId, storageKey))
      const pending = useRef(new Map<string, boolean>())
      const queue = useRef(Promise.resolve())
      useEffect(() => {
        if (!saved) return
        setViewed(previous => {
          const next = new Set(files.filter(file => pending.current.get(file.name) ?? (saved[file.name] === fingerprints.get(file.name))).map(file => file.name))
          return next.size === previous.size && [...next].every(name => previous.has(name)) ? previous : next
        })
      }, [saved, files, fingerprints])
      const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set(viewed))
      const [rendered, setRendered] = useState(DIFF_FILES_FIRST_BATCH)
      const [jump, setJump] = useState<{ name: string; at: number } | null>(null)
      const [flash, setFlash] = useState<{ name: string; at: number } | null>(null)
      const scrollerRef = useRef<HTMLDivElement>(null)
      const stateRef = useRef({ rendered, collapsed, viewed })
      stateRef.current = { rendered, collapsed, viewed }

      useEffect(() => {
        if (rendered >= files.length) return
        return whenIdle(() => setRendered((count) => count + DIFF_FILES_BATCH), 200)
      }, [files.length, rendered])

      useEffect(() => saveViewed(taskId, storageKey, viewed), [storageKey, taskId, viewed])

      useEffect(() => {
        if (!jump) return
        const scroller = scrollerRef.current
        const target = scroller
          ? [...scroller.querySelectorAll<HTMLElement>('[data-diff-file]')].find((element) => element.dataset.diffFile === jump.name)
          : undefined
        if (!scroller || !target) return
        const align = (): void => {
          scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        }
        align()
        const frame = window.requestAnimationFrame(align)
        setFlash(jump)
        return () => window.cancelAnimationFrame(frame)
      }, [jump])

      useEffect(() => {
        if (!flash) return
        const timer = window.setTimeout(() => setFlash((current) => current === flash ? null : current), 1100)
        return () => window.clearTimeout(timer)
      }, [flash])

      const progress = reviewProgress(files, viewed)
      const allCollapsed = files.length > 0 && files.every((file) => collapsed.has(file.name))

      const toggleCollapsed = useCallback((name: string): void => {
        setCollapsed((previous) => withMember(previous, name, !previous.has(name)))
      }, [])

      const markViewed = useCallback((name: string, checked: boolean): void => {
        const next = withMember(stateRef.current.viewed, name, checked)
        stateRef.current.viewed = next
        setViewed(next)
        setCollapsed((previous) => withMember(previous, name, checked))
        if (comparing) return
        pending.current.set(name, checked)
        const completedHead = next.size === files.length ? task.headCommit : undefined
        queue.current = queue.current.then(async () => {
          try {
            await window.anvil.tasks.reviewFile({ taskId, path: name, viewed: checked, fingerprint: fingerprints.get(name)!, completedHead })
          } catch {
            setSaveError(true)
          } finally {
            if (pending.current.get(name) === checked) pending.current.delete(name)
          }
        })
      }, [comparing, taskId, files.length, fingerprints, task.headCommit])

      const jumpTo = useCallback((name: string): void => {
        if (stateRef.current.viewed.has(name)) setOnlyUnviewed(false)
        const next = jumpToFile(files, name, stateRef.current)
        if (!next) return
        setRendered(next.rendered)
        setCollapsed(next.collapsed)
        setJump({ name, at: Date.now() })
      }, [files])

      const toggleAll = useCallback((): void => {
        setCollapsed(allCollapsed ? new Set() : new Set(files.map((file) => file.name)))
      }, [allCollapsed, files])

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

      if (files.length === 0) return <p className="flex items-center gap-2 p-5 text-sm text-dim"><Icon icon="p-inbox" size={16} aria-hidden="true" />No file changes in this range.</p>
      return (
        <div className="flex flex-1 flex-col min-h-0 min-w-0">
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-2 text-xs text-dim">
            <span className="flex items-center gap-2">
              <span className="font-medium text-fg">{files.length} file{files.length === 1 ? '' : 's'}</span>
              <LineStats additions={totals.additions} deletions={totals.deletions} />
            </span>
            <ReviewProgress viewed={progress.viewed} total={progress.total} />
            <div className="flex items-center gap-1">
              <button type="button" aria-pressed={onlyUnviewed} className={cn('h-7 rounded-ui-sm px-2 hover:bg-hover', onlyUnviewed ? 'bg-ember-950 text-accent' : 'text-soft')} onClick={() => setOnlyUnviewed(value => !value)}>Unviewed only</button>
              {([-1, 1] as const).map(direction => <button key={direction} type="button" disabled={progress.viewed === progress.total}
                className="size-7 rounded-ui-sm border border-line-strong text-sm text-soft hover:bg-hover disabled:opacity-40" aria-label={direction === 1 ? 'Next unviewed file' : 'Previous unviewed file'}
                title={direction === 1 ? 'Next unviewed file' : 'Previous unviewed file'} onClick={() => {
                  const target = unviewedTarget(files, viewed, jump?.name, direction)
                  if (target) jumpTo(target)
                }}>{direction === 1 ? '↓' : '↑'}</button>)}
            </div>
            {saveError && <span role="alert" className="text-warn">Review progress could not sync.</span>}
            {trailing}
            <button
              type="button"
              className="ml-auto flex h-7 items-center gap-1.5 rounded-ui-md border border-line-strong px-2.5 text-xs text-soft transition-colors duration-[120ms] hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              onClick={toggleAll}
            >
              <Icon icon={allCollapsed ? 'p-expand' : 'p-collapse'} size={14} aria-hidden="true" />
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col @min-[900px]/changes:flex-row">
            <ChangesFileList files={summaries} viewed={viewed} active={flash?.name ?? null} onJump={jumpTo} onMarkViewed={markViewed} />
            <div ref={scrollerRef} data-diff-scroller className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain [--diffs-font-size:13.5px] [--diffs-line-height:21px]">
              {note}
              <div className="flex flex-col gap-3 p-3">
              {onlyUnviewed && progress.total === progress.viewed && <p className="text-sm text-dim">All files viewed.</p>}
              {files.map((file, index) => onlyUnviewed && viewed.has(file.name) ? null : (
                <PatchFileSection
                  key={file.name}
                  file={file}
                  summary={summaries[index]}
                  viewed={viewed.has(file.name)}
                  collapsed={collapsed.has(file.name)}
                  flashing={flash?.name === file.name}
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
          </div>
        </div>
      )
    })
  }
})

function AgentNote({ text, cwd, final }: { text: string; cwd?: string; final: boolean }): JSX.Element {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)
  useLayoutEffect(() => {
    const element = bodyRef.current
    if (!element || expanded) return
    setClamped(element.scrollHeight > element.clientHeight + 1)
  }, [expanded, text])
  return (
    <div className="border-b border-line px-4 py-3">
      <div className="mb-1.5 flex items-center gap-1.5 text-xs text-dim">
        <Icon icon="p-assistant" size={14} aria-hidden="true" className="text-accent" />
        {final ? 'Agent summary' : 'Latest from agent'}
      </div>
      <div ref={bodyRef} className={cn('min-w-0 break-words text-[13.5px] leading-[21px] text-soft [overflow-wrap:anywhere] [&>*+*]:mt-2', !expanded && 'line-clamp-4')}>
        <MessageMarkdown text={text} cwd={cwd} />
      </div>
      {(clamped || expanded) && <button
        type="button"
        aria-expanded={expanded}
        className="mt-1 text-xs text-dim hover:text-fg"
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? 'Show less' : 'Show more'}
      </button>}
    </div>
  )
}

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
        className={cn(field.textarea, 'rounded-ui-md')}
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
        <button className={cn(btn.ghost, 'rounded-ui-md')} onClick={onCancel}>
          Cancel
        </button>
        <button className={cn(btn.primary, 'rounded-ui-md')} disabled={!body.trim()} onClick={() => onSubmit(body)}>
          Add comment
        </button>
      </div>
    </div>
  )
}

export interface ChangesPanelProps {
  task: Task
  hidden: boolean
  diff: TaskDiff | undefined
  diffError: string | undefined
  opened: boolean
  comments: TaskComment[] | undefined
  draft: CommentDraft | null
  onDraftChange: (draft: CommentDraft | null) => void
  deliveryLabels: Record<DeliveryStatus, string>
}

export function ChangesPanel({
  task, hidden, diff: entire, diffError: entireError, opened, comments, draft, onDraftChange, deliveryLabels
}: ChangesPanelProps): JSX.Element {
  const range = useReviewRange(task, !hidden && opened)
  const diff = range.comparing ? range.diff : entire
  const diffError = range.comparing ? range.error : entireError
  const loadTaskDiff = useStore((s) => s.loadTaskDiff)
  const addComment = useStore((s) => s.addComment)
  const removeComment = useStore((s) => s.removeComment)
  const themes = useStore((s) => s.settings?.diffThemes)
  const tasks = useStore((s) => s.tasks)
  const children = useMemo(() => childTasksWithChanges(task, tasks), [task, tasks])
  const hasChildren = useMemo(() => tasks.some((child) => child.parentTaskId === task.id), [task.id, tasks])
  const state = changesEmptyState(task, hasChildren ? [{ parentTaskId: task.id }] : [])
  const approved = task.deliveryStatus === 'approved'
  const reviewable = task.deliveryStatus === 'reviewable' || approved
  const canLoadPartial = state === 'failed' && hasPartialTaskDiff(task)
  const partial = state === 'failed' && (Boolean(entire) || canLoadPartial)
  const showsDiff = state === 'diff' || partial
  const previewing = !reviewable && showsDiff
  const readOnlyDiff = approved || previewing || range.comparing
  const taskId = task.id
  const pendingCount = useMemo(() => (comments ?? NO_COMMENTS).filter((comment) => comment.sentAt === null).length, [comments])
  const selectLine = useMemo(() => readOnlyDiff ? () => {} : onDraftChange, [onDraftChange, readOnlyDiff])
  const submitComment = useCallback((target: CommentDraft, body: string) => {
    void addComment({ taskId, ...target, body })
    onDraftChange(null)
  }, [addComment, onDraftChange, taskId])
  const removeTaskComment = useCallback((id: string) => void removeComment(taskId, id), [removeComment, taskId])
  const diffTrailing = useMemo(() => readOnlyDiff ? null : <span>{pendingCount
    ? `${pendingCount} note${pendingCount === 1 ? '' : 's'} waiting in the message box`
    : 'Select a line to leave a note for the agent'}</span>, [pendingCount, readOnlyDiff])

  useEffect(() => {
    if (canLoadPartial && !entire && !entireError) void loadTaskDiff(taskId)
  }, [canLoadPartial, entire, entireError, loadTaskDiff, taskId])

  const lastMessage = task.lastMessage?.trim()
  const agentNote = useMemo(() => lastMessage
    ? <AgentNote text={lastMessage} cwd={task.cwd} final={task.status !== 'running'} />
    : null, [lastMessage, task.cwd, task.status])

  return (
    <section id="task-panel-changes" aria-label="Code changes" className={cn('@container/changes flex flex-col min-h-0 min-w-0 flex-1', hidden && 'hidden')}>
      {showsDiff ? <>
        {range.toolbar}
        {partial && <FailureNote task={task} />}
        {(!diff || !opened) && !diffError && <LiveIndicator label="Loading changes" className="flex-1 justify-center p-6" />}
        {diffError && <div role="alert" className="p-5 text-sm text-danger">
          <p>{diffError}</p>
          {!range.comparing && <button className={cn(btn.ghost, 'mt-3 inline-flex items-center gap-1.5 rounded-ui-md')} onClick={() => void loadTaskDiff(task.id)}><Icon icon="p-retry" size={14} aria-hidden="true" />Retry</button>}
        </div>}
        {diff && opened && <Suspense fallback={<LiveIndicator label="Loading changes" className="flex-1 justify-center p-6" />}>
          <PatchFiles
            key={`${task.id}:${range.comparing}:${diff.patch}`}
            task={task}
            comparing={range.comparing}
            patch={diff.patch}
            comments={range.comparing ? NO_COMMENTS : comments ?? NO_COMMENTS}
            draft={range.comparing ? null : draft}
            themes={themes ?? DEFAULT_DIFF_THEMES}
            note={range.comparing ? null : agentNote}
            trailing={diffTrailing}
            onSelectLine={selectLine}
            onSubmit={submitComment}
            onRemove={removeTaskComment}
          />
        </Suspense>}
      </> : <ChangesEmptyState state={state} task={task} children={children} deliveryLabels={deliveryLabels} />}
    </section>
  )
}
