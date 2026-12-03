import type { FormEvent, JSX } from 'react'
import type { DesignSelection } from '@anvil/protocol/design'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../state/store'
import { useComposerPreferences } from '../../state/composer-preferences'
import { useAgentModels } from '../../state/agent-models'
import { Icon } from '../../icons'
import { cn } from '../../ui'
import { useComposerImages } from '../../state/composer-images'
import { ComposerModelPicker } from '../ComposerModelPicker'
import { MenuSelect } from '../MenuSelect'
import { MessageMarkdown } from '../MessageMarkdown'
import { ProviderIcon } from '../ProviderIcon'
import { StatusGlyph, type StatusGlyphName } from '../StatusGlyph'
import { DesignHandoffDialog } from './DesignHandoffDialog'
import { DesignProjectPicker } from './DesignProjectPicker'

const RECENT_LIMIT = 3
const SELECTION_PREAMBLE = 'Selected on the canvas (call design_selection for the HTML):'
const REFERENCE_PREAMBLE = 'Reference images (call design_reference to see each):'
const USER_EVENT = /^You(?: \([^)]*\))?:\n/

function withSelection(message: string, selection: DesignSelection[]): string {
  if (!selection.length) return message
  const lines = selection.map((entry) => `- Frame ${entry.frameName} (${entry.frameId}): \`${entry.selector}\`${entry.text ? ` "${entry.text.slice(0, 60)}"` : ''}`)
  return [SELECTION_PREAMBLE, ...lines, '', message || 'Improve the selected elements.'].join('\n')
}

function withReferences(message: string, files: string[]): string {
  return files.length ? [REFERENCE_PREAMBLE, ...files.map((file) => `- ${file}`), '', message || 'Use these references.'].join('\n') : message
}

function withoutContext(message: string): { text: string; selected: number; references: number } {
  let text = message
  const counts = { selected: 0, references: 0 }
  for (const [preamble, key] of [[REFERENCE_PREAMBLE, 'references'], [SELECTION_PREAMBLE, 'selected']] as const) {
    if (!text.startsWith(preamble)) continue
    const end = text.indexOf('\n\n')
    counts[key] = (end < 0 ? text : text.slice(0, end)).split('\n').length - 1
    text = end < 0 ? '' : text.slice(end + 2)
  }
  return { text, ...counts }
}

function ago(timestamp: number): string {
  const minutes = Math.floor((Date.now() - timestamp) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

function taskGlyph(task: Task): StatusGlyphName {
  if (task.status === 'running') return 'running'
  if (task.status === 'failed') return 'failed'
  if (task.status === 'cancelled') return 'cancelled'
  return task.status === 'pending' ? 'queued' : 'done'
}

type Entry = { kind: 'user'; id: string; text: string; selected: number; references: number; queued?: boolean } | { kind: 'agent'; id: string; texts: string[] } | { kind: 'error'; id: string; text: string }

function conversation(task: Task, events: TaskEvent[] | undefined): Entry[] {
  const entries: Entry[] = [{ kind: 'user', id: 'prompt', ...withoutContext(task.prompt) }]
  for (const event of events ?? []) {
    const last = entries.at(-1)!
    if (event.category === 'message' && event.text.trim()) {
      if (last.kind === 'agent') entries[entries.length - 1] = { ...last, texts: [...last.texts, event.text] }
      else entries.push({ kind: 'agent', id: event.id, texts: [event.text] })
    } else if (event.category === 'system' && USER_EVENT.test(event.text)) {
      entries.push({ kind: 'user', id: event.id, ...withoutContext(event.text.replace(USER_EVENT, '')) })
    } else if (event.category === 'error' && event.kind === 'delivery') {
      entries.push({ kind: 'error', id: event.id, text: event.text })
    }
  }
  for (const queued of task.promptQueue ?? []) entries.push({ kind: 'user', id: queued.id, queued: true, ...withoutContext(queued.message) })
  return entries
}

function SelectionChips({ selection, onRemove }: { selection: DesignSelection[]; onRemove: (entry: DesignSelection) => void }): JSX.Element | null {
  if (!selection.length) return null
  return (
    <ul aria-label="Selected elements" className="flex flex-wrap gap-1 px-2 pt-2">
      {selection.map((entry) => (
        <li key={`${entry.frameId}:${entry.selector}`} title={`${entry.frameName} › ${entry.selector}${entry.text ? `\n${entry.text}` : ''}`}
          className="flex max-w-full min-w-0 items-center gap-1 bg-overlay py-0.5 pr-0.5 pl-2 text-[11px]">
          <span className="min-w-0 truncate text-soft">{entry.tag}{entry.text ? ` · ${entry.text}` : ''}</span>
          <button type="button" aria-label={`Remove ${entry.tag} from the selection`} className="grid size-4 shrink-0 place-items-center text-dim hover:text-fg"
            onClick={() => onRemove(entry)}><Icon icon="x" size={10} aria-hidden="true" /></button>
        </li>
      ))}
    </ul>
  )
}

function Conversation({ task, status }: { task: Task; status: string | null }): JSX.Element {
  const events = useStore((state) => state.eventsByTask[task.id])
  const history = useStore((state) => state.taskEventHistory?.taskId === task.id ? state.taskEventHistory : null)
  const loadTaskEvents = useStore((state) => state.loadTaskEvents)
  const entries = useMemo(() => conversation(task, events), [task, events])
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  useLayoutEffect(() => {
    const element = log.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }, [entries, status])

  return (
    <div ref={log} role="log" aria-label="Design chat" aria-busy={!history?.loaded}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 text-[13px] leading-relaxed"
      onScroll={(event) => {
        const element = event.currentTarget
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40
      }}>
      {history?.hasOlder && <button type="button" className="mb-3 w-full text-center text-[11px] text-faint hover:text-fg" disabled={!!history.loading}
        onClick={() => void loadTaskEvents(task.id, 'older')}>{history.loading === 'older' ? 'Loading…' : 'Load earlier messages'}</button>}
      <div className="flex flex-col gap-4">
        {entries.map((entry) => entry.kind === 'user' ? (
          <div key={entry.id} className={cn('ml-8 self-end bg-overlay px-3 py-2 whitespace-pre-wrap text-fg', entry.queued && 'opacity-60')}>
            {(entry.selected > 0 || entry.references > 0) && <p className="mb-1 text-[11px] text-accent">
              {[entry.references > 0 && `${entry.references} ${entry.references === 1 ? 'image' : 'images'}`, entry.selected > 0 && `${entry.selected} selected ${entry.selected === 1 ? 'element' : 'elements'}`].filter(Boolean).join(' · ')}
            </p>}
            {entry.text}
            {entry.queued && <p className="mt-1 text-[11px] text-faint">queued</p>}
          </div>
        ) : entry.kind === 'agent' ? (
          <div key={entry.id} className="min-w-0 text-soft">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-fg">
              <ProviderIcon company={task.agentLabel} size={13} />
              {task.agentLabel}
            </p>
            <div className="flex min-w-0 flex-col gap-2 break-words [&_pre]:overflow-x-auto">
              {entry.texts.map((text, index) => <div key={index}><MessageMarkdown text={text} cwd={task.cwd} /></div>)}
            </div>
          </div>
        ) : (
          <p key={entry.id} role="alert" className="line-clamp-3 text-xs text-danger">{entry.text}</p>
        ))}
        {!history?.loaded && <p role="status" className="text-xs text-faint"><StatusGlyph glyph="running" /> Loading chat</p>}
        {task.status === 'running' && <p role="status" className="flex min-w-0 items-center gap-2 text-xs text-dim">
          <StatusGlyph glyph="running" className="text-accent" />
          <span className="truncate">{status ?? 'Working'}…</span>
        </p>}
      </div>
    </div>
  )
}

export function DesignAgentPanel(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const designId = useStore((state) => state.activeDesignId)
  const allTasks = useStore((state) => state.tasks)
  const tasks = useMemo(() => allTasks.filter((entry) => entry.designId !== undefined && entry.designId === designId)
    .sort((a, b) => b.startedAt - a.startedAt), [allTasks, designId])
  const [chosenId, setChosenId] = useState<string | null>(null)
  const task = chosenId === 'new' ? undefined : tasks.find((entry) => entry.id === chosenId) ?? tasks[0]
  const viewingTask = useStore((state) => state.view.kind === 'task' && state.view.taskId === task?.id)
  const openTask = useStore((state) => state.openTask)
  const steerTask = useStore((state) => state.steerTask)
  const cancelTask = useStore((state) => state.cancelTask)
  const activity = useStore((state) => state.designActivity)
  const agents = useStore((state) => state.agents)
  const preferences = useComposerPreferences()
  const taskAgent = task ? agents.find((entry) => entry.id === task.agentId) : undefined
  const agent = taskAgent ?? agents.find((entry) => entry.id === preferences.agentId) ?? agents.find((entry) => entry.id === 'claude') ?? agents[0]
  const agentId = agent?.id ?? ''
  const catalogue = useAgentModels(task?.agentId ?? agentId)
  const model = task ? task.model ?? '' : preferences.modelsByAgent[agentId] ?? ''
  const capabilities = model ? catalogue?.reasoningByModel?.[model] : undefined
  const reasoningOptions = capabilities?.options ?? []
  const savedEffort = preferences.reasoningByAgentModel[JSON.stringify([agentId, model])]
  const preferredEffort = reasoningOptions.find((option) => option.id === savedEffort)?.id
    ?? reasoningOptions.find((option) => option.id === capabilities?.default)?.id
    ?? reasoningOptions[0]?.id
  const loadingModels = Boolean(agentId) && !catalogue
  const modelLabel = task
    ? task.model ? catalogue?.displayByModel?.[task.model]?.name ?? task.model : task.agentLabel
    : ''
  const selection = useStore((state) => state.designSelection)
  const setDesignSelection = useStore((state) => state.setDesignSelection)
  const linkedProjectId = useStore((state) => designId
    ? state.designs.find((entry) => entry.id === designId)?.projectId ?? null
    : null)
  const designLoaded = useStore((state) => Boolean(designId && state.designs.some((entry) => entry.id === designId)))
  const projectPromptDismissed = useStore((state) => Boolean(designId && state.designProjectPromptsDismissed[designId]))
  const dismissDesignProjectPrompt = useStore((state) => state.dismissDesignProjectPrompt)
  const projectFocusRequest = useStore((state) => state.designProjectFocusRequest)
  const [showAll, setShowAll] = useState(false)
  const [handingOff, setHandingOff] = useState(false)
  const [projectPickerOpen, setProjectPickerOpen] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [effort, setEffort] = useState<string | null>(null)
  const attachments = useComposerImages()
  const input = useRef<HTMLTextAreaElement>(null)
  const projectChip = useRef<HTMLButtonElement>(null)
  const handledProjectFocus = useRef(projectFocusRequest)
  const picker = useRef<HTMLInputElement>(null)
  const effortOptions = (model && catalogue?.reasoningByModel?.[model]?.options) || []
  const currentEffort = effort ?? (task ? task.reasoningEffort : preferredEffort) ?? ''

  const running = task?.status === 'running'
  const canSteer = running && Boolean(agents.find((entry) => entry.id === task?.agentId)?.supportsSteering)
  const unavailable = !!task && !running && ['preparing', 'finalizing', 'did_not_commit'].includes(task.deliveryStatus)
  const hasContent = Boolean(prompt.trim() || selection.length || attachments.ready.length)
  const status = activity && activity.taskId === task?.id ? activity.status : null
  const needsProjectPrompt = Boolean(designId) && designLoaded && !task && !linkedProjectId && !projectPromptDismissed

  useEffect(() => {
    setChosenId(null)
    setShowAll(false)
    setProjectPickerOpen(false)
    setProjectError(null)
  }, [designId])

  useEffect(() => {
    if (projectFocusRequest === handledProjectFocus.current) return
    handledProjectFocus.current = projectFocusRequest
    window.requestAnimationFrame(() => projectChip.current?.focus())
  }, [projectFocusRequest])

  useEffect(() => { setEffort(null) }, [task?.id, agentId, model])

  useEffect(() => {
    if (task && !viewingTask) void openTask(task.id)
  }, [task, viewingTask, openTask])

  useLayoutEffect(() => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`
  }, [prompt])

  const removeSelected = (entry: DesignSelection): void =>
    setDesignSelection(selection.filter((item) => item.frameId !== entry.frameId || item.selector !== entry.selector))

  const send = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    if (!workspaceId || !designId || !hasContent || busy || unavailable || attachments.pending || (!task && (!agent || !model.trim() || loadingModels))) return
    setBusy(true)
    setError(null)
    try {
      const { files } = attachments.ready.length
        ? await window.anvil.designs.addReferences(workspaceId, designId, attachments.ready, false)
        : { files: [] }
      const message = withReferences(withSelection(prompt.trim(), selection), files)
      await window.anvil.designs.select(workspaceId, designId, selection, true).catch(() => {})
      if (task) {
        await steerTask(task.id, message, running ? (canSteer ? 'steer' : 'queue') : undefined,
          effort && effort !== task.reasoningEffort ? { reasoningEffort: effort } : undefined)
      } else {
        const started = await window.anvil.tasks.start({
          workspaceId, designId, checkoutMode: 'local', agentId: agent!.id, prompt: message,
          ...(model ? { model } : {}), ...(currentEffort ? { reasoningEffort: currentEffort } : {})
        })
        if (!linkedProjectId && !projectPromptDismissed) dismissDesignProjectPrompt(designId)
        setChosenId(started.id)
      }
      setPrompt('')
      attachments.reset()
      setDesignSelection([])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    if (!task) return
    setError(null)
    try {
      await cancelTask(task.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const recent = showAll ? tasks : tasks.slice(0, RECENT_LIMIT)
  const stopMode = running && !hasContent
  return (
    <aside aria-label="Design agent" className="flex min-h-0 min-w-0 flex-col border-l border-line bg-canvas max-[900px]:hidden">
      <header className="flex shrink-0 flex-col border-b border-line">
        <div className="flex h-10 items-center gap-1 px-2">
          <span className="flex h-7 items-center gap-1.5 bg-overlay px-2.5 text-xs text-fg">
            <Icon icon="sparkles" size={13} aria-hidden="true" />
            Agent
          </span>
          {designId && workspaceId && <>
            <button type="button" className="ml-auto h-7 px-2 text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent"
              title="Start a coding task that builds these frames in a project" onClick={() => setHandingOff(true)}>Hand off to code</button>
            <button type="button" aria-label="New chat" title="New chat" disabled={!task}
              className="grid size-7 place-items-center text-dim hover:bg-hover hover:text-fg disabled:opacity-40 focus-visible:outline focus-visible:outline-accent"
              onClick={() => setChosenId('new')}><Icon icon="pencil" size={13} aria-hidden="true" /></button>
          </>}
        </div>
        {designId && workspaceId && <div className="flex h-8 items-center border-t border-line px-2">
          <DesignProjectPicker designId={designId} projectId={linkedProjectId}
            open={projectPickerOpen} onOpenChange={setProjectPickerOpen} onError={setProjectError}
            buttonRef={projectChip} className="min-w-0 flex-1" />
        </div>}
        {projectError && <p role="alert" className="border-t border-danger/40 bg-danger-tint px-2 py-1 text-[11px] text-danger-text">{projectError}</p>}
      </header>
      {handingOff && workspaceId && designId && <DesignHandoffDialog workspaceId={workspaceId} designId={designId} onClose={() => setHandingOff(false)} />}
      {tasks.length > 0 && <nav aria-label="Recent chats" className="shrink-0 border-b border-line py-1.5">
        <p className="px-4 pb-1 text-[11px] text-faint">Recent chats</p>
        <ul className={cn(showAll && 'max-h-56 overflow-y-auto')}>
          {recent.map((entry) => (
            <li key={entry.id}>
              <button type="button" aria-current={entry.id === task?.id ? 'true' : undefined}
                className={cn('flex h-7 w-full min-w-0 items-center gap-2 px-4 text-left text-xs focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent',
                  entry.id === task?.id ? 'bg-overlay text-fg' : 'text-dim hover:bg-hover hover:text-fg')}
                onClick={() => setChosenId(entry.id)}>
                <StatusGlyph glyph={taskGlyph(entry)} className={entry.status === 'running' ? 'text-accent' : 'text-faint'} />
                <span className="min-w-0 flex-1 truncate">{entry.title || entry.prompt}</span>
                <span className="shrink-0 text-[11px] text-faint">{ago(entry.startedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
        {tasks.length > RECENT_LIMIT && <button type="button" className="px-4 pt-1 text-[11px] text-faint hover:text-fg"
          onClick={() => setShowAll((value) => !value)}>{showAll ? 'Show less' : `Show all ${tasks.length}`}</button>}
      </nav>}
      {!designId ? (
        <p className="p-4 text-xs text-faint">Select a design to start</p>
      ) : task ? (
        viewingTask ? <Conversation key={task.id} task={task} status={status} /> : <div className="flex-1" />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-end gap-2 p-4 text-xs text-dim">
          {agent && <ProviderIcon company={agent.label} size={20} />}
          <p>Describe what to design. The agent works on this canvas while you watch. Paste images here or on the canvas as references.</p>
        </div>
      )}
      {designId && needsProjectPrompt && (
        <div role="status" className="mx-2 mb-1.5 shrink-0 border border-warn/40 bg-warn-tint px-2.5 py-2 text-[11px] leading-4 text-warn-text">
          <p>This design isn't linked to a project. The agent will design from scratch.</p>
          <div className="mt-1.5 flex items-center gap-3">
            <button type="button" className="font-medium underline underline-offset-2 hover:text-warn" onClick={() => setProjectPickerOpen(true)}>Link project</button>
            <button type="button" className="text-dim hover:text-fg" onClick={() => dismissDesignProjectPrompt(designId)}>Continue without</button>
          </div>
        </div>
      )}
      {designId && <form className="shrink-0 p-2" onSubmit={(event) => { void send(event) }}>
        <div className="border border-line-strong bg-void focus-within:border-accent">
          <SelectionChips selection={selection} onRemove={removeSelected} />
          {attachments.images.length > 0 && <ul aria-label="Attached images" className="flex flex-wrap gap-1.5 px-2 pt-2">
            {attachments.images.map((image) => (
              <li key={image.id} title={image.error ?? image.filename}
                className={cn('relative size-12 border bg-overlay', image.status === 'error' ? 'border-danger' : 'border-line-strong')}>
                {image.preview ? <img src={image.preview} alt={image.filename} className="size-full object-cover" />
                  : <span className="grid size-full place-items-center text-[10px] text-faint">{image.status === 'error' ? '!' : <StatusGlyph glyph="running" />}</span>}
                <button type="button" aria-label={`Remove ${image.filename}`} onClick={() => attachments.remove(image.id)}
                  className="absolute -top-1.5 -right-1.5 grid size-4 place-items-center bg-canvas text-dim ring-1 ring-line-strong hover:text-fg">
                  <Icon icon="x" size={9} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>}
          <textarea ref={input} value={prompt} rows={2} aria-label="Message the design agent"
            placeholder={selection.length ? 'What should change here?' : task ? (running ? 'Steer the agent…' : 'Ask for a change…') : 'Ask Anvil to design something…'}
            onChange={(event) => setPrompt(event.target.value)}
            onPaste={(event) => {
              if (!Array.from(event.clipboardData.items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))) return
              event.preventDefault()
              attachments.paste(event.clipboardData.items)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void send()
              }
            }}
            className="block w-full resize-none bg-transparent px-3 py-2 text-[13px] text-fg outline-none placeholder:text-faint" />
          <div className="flex items-center gap-1 px-2 pb-1.5">
            <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden
              onChange={(event) => { attachments.attach(Array.from(event.target.files ?? [])); event.target.value = '' }} />
            <button type="button" aria-label="Attach images" title="Attach reference images" onClick={() => picker.current?.click()}
              className="grid size-6 shrink-0 place-items-center text-faint hover:text-fg focus-visible:outline focus-visible:outline-accent">
              <Icon icon="paperclip" size={13} aria-hidden="true" />
            </button>
            {task
              ? <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-faint">
                  <ProviderIcon company={task.agentLabel} size={12} />
                  <span className="truncate">{modelLabel}</span>
                </span>
              : <span className="flex min-w-0 flex-1">
                  <ComposerModelPicker
                    agentId={agentId}
                    agents={agents}
                    selectedModels={preferences.modelsByAgent}
                    value={model}
                    onChange={preferences.setSelection}
                    ghost
                  />
                </span>}
            {effortOptions.length > 0 && <span className="flex shrink-0 text-[11px]" title={task ? 'Applies from the next message' : undefined}>
              <MenuSelect label="Thinking level" title="Thinking" icon="brain" ghost value={currentEffort}
                options={effortOptions.map((option, index) => ({ value: option.id, label: option.level, meter: { level: index + 1, max: effortOptions.length } }))}
                onChange={(value) => { setEffort(value); if (!task && model) preferences.setReasoningEffort(agentId, model, value) }} />
            </span>}
            {stopMode
              ? <button type="button" aria-label="Stop the agent" title="Stop"
                className="grid size-7 place-items-center bg-overlay text-fg hover:bg-hover focus-visible:outline focus-visible:outline-accent"
                onClick={() => void stop()}><span aria-hidden="true" className="size-2.5 bg-current" /></button>
              : <button type="submit" aria-label={running ? (canSteer ? 'Steer' : 'Queue') : 'Send'} title={running ? (canSteer ? 'Steer the running turn' : 'Send after this turn') : 'Send (Enter)'}
                disabled={!hasContent || busy || unavailable || attachments.pending || (!task && (!agent || !model.trim() || loadingModels))}
                className="grid size-7 place-items-center bg-accent text-canvas enabled:hover:brightness-110 disabled:bg-overlay disabled:text-faint focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-accent">
                {busy ? <StatusGlyph glyph="running" /> : <span aria-hidden="true">↑</span>}
              </button>}
          </div>
        </div>
        {(error ?? attachments.attachmentError) && <p role="alert" className="px-1 pt-1.5 text-xs text-danger">{error ?? attachments.attachmentError}</p>}
      </form>}
    </aside>
  )
}
