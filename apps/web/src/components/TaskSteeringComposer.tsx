import { useEffect, useRef, useState, type JSX } from 'react'
import type { CrewWorker } from '@anvil/protocol/crews'
import type { Task, TaskComment, TaskQueuedPrompt, TaskSteerMode } from '@anvil/protocol/types'
import { useStore } from '../state/store'
import { useAgentModels, useModelLabel } from '../state/agent-models'
import { ComposerModelPicker } from './ComposerModelPicker'
import { TaskContextControl, type TaskContextControlProps } from './TaskContextControl'
import { StatusGlyph } from './StatusGlyph'
import { clearComposerScreenshots, removeComposerScreenshot, setComposerScreenshotTarget, useComposerScreenshotDraft, useComposerScreenshots, type ComposerScreenshot } from '../state/composer-screenshots'
import { useTaskMediaUrl } from './media/use-task-media-url'
import { Icon } from '../icons'
import { useComposerAttachments, type ComposerAttachment } from '../state/composer-attachments'
import { useTaskComposerDraft } from '../state/task-composer-drafts'
import { ComposerSlashPicker } from './ComposerSlashPicker'
import { useComposerSlashCommands, type SlashSetting } from '../state/composer-slash-commands'

const NOTES_ONLY_MESSAGE = 'Address the notes on the diff.'
const SCREENSHOTS_ONLY_MESSAGE = 'Take a look at the attached screenshots.'
const FILES_ONLY_MESSAGE = 'Take a look at the attached files.'

function AttachmentChip({ item, disabled, onRemove }: { item: ComposerAttachment; disabled: boolean; onRemove: () => void }): JSX.Element {
  return (
    <li className={`flex max-w-full min-w-0 items-center gap-1.5 border bg-overlay py-0.5 pr-1 pl-1 text-xs ${item.status === 'error' ? 'border-danger/60' : 'border-line-strong'}`}
      title={item.error ? `${item.filename}: ${item.error}` : item.filename}>
      <span className="grid size-5 shrink-0 place-items-center overflow-hidden border border-line bg-raised text-dim">
        {item.preview ? <img src={item.preview} alt="" draggable={false} className="size-full object-cover" /> : <Icon icon="file" size={12} aria-hidden="true" />}
      </span>
      <span className="min-w-0 max-w-48 truncate font-mono text-[11px] text-soft">{item.filename}</span>
      {item.status === 'reading' && <span role="status" className="font-mono text-[11px] text-dim">reading…</span>}
      {item.error && <span role="alert" className="min-w-0 truncate text-[11px] text-danger">{item.error}</span>}
      <button type="button" aria-label={`Remove ${item.filename}`} className="grid size-5 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
        disabled={disabled} onClick={onRemove}>
        <span aria-hidden="true">×</span>
      </button>
    </li>
  )
}

function ScreenshotChip({ item, disabled }: { item: ComposerScreenshot; disabled: boolean }): JSX.Element {
  const { url, onError } = useTaskMediaUrl(item.taskId, item.media.id)
  return (
    <li className="flex max-w-full min-w-0 items-center gap-1.5 border border-line-strong bg-overlay py-0.5 pr-1 pl-1 text-xs" title={`Screenshot from ${item.media.source}`}>
      <span className="block size-5 shrink-0 overflow-hidden border border-line bg-raised">
        {url && <img src={url} alt="" draggable={false} onError={onError} className="size-full object-cover" />}
      </span>
      <span className="min-w-0 truncate font-mono text-[11px] text-soft">{item.media.source}</span>
      <button type="button" aria-label={`Remove screenshot from ${item.media.source}`} className="grid size-5 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
        disabled={disabled} onClick={() => removeComposerScreenshot(item.taskId, item.media.id)}>
        <span aria-hidden="true">×</span>
      </button>
    </li>
  )
}

function noteLocation(note: TaskComment): string {
  const name = note.file.slice(note.file.lastIndexOf('/') + 1)
  return note.file ? `${name}:${note.lineNumber}` : 'Note'
}

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

function QueuedModel({ agentId, model }: { agentId: string; model: string }): JSX.Element {
  return <> · {useModelLabel(agentId, model)}</>
}

function QueuedPrompts({ task, running, onError }: {
  task: Task
  running: boolean
  onError: (message: string | null) => void
}): JSX.Element | null {
  const removeQueuedPrompt = useStore((state) => state.removeQueuedPrompt)
  const editQueuedPrompt = useStore((state) => state.editQueuedPrompt)
  const steerQueuedPrompt = useStore((state) => state.steerQueuedPrompt)
  const [openId, setOpenId] = useState<string | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const items = task.promptQueue ?? []
  if (!items.length) return null
  const openIndex = items.findIndex((item) => item.id === openId)
  const open: TaskQueuedPrompt | undefined = items[openIndex]
  const act = async (action: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    onError(null)
    try {
      await action()
      setOpenId(null)
      setDraft(null)
    } catch (failure) {
      onError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }
  const steerNow = (item: TaskQueuedPrompt): Promise<void> => act(() => steerQueuedPrompt(task.id, item.id))
  const remove = (item: TaskQueuedPrompt): Promise<void> => act(() => removeQueuedPrompt(task.id, item.id))
  const save = (item: TaskQueuedPrompt): Promise<void> => {
    const message = draft?.trim()
    if (!message) return Promise.resolve()
    return act(() => editQueuedPrompt(task.id, item.id, message))
  }
  const actionClass = 'inline-flex h-6 items-center gap-1 px-1.5 font-mono text-[11px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint'

  return (
    <section aria-label="Queued messages" className="border-b border-dashed border-line px-3 py-2">
      <ul aria-label="Queued for after this turn" className="flex flex-wrap items-center gap-1.5">
        <li aria-hidden="true" className="font-mono text-[11px] text-dim">Queued for after this turn</li>
        {items.map((item) => <li key={item.id}
          className={`flex max-w-full min-w-0 items-center gap-1 border bg-overlay py-0.5 pr-1 pl-2 text-xs ${item.id === openId ? 'border-accent/60' : 'border-line-strong'}`}>
          <button type="button" aria-label={`Open queued message: ${item.message}`} aria-expanded={item.id === openId}
            title="Read, edit, or steer this message" className="min-w-0 max-w-64 truncate text-left text-soft hover:text-fg"
            onClick={() => { setOpenId(item.id === openId ? null : item.id); setDraft(null) }}>
            {item.message}
          </button>
          {item.files?.length ? <span className="shrink-0 font-mono text-[11px] text-dim" title={item.files.map((file) => file.filename).join('\n')}>+{item.files.length} file{item.files.length === 1 ? '' : 's'}</span> : null}
          {item.media?.length ? <span className="shrink-0 font-mono text-[11px] text-dim" title={`${item.media.length} screenshot${item.media.length === 1 ? '' : 's'} attached`}>+{item.media.length} img</span> : null}
          {running && <button type="button" aria-label={`Steer now: ${item.message}`} title="Steer now: add it to the running turn"
            className="grid size-5 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg" disabled={busy} onClick={() => void steerNow(item)}>
            <span aria-hidden="true">↳</span>
          </button>}
          <button type="button" aria-label={`Remove queued message: ${item.message}`} title="Remove from the queue"
            className="grid size-5 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg" disabled={busy} onClick={() => void remove(item)}>
            <span aria-hidden="true">×</span>
          </button>
        </li>)}
      </ul>
      {open && <div role="group" aria-label="Queued message" className="mt-2 border border-line-strong bg-overlay">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-dashed border-line px-2 py-1 font-mono text-[11px] text-dim">
          <span className="min-w-0 truncate">#{openIndex + 1} in the queue · queued at {new Date(open.queuedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{open.model && open.model !== task.model && <QueuedModel agentId={task.agentId} model={open.model} />}</span>
          <span className="flex items-center gap-1">
            {draft === null ? <>
              <button type="button" className={actionClass} disabled={busy} onClick={() => setDraft(open.message)}>edit</button>
              {running && <button type="button" className={actionClass} disabled={busy} onClick={() => void steerNow(open)}>steer now</button>}
              <button type="button" className={actionClass} disabled={busy} onClick={() => void remove(open)}>remove</button>
              <button type="button" aria-label="Close queued message" className={actionClass} onClick={() => setOpenId(null)}>
                <span aria-hidden="true">×</span>
              </button>
            </> : <>
              <button type="button" className={actionClass} disabled={busy} onClick={() => setDraft(null)}>cancel</button>
              <button type="button" className={`${actionClass} enabled:[&:not(:hover)]:text-ember-400`} disabled={busy || !draft.trim()} onClick={() => void save(open)}>save</button>
            </>}
          </span>
        </div>
        {draft === null
          ? <p className="max-h-40 overflow-y-auto px-3 py-2 text-sm whitespace-pre-wrap text-fg">{open.message}</p>
          : <textarea
            aria-label="Edit queued message"
            autoFocus
            className="block max-h-40 min-h-16 w-full resize-none overflow-y-auto bg-transparent px-3 py-2 text-sm text-fg outline-none field-sizing-content"
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                void save(open)
              } else if (event.key === 'Escape') {
                event.stopPropagation()
                setDraft(null)
              }
            }}
          />}
      </div>}
    </section>
  )
}

export function TaskSteeringComposer({ task, contextControl, notes = [], onRemoveNote, onSent, decorate, hasExtraContent = false, workers }: {
  task: Task
  workers?: CrewWorker[]
  contextControl?: TaskContextControlProps
  notes?: TaskComment[]
  onRemoveNote?: (id: string) => void
  onSent?: () => void
  decorate?: (message: string) => string
  hasExtraContent?: boolean
}): JSX.Element {
  const agent = useStore((state) => state.agents.find((agent) => agent.id === task.agentId))
  const supported = agent?.supportsSteering
  const steerTask = useStore((state) => state.steerTask)
  const [chosenModel, setChosenModel] = useState<string>()
  const [chosenEffort, setChosenEffort] = useState<string>()
  const model = chosenModel ?? task.model ?? ''
  const modelLabel = useModelLabel(task.agentId, model)
  const catalogue = useAgentModels(task.agentId)
  const capabilities = catalogue?.reasoningByModel?.[model]
  const reasoningOptions = catalogue?.error ? [] : capabilities?.options ?? []
  const wantedEffort = chosenEffort ?? task.reasoningEffort
  const reasoningEffort = reasoningOptions.find((option) => option.id === wantedEffort)?.id
    ?? reasoningOptions.find((option) => option.id === capabilities?.default)?.id
    ?? reasoningOptions[0]?.id
  const cancelTask = useStore((state) => state.cancelTask)
  const draftKey = `steer:${task.id}`
  const draft = useTaskComposerDraft(draftKey)
  const message = draft.prompt
  const setMessage = draft.setPrompt
  const attachments = useComposerAttachments(draftKey)
  const fileInput = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const screenshots = useComposerScreenshotDraft(task.id)
  const target = workers?.find((worker) => worker.id === screenshots.target)
  const focusRequest = useComposerScreenshots((state) => state.focus?.taskId === task.id ? state.focus : null)
  const handledFocus = useRef(focusRequest?.nonce ?? 0)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === handledFocus.current) return
    handledFocus.current = focusRequest.nonce
    textarea.current?.focus()
    setNotice(focusRequest.notice)
    const timer = window.setTimeout(() => setNotice(null), 2400)
    return () => window.clearTimeout(timer)
  }, [focusRequest])
  const running = task.status === 'running'
  const canSteer = running && Boolean(supported)
  const unavailable = !running && ['preparing', 'finalizing', 'did_not_commit'].includes(task.deliveryStatus)
  const hasContent = Boolean(message.trim() || notes.length || hasExtraContent || screenshots.items.length || attachments.ready.length)
  const stopMode = running && !hasContent
  const send = async (queue = false): Promise<void> => {
    if (pending.current || unavailable || !hasContent || attachments.pending) return
    pending.current = true
    setSending(true)
    setError(null)
    const mode: TaskSteerMode | undefined = running ? (queue || !canSteer ? 'queue' : 'steer') : undefined
    try {
      const changed = chosenModel !== undefined || chosenEffort !== undefined
      const fallback = notes.length ? NOTES_ONLY_MESSAGE : screenshots.items.length ? SCREENSHOTS_ONLY_MESSAGE : attachments.ready.length ? FILES_ONLY_MESSAGE : NOTES_ONLY_MESSAGE
      await steerTask(task.id, decorate ? decorate(message.trim()) || fallback : message.trim() || fallback, mode, {
        ...(changed && model && model !== task.model ? { model } : {}),
        ...(changed && reasoningEffort && reasoningEffort !== task.reasoningEffort ? { reasoningEffort } : {}),
        ...(screenshots.items.length ? { media: screenshots.items.map((item) => item.media.id) } : {}),
        ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
        ...(target ? { targets: [target.id] } : {})
      })
      draft.clearSubmitted()
      attachments.reset()
      clearComposerScreenshots(task.id)
      onSent?.()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      pending.current = false
      setSending(false)
    }
  }
  const stop = async (): Promise<void> => {
    if (stopping) return
    setStopping(true)
    setError(null)
    try {
      await cancelTask(task.id)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setStopping(false)
    }
  }
  const placeholder = notes.length
    ? `Add instructions, or send the ${notes.length === 1 ? 'note' : `${notes.length} notes`} as is…`
    : running ? 'Steer the agent… (Alt+Enter queues)' : 'Follow up…'
  const primaryLabel = running ? (canSteer ? 'steer' : 'queue') : 'send'
  const primaryTitle = running
    ? canSteer ? 'Steer: add to the current turn (Enter)' : 'Queue: send after the current turn (Enter)'
    : 'Send message'
  const nextTurnHint = running ? 'Applies from the next turn' : undefined
  const [modelOpenRequest, setModelOpenRequest] = useState(0)
  const slashSettings: SlashSetting[] = [
    ...(agent ? [{ id: 'model', name: '/model', keywords: 'provider agent', description: `Choose the model${nextTurnHint ? ` · ${nextTurnHint.toLowerCase()}` : ''}`, opensDialog: true, apply: () => setModelOpenRequest((value) => value + 1) }] : []),
    ...(agent && reasoningOptions.length ? [{ id: 'effort', name: '/effort', keywords: 'reasoning thinking', description: 'Choose the reasoning effort', opensDialog: true, apply: () => setModelOpenRequest((value) => value + 1) }] : []),
    ...(unavailable ? [] : [{ id: 'attach', name: '/attach', keywords: 'file upload image', description: 'Attach a file', apply: () => fileInput.current?.click() }])
  ]
  const slash = useComposerSlashCommands({ agentId: task.agentId, workspaceId: task.workspaceId, taskId: task.id }, slashSettings, message, setMessage, textarea)

  return (
    <form
      aria-label="Steer task"
      className="shrink-0 px-5 pt-2 pb-3"
      onDragOver={(event) => {
        if (!Array.from(event.dataTransfer.types).includes('Files') || unavailable) return
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={(event) => {
        setDragging(false)
        if (sending || unavailable || !event.dataTransfer.files.length) return
        event.preventDefault()
        attachments.attach(Array.from(event.dataTransfer.files))
      }}
      onSubmit={(event) => { event.preventDefault(); void send() }}
    >
      <div className={`border border-l-2 border-l-accent bg-raised transition-colors focus-within:border-accent ${dragging ? 'border-accent' : 'border-line-strong'}`}>
        <QueuedPrompts task={task} running={running} onError={setError} />
        {notes.length > 0 && <ul aria-label="Notes for the agent" className="flex flex-wrap gap-1.5 border-b border-dashed border-line px-3 py-2">
          {notes.map((note) => <li key={note.id} className="flex max-w-full min-w-0 items-center gap-1.5 border border-line-strong bg-overlay py-0.5 pr-1 pl-2 text-xs" title={note.file ? `${note.file}:${note.lineNumber}\n${note.body}` : note.body}>
            <span className="shrink-0 font-mono text-[11px] text-ember-400">{noteLocation(note)}</span>
            <span className="min-w-0 truncate text-soft">{note.body}</span>
            {onRemoveNote && <button type="button" aria-label={`Remove note: ${note.body}`} className="grid size-5 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg"
              disabled={sending} onClick={() => onRemoveNote(note.id)}>
              <span aria-hidden="true">×</span>
            </button>}
          </li>)}
        </ul>}
        {attachments.attachments.length > 0 && <ul aria-label="File attachments" className="flex flex-wrap items-center gap-1.5 border-b border-dashed border-line px-3 py-2">
          {attachments.attachments.map((item) => <AttachmentChip key={item.id} item={item} disabled={sending} onRemove={() => attachments.remove(item.id)} />)}
        </ul>}
        {(screenshots.items.length > 0 || target || notice) && <div className="flex flex-wrap items-center gap-1.5 border-b border-dashed border-line px-3 py-2">
          {target && <p role="group" aria-label="Message target" className="flex max-w-full min-w-0 items-center gap-1.5 border border-accent/60 bg-overlay py-0.5 pr-1 pl-2 text-xs">
            <span className="shrink-0 font-mono text-[11px] text-ember-400">to</span>
            <span className="min-w-0 truncate text-soft">{target.label}</span>
            <button type="button" aria-label={`Send to the whole crew instead of ${target.label}`} title="Send to the whole crew instead"
              className="grid size-5 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              disabled={sending} onClick={() => setComposerScreenshotTarget(task.id, null)}>
              <span aria-hidden="true">×</span>
            </button>
          </p>}
          {screenshots.items.length > 0 && <ul aria-label="Screenshots for the agent" className="contents">
            {screenshots.items.map((item) => <ScreenshotChip key={item.media.id} item={item} disabled={sending} />)}
          </ul>}
          <span role="status" className="font-mono text-[11px] text-ok">{notice}</span>
        </div>}
        {slash.open && <ComposerSlashPicker id={slash.id} entries={slash.entries} selected={slash.selected} loading={slash.loading} result={slash.result} query={Boolean(slash.query)} onChoose={slash.choose} onRetry={slash.retry} className="border-x-0 border-t-0 border-dashed" />}
        <div className="flex min-w-0 flex-wrap items-end gap-x-3 py-1 pr-2 pl-3">
        <span aria-hidden="true" className="flex h-8 items-center self-start font-mono text-sm text-ember-400 select-none">›</span>
        <textarea
          ref={textarea}
          aria-label="Message to agent"
          className="block max-h-40 min-h-8 min-w-0 flex-[1_1_280px] resize-none overflow-y-auto bg-transparent py-1.5 text-sm leading-5 text-fg outline-none field-sizing-content placeholder:text-dim disabled:text-faint"
          rows={1}
          value={message}
          disabled={sending || unavailable}
          placeholder={placeholder}
          onChange={(event) => { setMessage(event.target.value); slash.syncSelection() }}
          onSelect={slash.syncSelection}
          onBlur={slash.dismiss}
          onCompositionStart={() => slash.setComposing(true)}
          onCompositionEnd={() => { slash.setComposing(false); slash.syncSelection() }}
          aria-autocomplete="list"
          aria-controls={slash.open ? slash.id : undefined}
          aria-expanded={slash.open}
          aria-activedescendant={slash.activeDescendant}
          onPaste={(event) => attachments.paste(event.clipboardData.items)}
          onKeyDown={(event) => {
            if (slash.onKeyDown(event)) return
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void send(event.altKey)
            }
          }}
        />
        <div className="ml-auto flex min-h-8 min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 font-mono text-[11px] text-dim">
          {agent ? <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <ComposerModelPicker
              agentId={agent.id}
              agents={[agent]}
              selectedModels={{ [agent.id]: model }}
              value={model}
              onChange={(_, next) => setChosenModel(next)}
              ghost
              hint={nextTurnHint}
              openRequest={modelOpenRequest}
              effort={{ value: reasoningEffort, options: reasoningOptions, onChange: (_, __, effort) => setChosenEffort(effort) }}
            />
          </span> : <span className="min-w-0 truncate">{task.agentLabel}{modelLabel && <> · {modelLabel}</>}</span>}
          <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {contextControl && <TaskContextControl {...contextControl} />}
            <input
              ref={fileInput}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                attachments.attach(Array.from(event.currentTarget.files ?? []))
                event.currentTarget.value = ''
              }}
            />
            <button
              type="button"
              aria-label="Attach file"
              title="Attach file (or paste / drop files)"
              className="grid size-6 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint"
              disabled={sending || unavailable}
              onClick={() => fileInput.current?.click()}
            >
              <Icon icon="plus" size={14} aria-hidden="true" />
            </button>
            {canSteer && <button
              type="button"
              aria-label="Queue message"
              title="Queue: send after the current turn (Alt+Enter)"
              className="inline-flex h-6 items-center gap-1.5 px-2 text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint"
              disabled={sending || !hasContent || attachments.pending}
              onClick={() => void send(true)}
            >
              <span aria-hidden="true">+</span>
              <span aria-hidden="true">queue</span>
            </button>}
            {stopMode ? (
              <button
                type="button"
                aria-label="Stop task"
                title="Stop task"
                className="inline-flex h-6 items-center gap-1.5 px-2 text-danger-text hover:bg-danger-tint focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint"
                disabled={stopping}
                onClick={() => void stop()}
              >
                <span aria-hidden="true">■</span>
                <span aria-hidden="true">{stopping ? 'stopping…' : 'stop'}</span>
              </button>
            ) : (
              <button
                type="submit"
                aria-label={running ? (canSteer ? 'Steer message' : 'Queue message') : 'Send message'}
                title={primaryTitle}
                className="inline-flex h-6 items-center gap-1.5 px-2.5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent enabled:bg-accent enabled:text-canvas enabled:hover:brightness-110 disabled:border disabled:border-line disabled:font-normal disabled:text-dim"
                disabled={sending || unavailable || !hasContent || attachments.pending}
              >
                {sending ? <StatusGlyph glyph="running" /> : <span aria-hidden="true">↵</span>}
                <span aria-hidden="true">{primaryLabel}</span>
              </button>
            )}
          </span>
        </div>
        </div>
      </div>
      {attachments.attachmentError && <p role="alert" className="mt-1.5 text-xs text-danger">{attachments.attachmentError}</p>}
      {(error || contextControl?.error) && <p role="alert" className="mt-1.5 max-h-16 overflow-y-auto text-xs text-danger">{error || contextControl?.error}</p>}
    </form>
  )
}
