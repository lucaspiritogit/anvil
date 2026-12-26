import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { CrewWorker } from '@anvil/protocol/crews'
import type { Task, TaskComment, TaskQueuedPrompt, TaskSteerMode } from '@anvil/protocol/types'
import { useStore } from '../state/store'
import { useAgentModels, useModelLabel } from '../state/agent-models'
import { FactoryGate } from './FactoryGate'
import { sessionRunState } from './session-runs'
import { useComposerMode } from './ComposerMode'
import { ComposerModelPicker } from './ComposerModelPicker'
import { StatusGlyph } from './StatusGlyph'
import { taskName } from '../task-name'
import { isTaskSettled } from '@anvil/protocol/task-settlement'
import { isSessionTask, type SessionQuestion } from '@anvil/protocol/task-sessions'
import { clearComposerScreenshots, removeComposerScreenshot, setComposerScreenshotTarget, useComposerScreenshotDraft, useComposerScreenshots, type ComposerScreenshot } from '../state/composer-screenshots'
import { useTaskMediaUrl } from './media/use-task-media-url'
import { Icon } from '../icons'
import { useComposerAttachments, type ComposerAttachment } from '../state/composer-attachments'
import { useTaskComposerDraft, withTerminalContext } from '../state/task-composer-drafts'
import { TerminalContext } from './TerminalContext'
import { ComposerSlashPicker } from './ComposerSlashPicker'
import { useComposerSlashCommands, type SlashSetting } from '../state/composer-slash-commands'

const NOTES_ONLY_MESSAGE = 'Address the notes on the diff.'
const SCREENSHOTS_ONLY_MESSAGE = 'Take a look at the attached screenshots.'
const FILES_ONLY_MESSAGE = 'Take a look at the attached files.'

function AttachmentChip({ item, disabled, onRemove }: { item: ComposerAttachment; disabled: boolean; onRemove: () => void }): JSX.Element {
  return (
    <li className="flex max-w-full min-w-0 items-center gap-1.5 rounded-ui-md bg-overlay py-1 pr-1 pl-1 text-xs"
      title={item.error ? `${item.filename}: ${item.error}` : item.filename}>
      <span className="grid size-5 shrink-0 place-items-center overflow-hidden rounded-ui-xs border border-line bg-raised text-dim">
        {item.preview ? <img src={item.preview} alt="" draggable={false} className="size-full object-cover" /> : <Icon icon="p-read" size={12} aria-hidden="true" />}
      </span>
      <span className="min-w-0 max-w-48 truncate font-mono text-[11px] text-soft">{item.filename}</span>
      {item.status === 'reading' && <span role="status" className="text-[12px] text-dim">reading…</span>}
      {item.error && <span role="alert" className="min-w-0 truncate text-[11px] text-danger">{item.error}</span>}
      <button type="button" aria-label={`Remove ${item.filename}`} className="grid size-5 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
        disabled={disabled} onClick={onRemove}>
        <Icon icon="p-x" size={14} aria-hidden="true" />
      </button>
    </li>
  )
}

function ScreenshotChip({ item, disabled }: { item: ComposerScreenshot; disabled: boolean }): JSX.Element {
  const { url, onError } = useTaskMediaUrl(item.taskId, item.media.id)
  return (
    <li className="flex max-w-full min-w-0 items-center gap-1.5 rounded-ui-md bg-overlay py-1 pr-1 pl-1 text-xs" title={`Screenshot from ${item.media.source}`}>
      <span className="block size-5 shrink-0 overflow-hidden rounded-ui-xs border border-line bg-raised">
        {url && <img src={url} alt="" draggable={false} onError={onError} className="size-full object-cover" />}
      </span>
      <span className="min-w-0 truncate font-mono text-[11px] text-soft">{item.media.source}</span>
      <button type="button" aria-label={`Remove screenshot from ${item.media.source}`} className="grid size-5 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
        disabled={disabled} onClick={() => removeComposerScreenshot(item.taskId, item.media.id)}>
        <Icon icon="p-x" size={14} aria-hidden="true" />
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

function QueuedPrompts({ task, running, canSend, onError }: {
  task: Task
  running: boolean
  canSend: boolean
  onError: (message: string | null) => void
}): JSX.Element | null {
  const removeQueuedPrompt = useStore((state) => state.removeQueuedPrompt)
  const editQueuedPrompt = useStore((state) => state.editQueuedPrompt)
  const steerQueuedPrompt = useStore((state) => state.steerQueuedPrompt)
  const [openId, setOpenId] = useState<string | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const items = task.promptQueue ?? []
  const sendLabel = running ? 'Steer now' : 'Send now'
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
  const actionClass = 'inline-flex h-6 items-center gap-1 rounded-ui-sm px-1.5 text-[12px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint'

  return (
    <section aria-label="Queued messages" className="px-3 pt-3">
      <ul aria-label="Queued for after this turn" className="flex flex-wrap items-center gap-1.5">
        <li aria-hidden="true" className="text-[12px] text-dim">{running ? 'Queued for after this turn' : 'Queued'}</li>
        {items.map((item) => <li key={item.id}
          className={`flex max-w-full min-w-0 items-center gap-1 rounded-ui-md py-1 pr-1 pl-2 text-xs ${item.id === openId ? 'bg-hover' : 'bg-overlay'}`}>
          <button type="button" aria-label={`Open queued message: ${item.message}`} aria-expanded={item.id === openId}
            title="Read, edit, or steer this message" className="min-w-0 max-w-64 truncate text-left text-soft hover:text-fg"
            onClick={() => { setOpenId(item.id === openId ? null : item.id); setDraft(null) }}>
            {item.sessionMode === 'auto' && <span className="mr-1.5 text-dim">Auto</span>}
            {item.sessionMode === 'chat' && <span className="mr-1.5 text-dim">Chat · </span>}
            {item.factoryId && <span className="mr-1.5 text-dim">Factory · {item.factoryId}</span>}
            {item.message}
          </button>
          {item.files?.length ? <span className="shrink-0 text-[12px] text-dim" title={item.files.map((file) => file.filename).join('\n')}>+{item.files.length} file{item.files.length === 1 ? '' : 's'}</span> : null}
          {item.media?.length ? <span className="shrink-0 text-[12px] text-dim" title={`${item.media.length} screenshot${item.media.length === 1 ? '' : 's'} attached`}>+{item.media.length} img</span> : null}
          {canSend && <button type="button" aria-label={`${sendLabel}: ${item.message}`} title={running ? 'Steer now: add it to the running turn' : 'Send now'}
            className="grid size-5 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg" disabled={busy} onClick={() => void steerNow(item)}>
            <Icon icon="p-kret" size={14} aria-hidden="true" className="-scale-x-100" />
          </button>}
          <button type="button" aria-label={`Remove queued message: ${item.message}`} title="Remove from the queue"
            className="grid size-5 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg" disabled={busy} onClick={() => void remove(item)}>
            <Icon icon="p-x" size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
      {open && <div role="group" aria-label="Queued message" className="mt-2 overflow-hidden rounded-ui-md bg-overlay">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2 pt-1 text-[12px] text-dim">
          <span className="min-w-0 truncate">#{openIndex + 1} in the queue · queued at {new Date(open.queuedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{open.model && open.model !== task.model && <QueuedModel agentId={task.agentId} model={open.model} />}</span>
          <span className="flex items-center gap-1">
            {draft === null ? <>
              <button type="button" className={actionClass} disabled={busy} onClick={() => setDraft(open.message)}>edit</button>
              {canSend && <button type="button" className={actionClass} disabled={busy} onClick={() => void steerNow(open)}>{sendLabel.toLowerCase()}</button>}
              <button type="button" className={actionClass} disabled={busy} onClick={() => void remove(open)}>remove</button>
              <button type="button" aria-label="Close queued message" className={actionClass} onClick={() => setOpenId(null)}>
                <Icon icon="p-x" size={14} aria-hidden="true" />
              </button>
            </> : <>
              <button type="button" className={actionClass} disabled={busy} onClick={() => setDraft(null)}>cancel</button>
              <button type="button" className={`${actionClass} enabled:text-fg`} disabled={busy || !draft.trim()} onClick={() => void save(open)}>save</button>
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

export function TaskSteeringComposer({ task: output, notes = [], onRemoveNote, onSent, decorate, hasExtraContent = false, workers, onLeave, decision }: {
  task: Task
  workers?: CrewWorker[]
  notes?: TaskComment[]
  onRemoveNote?: (id: string) => void
  onSent?: () => void
  decorate?: (message: string) => string
  hasExtraContent?: boolean
  onLeave?: () => void
  decision?: SessionQuestion
}): JSX.Element {
  const parent = useStore(state => !onLeave && output.parentTaskId
    ? state.tasks.find(candidate => candidate.id === output.parentTaskId && candidate.workspaceId === output.workspaceId && isSessionTask(candidate))
    : undefined)
  const task = parent ?? output
  const openTask = useStore(state => state.openTask)
  const agent = useStore((state) => state.agents.find((agent) => agent.id === task.agentId))
  const supported = agentCapabilities(agent).steering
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
  const draftKey = decision ? `answer:${decision.id}` : `${onLeave ? 'reply' : 'steer'}:${output.id}`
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
  const screenshots = useComposerScreenshotDraft(output.id)
  const target = parent ? undefined : workers?.find((worker) => worker.id === screenshots.target)
  const focusRequest = useComposerScreenshots((state) => state.focus?.taskId === output.id ? state.focus : null)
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
  const canSteer = running && !isSessionTask(task) && Boolean(supported)
  const unavailable = isTaskSettled(task)
  const session = isSessionTask(task)
  const composer = useComposerMode({ session, enabled: session && !task.machineId, disabled: sending || unavailable })
  const hasContent = Boolean(message.trim() || notes.length || hasExtraContent || screenshots.items.length || attachments.ready.length)
  const send = async (queue = false): Promise<void> => {
    if (pending.current || unavailable || !hasContent || attachments.pending) return
    pending.current = true
    setSending(true)
    setError(null)
    const mode: TaskSteerMode | undefined = running ? (queue || !canSteer ? 'queue' : 'steer') : undefined
    try {
      const changed = chosenModel !== undefined || chosenEffort !== undefined
      const fallback = notes.length ? NOTES_ONLY_MESSAGE : screenshots.items.length ? SCREENSHOTS_ONLY_MESSAGE : attachments.ready.length ? FILES_ONLY_MESSAGE : NOTES_ONLY_MESSAGE
      const prompt = (decorate ? decorate(message.trim()) : message.trim()) || fallback
      await steerTask(task.id, withTerminalContext(prompt, draft.terminal), mode, {
        ...(task.origin?.kind === 'side' ? { sessionMode: 'chat' as const } : session ? composer.input : {}),
        ...(parent ? { sourceTaskId: output.id } : {}),
        ...(decision ? { questionId: decision.id } : {}),
        ...(changed && model && model !== task.model ? { model } : {}),
        ...(changed && reasoningEffort && reasoningEffort !== task.reasoningEffort ? { reasoningEffort } : {}),
        ...(screenshots.items.length ? { media: screenshots.items.map((item) => item.media.id) } : {}),
        ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
        ...(target ? { targets: [target.id] } : {})
      })
      composer.reset()
      draft.clearSubmitted()
      attachments.reset()
      clearComposerScreenshots(output.id)
      onSent?.()
      const view = useStore.getState().view
      if (parent && view.kind === 'task' && view.taskId === output.id) void openTask(parent.id)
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
      await cancelTask(output.id)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setStopping(false)
    }
  }
  const question = output.factoryRun?.waitingFor && sessionRunState(output).question
  const placeholder = parent
    ? isTaskSettled(parent) ? 'Unarchive the main session to send messages' : 'Message the main session about this task…'
    : decision ? decision.options ? 'Or type your own answer…' : 'Type your answer…'
    : session && !task.prompt && !task.lastMessage && !running ? 'Message this session…'
    : notes.length
    ? `Add instructions, or send the ${notes.length === 1 ? 'note' : `${notes.length} notes`} as is…`
    : question ? output.factoryRun?.gateKind === 'approval' ? 'Ask about the plan or say what should change…' : 'Answer the question…'
    : onLeave ? output.deliveryStatus === 'reviewable' ? 'Say what should change…' : 'Tell the task how to continue…'
    : running ? `Message this ${session ? 'session' : 'task'} while it runs…` : 'Follow up…'
  const primaryTitle = running && session
    ? 'Queue for the next session turn (↵). To correct a worker immediately, use Steer on its card.'
    : running
    ? canSteer ? 'Steer: add to the current turn (↵ · ⌥↵ queues)' : 'Queue: send after the current turn (↵)'
    : 'Send message (↵)'
  const startTask = useStore((state) => state.startTask)
  const directUnavailable = Boolean(notes.length || screenshots.items.length || hasExtraContent)
  const startChild = async (): Promise<void> => {
    if (pending.current || unavailable || !message.trim() || attachments.pending) return
    pending.current = true
    setSending(true)
    setError(null)
    try {
      await startTask({
        projectId: task.projectId ?? null,
        parentTaskId: task.id,
        ...composer.direct,
        agentId: task.agentId,
        prompt: withTerminalContext(message.trim(), draft.terminal),
        ...(model ? { model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(attachments.ready.length ? { attachments: attachments.ready } : {})
      })
      composer.reset()
      draft.clearSubmitted()
      attachments.reset()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      pending.current = false
      setSending(false)
    }
  }
  const nextTurnHint = running ? 'Applies from the next turn' : undefined
  const [modelOpenRequest, setModelOpenRequest] = useState(0)
  const slashSettings: SlashSetting[] = [
    ...(agent ? [{ id: 'model', name: '/model', keywords: 'provider agent', description: `Choose the model${nextTurnHint ? ` · ${nextTurnHint.toLowerCase()}` : ''}`, opensDialog: true, apply: () => setModelOpenRequest((value) => value + 1) }] : []),
    ...(agent && reasoningOptions.length ? [{ id: 'effort', name: '/effort', keywords: 'reasoning thinking', description: 'Choose the reasoning effort', opensDialog: true, apply: () => setModelOpenRequest((value) => value + 1) }] : []),
    ...(unavailable ? [] : [{ id: 'attach', name: '/attach', keywords: 'file upload image', description: 'Attach a file', apply: () => fileInput.current?.click() }])
  ]
  const slash = useComposerSlashCommands({ agentId: task.agentId, workspaceId: task.workspaceId, taskId: task.id }, slashSettings, message, setMessage, textarea)

  const iconButton = 'grid size-8 shrink-0 place-items-center rounded-ui-md text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint disabled:hover:bg-transparent'
  const primaryButton = 'grid size-8 shrink-0 place-items-center rounded-ui-md bg-fg text-canvas transition-colors hover:bg-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:bg-hover disabled:text-faint'
  const sendDisabled = sending || unavailable || !hasContent || attachments.pending

  const gate = !onLeave && question && output.factoryRun?.gateKind !== 'approval' ? <div className="px-5 pb-3.5 @max-[760px]:px-2.5">
      <div className="pointer-events-auto mx-auto max-h-[45vh] max-w-[832px] overflow-auto rounded-ui-xl border border-line-strong bg-raised">
        <p className="px-3 py-2 text-xs font-medium text-warn-text">
          Waiting for you · {output.factoryRun?.name} · {output.factoryRun?.stage}
        </p>
        <FactoryGate key={output.endedAt} task={output} composer={!parent} />
      </div>
    </div>
    : null
  return <>
    {gate}
    <form
      aria-label={parent ? 'Message main session' : decision ? 'Answer question' : onLeave ? 'Reply to task' : 'Steer task'}
      className="px-5 pb-3.5 @max-[760px]:px-2.5 @max-[760px]:pb-2.5"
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
      <div className={`pointer-events-auto mx-auto max-w-[832px] overflow-hidden rounded-ui-xl border bg-raised/95 shadow-[0_8px_24px_var(--float-shadow)] backdrop-blur-md transition-colors ${dragging ? 'border-accent' : 'border-line focus-within:border-line-strong'}`}>
        {parent && <button type="button" onClick={() => void openTask(parent.id)}
          className="flex w-full items-center gap-2 px-3.5 pt-2.5 text-xs text-dim hover:text-fg focus-visible:outline-accent">
          <span className="shrink-0 font-medium text-soft">To main session</span>
          <span className="truncate">{taskName(parent)}</span>
          <span className="ml-auto shrink-0">Open session ↗</span>
        </button>}
        {onLeave && <div className="flex items-center gap-2 px-3.5 pt-2.5 text-xs text-dim">
          <span className="shrink-0 font-medium text-soft">{decision ? 'Answering' : 'To task'}</span>
          <span className="truncate">{decision?.title ?? taskName(output)}</span>
          <button type="button" onClick={onLeave} className="ml-auto shrink-0 rounded-ui-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">Message session instead</button>
        </div>}
        <QueuedPrompts task={task} running={running} canSend={!running || !session} onError={setError} />
        {notes.length > 0 && <ul aria-label="Notes for the agent" className="flex flex-wrap gap-1.5 px-3 pt-3">
          {notes.map((note) => <li key={note.id} className="flex max-w-full min-w-0 items-center gap-1.5 rounded-ui-md bg-overlay py-1 pr-1 pl-2 text-xs" title={note.file ? `${note.file}:${note.lineNumber}\n${note.body}` : note.body}>
            <span className="shrink-0 font-mono text-[11px] text-dim">{noteLocation(note)}</span>
            <span className="min-w-0 truncate text-soft">{note.body}</span>
            {onRemoveNote && <button type="button" aria-label={`Remove note: ${note.body}`} className="grid size-5 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg"
              disabled={sending} onClick={() => onRemoveNote(note.id)}>
              <Icon icon="p-x" size={14} aria-hidden="true" />
            </button>}
          </li>)}
        </ul>}
        {attachments.attachments.length > 0 && <ul aria-label="File attachments" className="flex flex-wrap items-center gap-1.5  px-3 pt-3">
          {attachments.attachments.map((item) => <AttachmentChip key={item.id} item={item} disabled={sending} onRemove={() => attachments.remove(item.id)} />)}
        </ul>}
        {(screenshots.items.length > 0 || target || notice) && <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3">
          {target && <p role="group" aria-label="Message target" className="flex max-w-full min-w-0 items-center gap-1.5 rounded-ui-md bg-overlay py-1 pr-1 pl-2 text-xs">
            <span className="shrink-0 text-dim">to</span>
            <span className="min-w-0 truncate text-soft">{target.label}</span>
            <button type="button" aria-label={`Send to the whole crew instead of ${target.label}`} title="Send to the whole crew instead"
              className="grid size-5 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              disabled={sending} onClick={() => setComposerScreenshotTarget(output.id, null)}>
              <Icon icon="p-x" size={14} aria-hidden="true" />
            </button>
          </p>}
          {screenshots.items.length > 0 && <ul aria-label="Screenshots for the agent" className="contents">
            {screenshots.items.map((item) => <ScreenshotChip key={item.media.id} item={item} disabled={sending} />)}
          </ul>}
          <span role="status" className="text-[12px] text-dim">{notice}</span>
        </div>}
        {slash.open && <ComposerSlashPicker id={slash.id} entries={slash.entries} selected={slash.selected} loading={slash.loading} result={slash.result} query={Boolean(slash.query)} onChoose={slash.choose} onRetry={slash.retry} className="border-x-0 border-t-0" />}
        <TerminalContext draft={draft} input={textarea} disabled={sending || unavailable} />
        <textarea
          ref={textarea}
          aria-label={parent ? 'Message to main session' : 'Message to agent'}
          className="block max-h-44 min-h-11 w-full resize-none overflow-y-auto bg-transparent px-4 pt-3.5 pb-1.5 text-[14px] leading-[21px] text-fg outline-none field-sizing-content placeholder:text-dim disabled:text-faint"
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
        <div className="flex min-w-0 items-center gap-1 px-2 pt-0.5 pb-2 text-[13px] text-dim">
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
            className={iconButton}
            disabled={sending || unavailable}
            onClick={() => fileInput.current?.click()}
          >
            <Icon icon="p-plus" size={16} aria-hidden="true" />
          </button>
          {agent ? <span className="flex min-w-0 shrink items-center">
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
          </span> : <span className="min-w-0 truncate px-2">{task.agentLabel}{modelLabel && <> · {modelLabel}</>}</span>}
          {session && (task.origin?.kind === 'side' ? <span className="text-xs text-dim">Read only</span> : composer.picker)}
          {session && task.origin?.kind !== 'side' && !parent && !decision && composer.input.sessionMode !== 'chat' && <button
            type="button"
            title={directUnavailable ? 'Send through the session to include notes and screenshots' : 'Start a task directly with this message and attached files'}
            className="inline-flex h-8 min-w-0 shrink items-center gap-1.5 rounded-ui-md px-2 text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint disabled:hover:bg-transparent"
            disabled={sending || unavailable || directUnavailable || !message.trim() || attachments.pending}
            onClick={() => void startChild()}
          >
            <Icon icon="p-task" size={16} aria-hidden="true" className="shrink-0" />
            <span className="truncate">As new task</span>
          </button>}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {canSteer && <button
              type="button"
              aria-label="Queue message"
              title="Queue: send after the current turn (⌥↵)"
              className={iconButton}
              disabled={sending || !hasContent || attachments.pending}
              onClick={() => void send(true)}
            >
              <Icon icon="list-end" size={15} aria-hidden="true" />
            </button>}
            {output.status === 'running' && <button
              type="button"
              aria-label="Stop task"
              title={stopping ? 'Stopping…' : 'Stop task'}
              className={hasContent ? iconButton : primaryButton}
              disabled={stopping}
              onClick={() => void stop()}
            >
              {stopping ? <StatusGlyph glyph="running" /> : <Icon icon="p-stop" size={15} aria-hidden="true" />}
            </button>}
            {(output.status !== 'running' || hasContent) && <button
              type="submit"
              aria-label={running ? (canSteer ? 'Steer message' : 'Queue message') : 'Send message'}
              aria-keyshortcuts="Enter"
              title={primaryTitle}
              className={primaryButton}
              disabled={sendDisabled}
            >
              {sending ? <StatusGlyph glyph="running" /> : <Icon icon="p-up" size={16} aria-hidden="true" />}
            </button>}
          </span>
        </div>
        {attachments.attachmentError && <p role="alert" className="px-4 pb-2.5 text-xs text-danger-text">{attachments.attachmentError}</p>}
        {error && <p role="alert" className="max-h-16 overflow-y-auto px-4 pb-2.5 text-xs text-danger-text">{error}</p>}
      </div>
    </form>
  </>
}
