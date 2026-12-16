import type { JSX } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { hasTaskContent } from '@anvil/protocol/task-images'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import type { ProjectBranches } from '@anvil/protocol/types'
import { Icon } from '../icons'
import { IS_MAC } from '../keys'
import { useStore } from '../state/store'
import { useAgentModels } from '../state/agent-models'
import { useComposerPreferences } from '../state/composer-preferences'
import { useComposerAttachments } from '../state/composer-attachments'
import { taskName } from '../task-name'
import { cn } from '../ui'
import { ChoicePickerDialog } from './ChoicePickerDialog'
import { ComposerMachinePicker, useComposerMachine } from './ComposerMachinePicker'
import { useComposerMode } from './ComposerMode'
import { ComposerModelPicker } from './ComposerModelPicker'
import { ProjectPicker } from './ProjectPicker'
import { checkoutChoices, type NewTaskCheckout } from './new-task-checkout'

const CHECKOUT_KEY = 'anvil.newTaskCheckout'

function readCheckout(): NewTaskCheckout {
  try {
    const value = window.localStorage.getItem(CHECKOUT_KEY)
    return value === 'worktree-current' || value === 'checkout' ? value : 'worktree-base'
  } catch { return 'worktree-base' }
}

const pill = 'inline-flex h-8 min-w-0 items-center gap-1.5 rounded-[10px] px-2 text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-45 disabled:hover:bg-transparent'

export function NewTaskDialog(): JSX.Element | null {
  const request = useStore((state) => state.newTaskDialog)
  const close = useStore((state) => state.closeNewTaskDialog)
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const openedIn = useRef(workspaceId)
  useEffect(() => {
    if (!request) openedIn.current = workspaceId
    else if (openedIn.current !== workspaceId) close()
  }, [request, workspaceId, close])
  if (!request) return null
  return <NewTaskDialogBody parentTaskId={request.parentTaskId} onClose={close} />
}

function NewTaskDialogBody({ parentTaskId, onClose }: { parentTaskId?: string; onClose: () => void }): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const projectRef = useRef<HTMLButtonElement>(null)
  const sessionRef = useRef<HTMLButtonElement>(null)
  const checkoutRef = useRef<HTMLButtonElement>(null)
  const projects = useStore((state) => state.projects)
  const tasks = useStore((state) => state.tasks)
  const agents = useStore((state) => state.agents)
  const startTask = useStore((state) => state.startTask)
  const openTask = useStore((state) => state.openTask)
  const importProject = useStore((state) => state.importProject)
  const addProjectFolder = useStore((state) => state.addProjectFolder)
  const cloneProject = useStore((state) => state.cloneProject)
  const removeProject = useStore((state) => state.removeProject)
  const initialSession = parentTaskId ? tasks.find((task) => task.id === parentTaskId) : undefined
  const [projectId, setProjectId] = useState<string | null>(() => initialSession ? initialSession.projectId ?? null : useStore.getState().activeProjectId)
  const [sessionId, setSessionId] = useState<string | null>(initialSession?.id ?? null)
  const [prompt, setPrompt] = useState('')
  const [open, setOpen] = useState<'project' | 'session' | 'checkout' | null>(null)
  const [projectBusy, setProjectBusy] = useState(false)
  const [checkout, setCheckoutState] = useState<NewTaskCheckout>(readCheckout)
  const [branches, setBranches] = useState<ProjectBranches | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [machineId, setMachineId] = useComposerMachine()
  const attachments = useComposerAttachments()
  const preferences = useComposerPreferences()
  const isRepository = useStore((state) => projectId ? state.gitStatusByProject[projectId]?.isRepository : false)
  const loadGitStatus = useStore((state) => state.loadGitStatus)
  const agent = agents.find((candidate) => candidate.id === preferences.agentId)
  const agentId = agent?.id ?? ''
  const model = preferences.modelsByAgent[agentId] ?? ''
  const catalogue = useAgentModels(agentId)
  const capabilities = catalogue?.reasoningByModel?.[model]
  const loadingEfforts = Boolean(agentId) && !catalogue
  const reasoningOptions = loadingEfforts || catalogue?.error ? [] : capabilities?.options ?? []
  const savedEffort = preferences.reasoningByAgentModel[JSON.stringify([agentId, model])]
  const reasoningEffort = reasoningOptions.find((option) => option.id === savedEffort)?.id
    ?? reasoningOptions.find((option) => option.id === capabilities?.default)?.id
    ?? reasoningOptions[0]?.id

  const project = projects.find((entry) => entry.id === projectId)
  const sessions = tasks.filter((task) => isSessionTask(task) && !task.settledAt && (task.projectId ?? null) === projectId)
  const session = sessions.find((task) => task.id === sessionId)
  const mode = useComposerMode({ session: false, child: Boolean(session), enabled: !machineId, disabled: busy })
  const choices = checkoutChoices(branches, isRepository !== false, Boolean(project))
  const selectedCheckout = choices.find((choice) => choice.id === checkout) ?? choices[0]

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.showModal()
    promptRef.current?.focus()
    return () => {
      dialog.close()
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  useEffect(() => {
    setBranches(null)
    if (!projectId) return
    let active = true
    void loadGitStatus(projectId).catch(() => {})
    window.anvil.projects.branches(projectId).then((result) => { if (active) setBranches(result) }, () => {})
    return () => { active = false }
  }, [projectId, loadGitStatus])

  const setCheckout = (value: NewTaskCheckout): void => {
    setCheckoutState(value)
    try { window.localStorage.setItem(CHECKOUT_KEY, value) } catch {}
  }

  const requiresModel = !agent || !model.trim() || loadingEfforts
  const ready = hasTaskContent(prompt, [], attachments.ready) && !attachments.pending && !requiresModel && !busy

  const submit = async (): Promise<void> => {
    if (!ready) return
    setBusy(true)
    setError(null)
    const worktree = Boolean(project) && selectedCheckout.mode === 'worktree'
    try {
      const task = await startTask({
        projectId,
        ...(machineId ? { machineId } : {}),
        ...(session ? { parentTaskId: session.id } : {}),
        agentId,
        ...mode.input,
        checkoutMode: project ? selectedCheckout.mode : 'local',
        ...(worktree && selectedCheckout.startBase ? { startBase: selectedCheckout.startBase } : {}),
        prompt: prompt.trim(),
        model,
        ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
      })
      onClose()
      if (task) void openTask(task.id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      setBusy(false)
    }
  }

  const shortcut = IS_MAC ? '⌘↵' : 'Ctrl+↵'

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="new-task-title"
      className="fixed inset-0 m-auto flex max-h-[calc(100dvh-24px)] w-[min(860px,calc(100vw-24px))] max-w-none flex-col overflow-hidden rounded-[12px] border border-line-strong bg-raised p-0 text-fg shadow-[0_24px_64px_rgb(0_0_0/0.6)] backdrop:bg-black/55 [&:not([open])]:hidden"
      onCancel={(event) => {
        event.preventDefault()
        if (!open) onClose()
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return
        if (event.key === 'Escape' && !open) {
          event.preventDefault()
          onClose()
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
          event.preventDefault()
          if (!event.repeat) void submit()
        }
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
      }}
      onDragOver={(event) => {
        if (busy || !Array.from(event.dataTransfer.types).includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(event) => {
        if (busy || !event.dataTransfer.files.length) return
        event.preventDefault()
        attachments.attach(Array.from(event.dataTransfer.files))
      }}
    >
      <header className="flex min-w-0 shrink-0 items-center gap-0.5 py-2.5 pl-4 pr-2.5 text-[13.5px] text-dim">
        <h2 id="new-task-title" className="shrink-0 font-semibold text-fg">New task</h2>
        <span className="shrink-0 px-1">in</span>
        <button ref={projectRef} type="button" aria-label="Project" aria-haspopup="dialog" aria-expanded={open === 'project'}
          title={project?.path ?? 'No project'} className={cn(pill, 'shrink text-fg')} disabled={busy}
          onClick={() => setOpen('project')}>
          <span className="truncate">{project?.name ?? 'No project'}</span>
          <Icon icon="chevron-down" size={12} className="shrink-0 text-dim" aria-hidden="true" />
        </button>
        <Icon icon="chevron-right" size={14} className="shrink-0 text-faint" aria-hidden="true" />
        <button ref={sessionRef} type="button" aria-label="Session" aria-haspopup="dialog" aria-expanded={open === 'session'}
          title={session ? taskName(session) : 'Standalone'} className={cn(pill, 'shrink text-fg')} disabled={busy}
          onClick={() => setOpen('session')}>
          <Icon icon={session ? 'p-session' : 'p-task'} size={16} className={cn('shrink-0', session ? 'text-ember-400' : 'text-dim')} />
          <span className="truncate">{session ? taskName(session) : 'Standalone'}</span>
          <Icon icon="chevron-down" size={12} className="shrink-0 text-dim" aria-hidden="true" />
        </button>
        <button type="button" aria-label="Close" title="Close (Esc)" className={cn(pill, 'ml-auto w-8 shrink-0 justify-center px-0')} onClick={onClose}>
          <Icon icon="x" size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto border-t border-line">
        <textarea
          ref={promptRef}
          aria-label="Task description"
          placeholder="What should the agent do?"
          className="block min-h-[clamp(140px,30vh,300px)] w-full resize-none bg-transparent px-[18px] py-3.5 text-[15px] leading-relaxed text-fg outline-none placeholder:text-faint"
          value={prompt}
          disabled={busy}
          onChange={(event) => setPrompt(event.target.value)}
          onPaste={(event) => attachments.paste(event.clipboardData.items)}
        />
        {attachments.attachments.length > 0 && (
          <ul aria-label="File attachments" className="flex flex-wrap gap-2 px-[18px] pb-3">
            {attachments.attachments.map((item) => (
              <li key={item.id} className="flex max-w-56 items-center gap-1.5 rounded-[10px] border border-line px-2 py-1 text-[12px] text-dim">
                <Icon icon="file" size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate" title={item.filename}>{item.filename}</span>
                <button type="button" aria-label={`Remove ${item.filename}`} className="shrink-0 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                  onClick={() => attachments.remove(item.id)}>
                  <Icon icon="x" size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {(error || attachments.attachmentError || preferences.saveError) && (
        <p role="alert" className="shrink-0 px-[18px] pb-1 text-[12px] text-danger">{error ?? attachments.attachmentError ?? preferences.saveError}</p>
      )}
      <div data-testid="new-task-controls" className="flex min-w-0 shrink-0 flex-nowrap items-center gap-1 py-2 pl-2 pr-2.5 text-[13px]">
        <input ref={fileInputRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true"
          onChange={(event) => {
            attachments.attach(Array.from(event.currentTarget.files ?? []))
            event.currentTarget.value = ''
          }} />
        <button type="button" aria-label="Attach file" title="Attach file" className={cn(pill, 'w-8 shrink-0 justify-center px-0')} disabled={busy}
          onClick={() => fileInputRef.current?.click()}>
          <Icon icon="plus" size={17} aria-hidden="true" />
        </button>
        <div className="flex min-w-0 shrink items-center overflow-hidden rounded-[10px] [&>button]:h-8">
          <ComposerModelPicker
            agentId={agentId}
            agents={agents}
            selectedModels={preferences.modelsByAgent}
            value={model}
            onChange={preferences.setSelection}
            ghost
            effort={{
              value: reasoningEffort,
              options: reasoningOptions,
              onChange: preferences.setReasoningEffort,
              note: loadingEfforts ? 'Loading efforts…' : catalogue?.error || (model && !capabilities) ? 'Reasoning unavailable' : undefined
            }}
          />
        </div>
        {mode.picker}
        <button ref={checkoutRef} type="button" aria-label="Branch and worktree" aria-haspopup="dialog" aria-expanded={open === 'checkout'}
          title={selectedCheckout.label} className={cn(pill, 'shrink font-mono text-[12.5px]')} disabled={busy || choices.length < 2}
          onClick={() => setOpen('checkout')}>
          <Icon icon="git-branch" size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{selectedCheckout.label}</span>
          <Icon icon="chevron-down" size={12} className="shrink-0" aria-hidden="true" />
        </button>
        <span className="flex min-w-0 shrink items-center">
          <ComposerMachinePicker value={machineId} onChange={setMachineId} disabled={busy} separator={false} className="h-8 rounded-[10px] py-0 text-[12.5px]" />
        </span>
        <button
          type="button"
          aria-label={busy ? 'Starting…' : 'Start task'}
          title={`Start task (${shortcut})`}
          className="ml-auto grid size-8 shrink-0 place-items-center rounded-[10px] bg-accent text-canvas transition-opacity hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40 disabled:hover:brightness-100"
          disabled={!ready}
          onClick={() => void submit()}
        >
          <Icon icon="arrow-up" size={16} aria-hidden="true" />
        </button>
      </div>
      {open === 'project' && <ProjectPicker
        anchorRef={projectRef}
        projects={projects}
        value={projectId}
        onChange={(id) => {
          setProjectId(id)
          setSessionId(null)
          setOpen(null)
        }}
        onImport={importProject}
        onAddFolder={addProjectFolder}
        onClone={cloneProject}
        onRemove={removeProject}
        onBusyChange={setProjectBusy}
        onClose={() => { if (!projectBusy) setOpen(null) }}
      />}
      {open === 'session' && <ChoicePickerDialog
        dropdown
        anchorRef={sessionRef}
        label="Choose session"
        noun="sessions"
        value={sessionId ?? ''}
        choices={[{ id: '', label: 'Standalone' }, ...sessions.map((entry) => ({ id: entry.id, label: taskName(entry) }))]}
        onSelect={(id) => { setSessionId(id || null); setOpen(null); sessionRef.current?.focus() }}
        onClose={() => setOpen(null)}
      />}
      {open === 'checkout' && <ChoicePickerDialog
        dropdown
        anchorRef={checkoutRef}
        label="Choose branch or worktree"
        noun="checkouts"
        value={selectedCheckout.id}
        choices={choices.map((choice) => ({ id: choice.id, label: choice.label }))}
        onSelect={(id) => { setCheckout(id as NewTaskCheckout); setOpen(null); checkoutRef.current?.focus() }}
        onClose={() => setOpen(null)}
      />}
    </dialog>
  )
}
