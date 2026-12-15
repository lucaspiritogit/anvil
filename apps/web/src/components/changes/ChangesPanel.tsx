import type { JSX, ReactNode } from 'react'
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import type { DiffLineAnnotation } from '@pierre/diffs/react'
import type { DiffThemes } from '@anvil/protocol/diff-themes'
import { DEFAULT_DIFF_THEMES } from '@anvil/protocol/diff-themes'
import { hasRunningTaskDiff } from '@anvil/protocol/task-checkout'
import type { Task, TaskComment, TaskDiff } from '@anvil/protocol/types'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { btn, cn, field } from '../../ui'
import { RiskFlags } from '../RiskFlags'
import { reviewProgress } from './review-state'

type NoteMetadata = { comment: TaskComment; draft?: undefined } | { comment?: undefined; draft: CommentDraft }

export interface CommentDraft {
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

const NOTE_CARD = 'px-3 py-2.5 my-1.5 bg-raised border-l-2'
const EMPTY_PANEL = 'grid flex-1 place-content-center gap-2 p-6 text-center text-sm text-dim'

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
      const progress = reviewProgress(files, viewed)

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
            <span className="ml-auto tabular-nums">{progress.viewed} of {progress.total} viewed</span>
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

export interface ChangesPanelProps {
  task: Task
  hidden: boolean
  diff: TaskDiff | undefined
  diffError: string | undefined
  opened: boolean
  comments: TaskComment[] | undefined
  draft: CommentDraft | null
  onDraftChange: (draft: CommentDraft | null) => void
  done: boolean
  finalDiffPending: boolean
  deliveryLabel: string
}

export function ChangesPanel({
  task, hidden, diff, diffError, opened, comments, draft, onDraftChange, done, finalDiffPending, deliveryLabel
}: ChangesPanelProps): JSX.Element {
  const loadTaskDiff = useStore((s) => s.loadTaskDiff)
  const addComment = useStore((s) => s.addComment)
  const removeComment = useStore((s) => s.removeComment)
  const themes = useStore((s) => s.settings?.diffThemes)
  const approved = task.deliveryStatus === 'approved'
  const reviewable = task.deliveryStatus === 'reviewable' || approved
  const previewing = !reviewable && hasRunningTaskDiff(task)
  const showsDiff = reviewable || previewing
  const readOnlyDiff = approved || previewing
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

  return (
    <section id="task-panel-changes" aria-label="Code changes" className={cn('flex flex-col min-h-0 min-w-0 flex-1', hidden && 'hidden')}>
      {showsDiff ? <>
        {(!diff || !opened) && !diffError && <p className="p-5 text-sm text-dim">Loading code changes…</p>}
        {diffError && <div role="alert" className="p-5 text-sm text-danger">
          <p>{diffError}</p>
          <button className={cn(btn.ghost, 'mt-3')} onClick={() => void loadTaskDiff(task.id)}>Retry</button>
        </div>}
        {diff && opened && <Suspense fallback={<p className="p-5 text-sm text-dim">Loading diff renderer…</p>}>
          {!approved && !previewing && <RiskFlags patch={diff.patch} expectedFiles={task.expectedFiles} />}
          <PatchFiles
            key={diff.patch}
            patch={diff.patch}
            comments={comments ?? NO_COMMENTS}
            draft={draft}
            themes={themes ?? DEFAULT_DIFF_THEMES}
            trailing={diffTrailing}
            onSelectLine={selectLine}
            onSubmit={submitComment}
            onRemove={removeTaskComment}
          />
        </Suspense>}
      </> : <div className={EMPTY_PANEL}>
        <p>{done ? 'Done' : finalDiffPending ? 'The agent is working on this task.' : deliveryLabel}</p>
        <p className="text-xs">{done ? 'No code changes to ship.' : finalDiffPending ? 'The task diff will appear here when the agent finishes.' : 'There is no diff available to ship.'}</p>
      </div>}
    </section>
  )
}
