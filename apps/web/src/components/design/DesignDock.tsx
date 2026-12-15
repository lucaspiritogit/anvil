import type { FormEvent, JSX } from 'react'
import type { DesignSelection } from '@anvil/protocol/design'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../state/store'
import { useComposerPreferences } from '../../state/composer-preferences'
import { useAgentModels } from '../../state/agent-models'
import { Icon } from '../../icons'
import { cn } from '../../ui'
import { useComposerImages } from '../../state/composer-images'
import { ComposerModelPicker } from '../ComposerModelPicker'
import { MenuSelect } from '../MenuSelect'
import { BrowserPane, useTaskBrowser } from '../TaskBrowser'
import { ChatBrowser, MessageMarkdown } from '../MessageMarkdown'
import { ProviderIcon } from '../ProviderIcon'
import { StatusGlyph, type StatusGlyphName } from '../StatusGlyph'
import { DesignHandoffDialog } from './DesignHandoffDialog'
import { DesignProjectPicker } from './DesignProjectPicker'
import { conversation, DESIGN_KINDS, promptFrames, withFrame, withKind, withReferences, withSelection, type DesignKind, type Entry } from './design-conversation'

export interface FrameAnchor {
  id: string
  name: string
  left: number
  top: number
  right: number
  bottom: number
}

const FLOAT = 'border border-line-strong bg-canvas shadow-[0_12px_40px_rgb(0_0_0/0.55)]'
const ICON_BUTTON = 'grid size-7 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg disabled:opacity-40 focus-visible:outline focus-visible:outline-accent'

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

const UNAVAILABLE_DELIVERY = ['preparing', 'finalizing', 'did_not_commit']
const FEED_PAGE_SIZE = 200

function mergeFeed(current: TaskEvent[], incoming: TaskEvent[]): TaskEvent[] {
  const byId = new Map(current.map((event) => [event.id, event]))
  for (const event of incoming) byId.set(event.id, event)
  return [...byId.values()].sort((a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER))
}

interface Feed { taskId: string | null; events: TaskEvent[]; loaded: boolean }

function useTaskFeed(taskId: string | null): Feed {
  const [feed, setFeed] = useState<Feed>({ taskId: null, events: [], loaded: false })

  useEffect(() => {
    setFeed({ taskId, events: [], loaded: false })
    if (!taskId) return
    let active = true
    const update = (next: (previous: Feed) => Feed): void => {
      if (active) setFeed((previous) => previous.taskId === taskId ? next(previous) : previous)
    }
    const off = window.anvil.tasks.onEvent((event) => {
      if (event.taskId === taskId) update((previous) => ({ ...previous, events: mergeFeed(previous.events, [event]) }))
    })
    window.anvil.tasks.eventsPage({ taskId, limit: FEED_PAGE_SIZE }).then(
      (page) => update((previous) => ({ ...previous, events: mergeFeed(page.events, previous.events), loaded: true })),
      () => update((previous) => ({ ...previous, loaded: true })))
    return () => {
      active = false
      off()
    }
  }, [taskId])

  return feed.taskId === taskId ? feed : { taskId, events: [], loaded: false }
}

function SelectionChips(): JSX.Element | null {
  const selection = useStore((state) => state.designSelection)
  const setDesignSelection = useStore((state) => state.setDesignSelection)
  const onRemove = (entry: DesignSelection): void =>
    setDesignSelection(selection.filter((item) => item.frameId !== entry.frameId || item.selector !== entry.selector))
  if (!selection.length) return null
  return (
    <ul aria-label="Selected elements" className="flex flex-wrap gap-1 px-2 pt-2">
      {selection.map((entry) => (
        <li key={`${entry.frameId}:${entry.selector}`} title={`${entry.frameName} › ${entry.selector}${entry.text ? `\n${entry.text}` : ''}`}
          className="flex max-w-full min-w-0 items-center gap-1 bg-overlay py-0.5 pr-0.5 pl-2 text-[11px]">
          <span className="min-w-0 truncate text-soft"><span className="text-accent">{entry.tag}</span>{entry.text ? ` · ${entry.text}` : ''}</span>
          <button type="button" aria-label={`Remove ${entry.tag} from the selection`} className="grid size-4 shrink-0 place-items-center text-dim hover:text-fg"
            onClick={() => onRemove(entry)}><Icon icon="x" size={10} aria-hidden="true" /></button>
        </li>
      ))}
    </ul>
  )
}

function Entries({ entries, task }: { entries: Entry[]; task: Task }): JSX.Element {
  return (
    <div className="flex flex-col gap-4">
      {entries.map((entry) => entry.kind === 'user' ? (
        <div key={entry.id} className={cn('ml-8 self-end bg-overlay px-3 py-2 whitespace-pre-wrap text-fg', entry.queued && 'opacity-60')}>
          {(entry.selected > 0 || entry.references > 0 || entry.deliverable) && <p className="mb-1 text-[11px] text-accent">
            {[entry.deliverable, entry.references > 0 && `${entry.references} ${entry.references === 1 ? 'image' : 'images'}`, entry.selected > 0 && `${entry.selected} selected ${entry.selected === 1 ? 'element' : 'elements'}`].filter(Boolean).join(' · ')}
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
    </div>
  )
}

function Thread({ task, entries, status, label, className, loaded }: { task: Task; entries: Entry[]; status: string | null; label: string; className?: string; loaded?: boolean }): JSX.Element {
  const storeHistory = useStore((state) => state.taskEventHistory?.taskId === task.id ? state.taskEventHistory : null)
  const history = loaded === undefined ? storeHistory : null
  const ready = loaded ?? history?.loaded
  const loadTaskEvents = useStore((state) => state.loadTaskEvents)
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  useLayoutEffect(() => {
    const element = log.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }, [entries, status])

  return (
    <div ref={log} role="log" aria-label={label} aria-busy={!ready}
      className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 text-[13px] leading-relaxed', className)}
      onScroll={(event) => {
        const element = event.currentTarget
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40
      }}>
      {history?.hasOlder && <button type="button" className="mb-3 w-full text-center text-[11px] text-faint hover:text-fg" disabled={!!history.loading}
        onClick={() => void loadTaskEvents(task.id, 'older')}>{history.loading === 'older' ? 'Loading…' : 'Load earlier messages'}</button>}
      <Entries entries={entries} task={task} />
      {!ready && <p role="status" className="mt-4 text-xs text-faint"><StatusGlyph glyph="running" /> Loading chat</p>}
      {task.status === 'running' && <p role="status" className="mt-4 flex min-w-0 items-center gap-2 text-xs text-dim">
        <StatusGlyph glyph="running" className="text-accent" />
        <span className="truncate">{status ?? 'Working'}…</span>
      </p>}
    </div>
  )
}

function SendButton({ label, title, disabled, busy }: { label: string; title: string; disabled: boolean; busy: boolean }): JSX.Element {
  return (
    <button type="submit" aria-label={label} title={title} disabled={disabled}
      className="grid size-7 shrink-0 place-items-center bg-accent text-canvas enabled:hover:brightness-110 disabled:bg-overlay disabled:text-faint focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-accent">
      {busy ? <StatusGlyph glyph="running" /> : <span aria-hidden="true">↑</span>}
    </button>
  )
}

function DesignBrowser({ taskId, onClose }: { taskId: string; onClose: () => void }): JSX.Element {
  const state = useTaskBrowser(taskId)
  return <div className="pointer-events-none absolute inset-0 z-20 flex justify-end [&>section]:pointer-events-auto">
    <BrowserPane state={state} visible onClose={onClose} />
  </div>
}

export const DesignDock = memo(function DesignDock({ anchor }: { anchor: FrameAnchor | null }): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const designId = useStore((state) => state.activeDesignId)
  const allTasks = useStore((state) => state.tasks)
  const tasks = useMemo(() => allTasks.filter((entry) => entry.designId !== undefined && entry.designId === designId)
    .sort((a, b) => b.startedAt - a.startedAt), [allTasks, designId])
  const [chosenId, setChosenId] = useState<string | null>(null)
  const task = chosenId === 'new' ? undefined : tasks.find((entry) => entry.id === chosenId) ?? tasks[0]
  const viewingTask = useStore((state) => state.view.kind === 'task' && state.view.taskId === task?.id)
  const events = useStore((state) => task ? state.eventsByTask[task.id] : undefined)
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
  const selected = useStore((state) => state.designSelection.length)
  const setDesignSelection = useStore((state) => state.setDesignSelection)
  const linkedProjectId = useStore((state) => designId
    ? state.designs.find((entry) => entry.id === designId)?.projectId ?? null
    : null)
  const designLoaded = useStore((state) => Boolean(designId && state.designs.some((entry) => entry.id === designId)))
  const projectPromptDismissed = useStore((state) => Boolean(designId && state.designProjectPromptsDismissed[designId]))
  const dismissDesignProjectPrompt = useStore((state) => state.dismissDesignProjectPrompt)
  const projectFocusRequest = useStore((state) => state.designProjectFocusRequest)
  const [panel, setPanel] = useState<'thread' | 'chats' | null>(null)
  const [openThreads, setOpenThreads] = useState<Record<string, boolean>>({})
  const [handingOff, setHandingOff] = useState(false)
  const [projectPickerOpen, setProjectPickerOpen] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [framePrompt, setFramePrompt] = useState('')
  const [kind, setKind] = useState<DesignKind>('interface')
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
  const entries = useMemo(() => task ? conversation(task, events) : [], [task, events])
  const frameTask = anchor ? tasks.find((entry) => entry.id !== task?.id && promptFrames(entry.prompt).includes(anchor.id)) : undefined
  const frameFeed = useTaskFeed(frameTask?.id ?? null)
  const frameEntries = useMemo(() => frameTask
    ? conversation(frameTask, frameFeed.events)
    : anchor ? entries.filter((entry) => entry.frames.includes(anchor.id)) : [], [frameTask, frameFeed.events, entries, anchor?.id])
  const frameTarget = frameTask ?? task

  const steerable = (target: Task | undefined): boolean =>
    target?.status === 'running' && Boolean(agents.find((entry) => entry.id === target.agentId)?.supportsSteering)
  const blockedFor = (target: Task | undefined, fresh: boolean): boolean => !workspaceId || !designId || busy || (
    !target ? !agent || !model.trim() || loadingModels
      : fresh ? !agent || loadingModels
        : target.status !== 'running' && UNAVAILABLE_DELIVERY.includes(target.deliveryStatus))
  const running = task?.status === 'running'
  const canSteer = steerable(task)
  const parallel = Boolean(task) && selected > 0
  const blocked = blockedFor(task, parallel)
  const frameRunning = frameTarget?.status === 'running'
  const frameCanSteer = steerable(frameTarget)
  const frameParallel = Boolean(frameTarget) && selected > 0
  const frameBlocked = blockedFor(frameTarget, frameParallel)
  const hasContent = Boolean(prompt.trim() || selected || attachments.ready.length)
  const frameHasContent = Boolean(framePrompt.trim() || selected)
  const status = activity && activity.taskId === task?.id ? activity.status : null
  const frameStatus = activity && activity.taskId === frameTarget?.id ? activity.status : null
  const needsProjectPrompt = Boolean(designId) && designLoaded && !task && !linkedProjectId && !projectPromptDismissed
  const kindOption = DESIGN_KINDS.find((entry) => entry.id === kind)!
  const lastReply = [...entries].reverse().find((entry) => entry.kind === 'agent')
  const summary = task
    ? running ? `${task.agentLabel} · ${status ?? 'Working'}…`
      : (lastReply?.kind === 'agent' && lastReply.texts.at(-1)?.trim().split('\n')[0]) || task.title || entries[0]?.kind === 'user' && entries[0].text || task.agentLabel
    : ''

  useEffect(() => {
    setChosenId(null)
    setPanel(null)
    setOpenThreads({})
    setProjectPickerOpen(false)
    setProjectError(null)
  }, [designId])

  useEffect(() => {
    if (projectFocusRequest === handledProjectFocus.current) return
    handledProjectFocus.current = projectFocusRequest
    window.requestAnimationFrame(() => projectChip.current?.focus())
  }, [projectFocusRequest])

  useEffect(() => { setEffort(null) }, [task?.id, agentId, model])

  useEffect(() => { setFramePrompt('') }, [anchor?.id])

  useEffect(() => {
    if (task && !viewingTask) void openTask(task.id)
  }, [task, viewingTask, openTask])

  useLayoutEffect(() => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`
  }, [prompt])

  const deliver = async (target: Task | undefined, compose: (selection: DesignSelection[]) => Promise<string>, clear: () => void): Promise<void> => {
    const selection = useStore.getState().designSelection
    const fresh = Boolean(target) && selection.length > 0
    if (blockedFor(target, fresh) || !workspaceId || !designId) return
    setBusy(true)
    setError(null)
    try {
      const message = await compose(selection)
      await window.anvil.designs.select(workspaceId, designId, selection, true).catch(() => {})
      if (target && fresh) {
        await window.anvil.tasks.start({
          workspaceId, designId, checkoutMode: 'local', agentId: agent!.id, prompt: message,
          ...(model ? { model } : {}), ...(currentEffort ? { reasoningEffort: currentEffort } : {})
        })
        if (task) setChosenId(task.id)
      } else if (target) {
        await steerTask(target.id, message, target.status === 'running' ? (steerable(target) ? 'steer' : 'queue') : undefined,
          target.id === task?.id && effort && effort !== target.reasoningEffort ? { reasoningEffort: effort } : undefined)
      } else {
        const started = await window.anvil.tasks.start({
          workspaceId, designId, checkoutMode: 'local', agentId: agent!.id, prompt: message,
          ...(model ? { model } : {}), ...(currentEffort ? { reasoningEffort: currentEffort } : {})
        })
        if (!linkedProjectId && !projectPromptDismissed) dismissDesignProjectPrompt(designId)
        setChosenId(started.id)
      }
      clear()
      setDesignSelection([])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const send = (event?: FormEvent): void => {
    event?.preventDefault()
    if (!hasContent || attachments.pending || !workspaceId || !designId) return
    void deliver(task, async (selection) => {
      const { files } = attachments.ready.length
        ? await window.anvil.designs.addReferences(workspaceId, designId, attachments.ready, false)
        : { files: [] }
      return withKind(withReferences(withSelection(prompt.trim(), selection), files), kind)
    }, () => {
      setPrompt('')
      attachments.reset()
    })
  }

  const sendToFrame = (event: FormEvent): void => {
    event.preventDefault()
    if (!anchor || !frameHasContent) return
    const target = { id: anchor.id, name: anchor.name }
    void deliver(frameTarget, async (selection) => selection.length ? withSelection(framePrompt.trim(), selection) : withFrame(framePrompt.trim(), target), () => {
      setFramePrompt('')
      setOpenThreads((previous) => ({ ...previous, [target.id]: true }))
    })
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

  const sendLabel = running && !parallel ? (canSteer ? 'Steer' : 'Queue') : 'Send'
  const sendTitle = parallel ? 'Start a new agent on the selection' : running ? (canSteer ? 'Steer the running turn' : 'Send after this turn') : 'Send (Enter)'
  const frameSendLabel = frameRunning && !frameParallel ? (frameCanSteer ? 'Steer' : 'Queue') : 'Send'
  const frameSendTitle = frameParallel ? 'Start a new agent on the selection' : frameRunning ? (frameCanSteer ? 'Steer the running turn' : 'Send after this turn') : 'Send (Enter)'
  const stopMode = running && !hasContent
  const frameWidth = anchor ? Math.min(Math.max(anchor.right - anchor.left, 320), 560) : 0
  const [browserTask, setBrowserTask] = useState<string | null>(null)
  const threadOpen = Boolean(anchor && openThreads[anchor.id])
  return (
    <>
      {browserTask && <DesignBrowser key={browserTask} taskId={browserTask} onClose={() => setBrowserTask(null)} />}
      {designId && workspaceId && <div className="absolute top-3 right-3 z-10 flex max-w-[60%] flex-col items-end gap-1.5">
        <div className="flex max-w-full items-center gap-2">
          <div className="flex h-8 min-w-0 items-center border border-line-strong bg-canvas px-1 shadow-[0_4px_16px_rgb(0_0_0/0.35)]">
            <DesignProjectPicker designId={designId} projectId={linkedProjectId}
              open={projectPickerOpen} onOpenChange={setProjectPickerOpen} onError={setProjectError}
              buttonRef={projectChip} className="min-w-0 flex-1" />
          </div>
          <button type="button" className="h-8 shrink-0 border border-ember-800 bg-ember-950 px-3 text-xs text-ember-300 shadow-[0_4px_16px_rgb(0_0_0/0.35)] hover:text-fg focus-visible:outline focus-visible:outline-accent"
            title="Start a coding task in a project from this design" onClick={() => setHandingOff(true)}>Hand off to code</button>
        </div>
        {projectError && <p role="alert" className="border border-danger/40 bg-danger-tint px-2 py-1 text-[11px] text-danger-text">{projectError}</p>}
      </div>}
      {handingOff && workspaceId && designId && <DesignHandoffDialog workspaceId={workspaceId} designId={designId} onClose={() => setHandingOff(false)} />}

      {anchor && designId && <div className="pointer-events-none absolute inset-x-0 top-0 bottom-44 overflow-hidden">
        <form aria-label={`Ask for a change to ${anchor.name}`} onSubmit={sendToFrame}
          className={cn(FLOAT, 'pointer-events-auto absolute flex h-10 items-center gap-2 border-accent pr-1.5 pl-2')}
          style={{ left: Math.max(anchor.left, 8), top: anchor.bottom + 10, width: frameWidth }}>
          <span className="max-w-[40%] shrink-0 truncate bg-overlay px-2 py-0.5 text-[11px] text-soft">
            <span className="text-accent">{selected ? `${selected} selected` : 'frame'}</span> {selected ? '' : anchor.name}
          </span>
          <input type="text" value={framePrompt} aria-label={`Message the design agent about ${anchor.name}`}
            placeholder={selected ? 'What should change here?' : `Ask for a change to ${anchor.name}…`}
            onChange={(event) => setFramePrompt(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-faint" />
          {frameRunning && !frameParallel && <span className="shrink-0 font-mono text-[11px] text-dim">{frameCanSteer ? 'steers' : 'queues'}</span>}
          <SendButton label={`${frameSendLabel} to ${anchor.name}`} title={frameSendTitle} disabled={!frameHasContent || frameBlocked} busy={busy} />
        </form>
        {frameTarget && frameEntries.length > 0 && (threadOpen ? (
          <section aria-label={`${anchor.name} thread`} className={cn(FLOAT, 'pointer-events-auto absolute flex max-h-[360px] w-[300px] flex-col')}
            style={{ left: anchor.right + 12, top: Math.max(anchor.top, 8) }}>
            <header className="flex h-8 shrink-0 items-center gap-1 border-b border-line pr-0.5 pl-3 text-xs">
              <span className="min-w-0 flex-1 truncate text-fg">{anchor.name} <span className="font-mono text-[11px] text-dim">· thread</span></span>
              <button type="button" aria-label="Collapse thread" title="Collapse" className={ICON_BUTTON}
                onClick={() => setOpenThreads((previous) => ({ ...previous, [anchor.id]: false }))}><Icon icon="x" size={12} aria-hidden="true" /></button>
            </header>
            <ChatBrowser.Provider value={{ taskId: frameTarget.id, show: () => setBrowserTask(frameTarget.id) }}>
              <Thread key={frameTarget.id} task={frameTarget} entries={frameEntries} status={frameStatus} label={`${anchor.name} thread`} className="px-3"
                {...(frameTask ? { loaded: frameFeed.loaded } : {})} />
            </ChatBrowser.Provider>
          </section>
        ) : (
          <button type="button" aria-expanded="false" title={`Open the thread on ${anchor.name}`}
            className={cn(FLOAT, 'pointer-events-auto absolute flex h-7 items-center gap-1.5 px-2 font-mono text-[11px] text-dim hover:text-fg focus-visible:outline focus-visible:outline-accent')}
            style={{ left: anchor.right + 12, top: Math.max(anchor.top, 8) }}
            onClick={() => setOpenThreads((previous) => ({ ...previous, [anchor.id]: true }))}>
            <StatusGlyph glyph={frameRunning ? 'running' : 'done'} className={frameRunning ? 'text-accent' : 'text-faint'} />
            thread · {frameEntries.length}
          </button>
        ))}
      </div>}

      {designId && <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
        <aside aria-label="Design agent" className="pointer-events-auto flex w-full max-w-[680px] min-w-0 flex-col gap-2">
          {panel && <div className={cn(FLOAT, 'flex max-h-[min(50vh,440px)] min-h-0 flex-col')}>
            <header className="flex h-9 shrink-0 items-center gap-1 border-b border-line pr-1 pl-3">
              <button type="button" aria-expanded={panel === 'chats'} disabled={!tasks.length}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-fg focus-visible:outline focus-visible:outline-accent"
                onClick={() => setPanel(panel === 'chats' && task ? 'thread' : 'chats')}>
                <span className="truncate">{panel === 'chats' ? 'Chats on this design' : task?.title || task?.prompt || 'New chat'}</span>
                <Icon icon={panel === 'chats' ? 'chevron-up' : 'chevron-down'} size={12} className="shrink-0 text-dim" aria-hidden="true" />
              </button>
              <button type="button" aria-label="New chat" title="New chat" disabled={!task} className={ICON_BUTTON}
                onClick={() => { setChosenId('new'); setPanel(null); input.current?.focus() }}><Icon icon="pencil" size={13} aria-hidden="true" /></button>
              <button type="button" aria-label="Close" title="Close" className={ICON_BUTTON} onClick={() => setPanel(null)}><Icon icon="x" size={13} aria-hidden="true" /></button>
            </header>
            {panel === 'chats' || !task ? (
              <nav aria-label="Recent chats" className="min-h-0 overflow-y-auto py-1.5">
                <ul>
                  {tasks.map((entry) => (
                    <li key={entry.id}>
                      <button type="button" aria-current={entry.id === task?.id ? 'true' : undefined}
                        className={cn('flex h-8 w-full min-w-0 items-center gap-2 px-3 text-left text-xs focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent',
                          entry.id === task?.id ? 'bg-overlay text-fg' : 'text-dim hover:bg-hover hover:text-fg')}
                        onClick={() => { setChosenId(entry.id); setPanel('thread') }}>
                        <StatusGlyph glyph={taskGlyph(entry)} className={entry.status === 'running' ? 'text-accent' : 'text-faint'} />
                        <span className="min-w-0 flex-1 truncate">{entry.title || entry.prompt}</span>
                        <span className="shrink-0 text-[11px] text-faint">{ago(entry.startedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : viewingTask ? (
              <ChatBrowser.Provider value={{ taskId: task.id, show: () => setBrowserTask(task.id) }}>
                <Thread key={task.id} task={task} entries={entries} status={status} label="Design chat" />
              </ChatBrowser.Provider>
            ) : <div className="h-24" />}
          </div>}

          {tasks.length > 0 && <div className="flex min-w-0 items-center gap-2">
            {task && <button type="button" aria-expanded={panel === 'thread'} title={panel === 'thread' ? 'Hide the chat' : 'Show the chat'}
              className="flex h-8 min-w-0 items-center gap-2 border border-line-strong bg-canvas px-3 text-xs text-soft shadow-[0_4px_16px_rgb(0_0_0/0.35)] hover:text-fg focus-visible:outline focus-visible:outline-accent"
              onClick={() => setPanel(panel === 'thread' ? null : 'thread')}>
              <StatusGlyph glyph={taskGlyph(task)} className={running ? 'text-accent' : 'text-faint'} />
              <span className="truncate">{summary}</span>
              <span className="shrink-0 font-mono text-[11px] text-dim">{panel === 'thread' ? 'hide' : 'show'}</span>
            </button>}
            <span className="flex-1" />
            <button type="button" aria-expanded={panel === 'chats'}
              className="h-8 shrink-0 border border-line-strong bg-canvas px-2.5 font-mono text-[11px] text-dim shadow-[0_4px_16px_rgb(0_0_0/0.35)] hover:text-fg focus-visible:outline focus-visible:outline-accent"
              onClick={() => setPanel(panel === 'chats' ? null : 'chats')}>chats · {tasks.length}</button>
          </div>}

          {needsProjectPrompt && (
            <div role="status" className="border border-warn/40 bg-warn-tint px-2.5 py-2 text-[11px] leading-4 text-warn-text">
              <p>This design isn't linked to a project. The agent will design from scratch.</p>
              <div className="mt-1.5 flex items-center gap-3">
                <button type="button" className="font-medium underline underline-offset-2 hover:text-warn" onClick={() => setProjectPickerOpen(true)}>Link project</button>
                <button type="button" className="text-dim hover:text-fg" onClick={() => dismissDesignProjectPrompt(designId)}>Continue without</button>
              </div>
            </div>
          )}

          <form onSubmit={send}>
            <div className={cn(FLOAT, 'focus-within:border-accent')}>
              <SelectionChips />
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
                placeholder={selected ? 'What should change here?' : running ? 'Steer the agent…' : kindOption.placeholder}
                onChange={(event) => setPrompt(event.target.value)}
                onPaste={(event) => {
                  if (!Array.from(event.clipboardData.items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))) return
                  event.preventDefault()
                  attachments.paste(event.clipboardData.items)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    send()
                  }
                }}
                className="block w-full resize-none bg-transparent px-3 py-2.5 text-sm text-fg outline-none placeholder:text-faint" />
              <div className="flex flex-wrap items-center gap-1 px-2 pb-1.5">
                <div role="group" aria-label="What to make" className="flex shrink-0 border border-line">
                  {DESIGN_KINDS.map((entry) => (
                    <button key={entry.id} type="button" aria-pressed={kind === entry.id}
                      className={cn('h-6 px-2 text-[11px] focus-visible:outline focus-visible:outline-accent', kind === entry.id ? 'bg-overlay text-accent' : 'text-dim hover:text-fg')}
                      onClick={() => setKind(entry.id)}>{entry.label}</button>
                  ))}
                </div>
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
                  : <SendButton label={sendLabel} title={sendTitle} disabled={!hasContent || blocked || attachments.pending} busy={busy} />}
              </div>
            </div>
            {(error ?? attachments.attachmentError) && <p role="alert" className="mt-1.5 border border-danger/40 bg-danger-tint px-2 py-1 text-xs text-danger-text">{error ?? attachments.attachmentError}</p>}
          </form>
        </aside>
      </div>}
    </>
  )
})
