import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMachineNames } from '../hooks/use-machine-names'
import { Icon } from '../icons'
import { useAgentModels } from '../state/agent-models'
import { useComposerPreferences } from '../state/composer-preferences'
import { useStore } from '../state/store'
import { ComposerMachinePicker, useComposerMachine } from './ComposerMachinePicker'
import { ComposerModelPicker } from './ComposerModelPicker'
import { ProjectPicker } from './ProjectPicker'

export function NewSessionDialog() {
  const open = useStore(state => state.newSessionOpen)
  const workspaceId = useStore(state => state.activeWorkspaceId)
  const close = useStore(state => state.closeNewSession)
  const openedIn = useRef(workspaceId)
  useEffect(() => {
    if (!open) openedIn.current = workspaceId
    else if (openedIn.current !== workspaceId) close()
  }, [open, workspaceId, close])
  return open ? <SessionSetup onClose={close} /> : null
}

function SessionSetup({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const projectRef = useRef<HTMLButtonElement>(null)
  const projects = useStore(state => state.projects)
  const agents = useStore(state => state.agents).filter(agent => !agentCapabilities(agent).localTasksOnly)
  const startTask = useStore(state => state.startTask)
  const openTask = useStore(state => state.openTask)
  const [name, setName] = useState('')
  const [projectId, setProjectId] = useState(() => useStore.getState().activeProjectId)
  const [projectOpen, setProjectOpen] = useState(false)
  const [projectBusy, setProjectBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [machineId, setMachineId] = useComposerMachine()
  const { homeLabel } = useMachineNames()
  const preferences = useComposerPreferences()
  const agentId = agents.find(agent => agent.id === preferences.agentId)?.id ?? agents[0]?.id ?? ''
  const model = preferences.modelsByAgent[agentId] ?? ''
  const catalogue = useAgentModels(agentId)
  const capabilities = catalogue?.reasoningByModel?.[model]
  const options = capabilities?.options ?? []
  const savedEffort = preferences.reasoningByAgentModel[JSON.stringify([agentId, model])]
  const reasoningEffort = options.find(option => option.id === savedEffort)?.id
    ?? options.find(option => option.id === capabilities?.default)?.id
    ?? options[0]?.id
  const project = projects.find(entry => entry.id === projectId)
  const ready = Boolean(name.trim() && agentId && model.trim() && catalogue && !busy && !projectOpen)

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    nameRef.current?.focus()
    return () => dialog.close()
  }, [])

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError('')
    try {
      const task = await startTask({
        kind: 'session', runTitle: name.trim(), prompt: '', checkoutMode: 'local',
        projectId: project?.id ?? null, agentId, model, reasoningEffort,
        ...(machineId ? { machineId } : {})
      })
      onClose()
      if (task) void openTask(task.id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      setBusy(false)
    }
  }

  return <dialog ref={dialogRef} aria-labelledby="new-session-title"
    className="fixed inset-0 m-auto max-h-[calc(100dvh-24px)] w-[min(460px,calc(100vw-24px))] max-w-none overflow-y-auto rounded-xl border border-line-strong bg-raised p-0 text-sm text-fg shadow-2xl backdrop:bg-black/60"
    onCancel={event => { event.preventDefault(); if (!busy && !projectOpen) onClose() }}
    onClick={event => {
      if (event.target !== event.currentTarget || busy || projectOpen) return
      const box = event.currentTarget.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose()
    }}>
    <header className="flex items-center gap-2 border-b border-line px-5 py-4">
      <Icon icon="p-session" size={19} className="text-ember-400" />
      <h2 id="new-session-title" className="font-semibold">New session</h2>
      <button aria-label="Close" className="ml-auto text-dim hover:text-fg" disabled={busy} onClick={onClose}><Icon icon="x" size={17} /></button>
    </header>
    <fieldset disabled={busy} className="min-w-0 px-5 pt-4">
      <label className="block text-[13px] font-medium" htmlFor="session-name">Session name</label>
      <input ref={nameRef} id="session-name" value={name} maxLength={60} placeholder="e.g. Checkout redesign" autoComplete="off"
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.repeat) void submit() }}
        onChange={event => setName(event.target.value)}
        className="mt-2 mb-4 w-full rounded-ui-md border border-line-strong bg-canvas px-3 py-2.5 placeholder:text-faint focus:border-accent focus:outline-none" />
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-[13px] [&>span]:text-dim">
        <span>Project</span>
        <button type="button" ref={projectRef} aria-label="Project" aria-haspopup="dialog" aria-expanded={projectOpen}
          className="flex h-8 min-w-0 items-center gap-2 rounded-ui-md px-2 hover:bg-hover" onClick={() => setProjectOpen(true)}>
          <Icon icon="folder-git-2" size={15} className="shrink-0" />
          <span className="truncate">{project?.name ?? 'No project'}</span>
          <Icon icon="chevron-down" size={12} className="shrink-0 text-dim" />
        </button>
        <span>Machine</span>
        {window.anvil.machines
          ? <ComposerMachinePicker value={machineId} onChange={setMachineId} separator={false} disabled={busy} className="h-8 rounded-ui-md text-fg" />
          : <div className="flex h-8 min-w-0 items-center gap-2 px-2" title="Connected server"><Icon icon="pc-case" size={15} /><span className="truncate">{homeLabel}</span></div>}
        <span>Model</span>
        <div className="flex min-w-0">
          <ComposerModelPicker agents={agents} agentId={agentId} selectedModels={preferences.modelsByAgent} value={model}
            onChange={preferences.setSelection} ghost effort={{ value: reasoningEffort, options, onChange: preferences.setReasoningEffort }} />
        </div>
      </div>
    </fieldset>
    {error && <p role="alert" className="px-5 pt-3 text-xs text-danger">{error}</p>}
    <footer className="mt-4 flex justify-end gap-2 border-t border-line px-5 py-3">
      <button type="button" disabled={busy} onClick={onClose} className="rounded-ui-md px-3 py-2 text-dim hover:bg-hover hover:text-fg">Cancel</button>
      <button type="button" disabled={!ready} onClick={() => void submit()} className="rounded-ui-md bg-accent px-4 py-2 font-medium text-canvas hover:brightness-110 disabled:opacity-40">
        {busy ? 'Creating…' : 'Create session'}
      </button>
    </footer>
    {projectOpen && <ProjectPicker anchorRef={projectRef} projects={projects} value={projectId}
      noneDescription="Use this session across projects"
      onChange={id => { setProjectId(id); setProjectOpen(false) }}
      onImport={useStore.getState().importProject} onAddFolder={useStore.getState().addProjectFolder}
      onClone={useStore.getState().cloneProject} onRemove={useStore.getState().removeProject}
      onBusyChange={setProjectBusy} onClose={() => { if (!projectBusy) setProjectOpen(false) }} />}
  </dialog>
}
