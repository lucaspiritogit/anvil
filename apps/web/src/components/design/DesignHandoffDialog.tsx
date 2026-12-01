import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { DesignFrame } from '@anvil/protocol/design'
import { useStore } from '../../state/store'
import { useComposerPreferences } from '../../state/composer-preferences'
import { btn, cn, modal } from '../../ui'

export function DesignHandoffDialog({ workspaceId, designId, onClose }: { workspaceId: string; designId: string; onClose: () => void }): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const projects = useStore((state) => state.projects)
  const activeProjectId = useStore((state) => state.activeProjectId)
  const agents = useStore((state) => state.agents)
  const setMode = useStore((state) => state.setMode)
  const openTask = useStore((state) => state.openTask)
  const preferences = useComposerPreferences()
  const agent = agents.find((entry) => entry.id === preferences.agentId) ?? agents[0]
  const [frames, setFrames] = useState<DesignFrame[]>([])
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [projectId, setProjectId] = useState<string>(activeProjectId ?? projects[0]?.id ?? '')
  const [instructions, setInstructions] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    dialog.current?.showModal()
    return () => dialog.current?.close()
  }, [])

  useEffect(() => {
    let current = true
    void Promise.all([window.anvil.designs.canvas(workspaceId, designId), window.anvil.designs.list(workspaceId)]).then(([{ frames: list }, designs]) => {
      if (!current) return
      setFrames(list)
      setChosen(new Set(list.map((frame) => frame.id)))
      const linked = designs.find((design) => design.id === designId)?.projectId
      if (linked && useStore.getState().projects.some((project) => project.id === linked)) setProjectId(linked)
    }, (cause: Error) => { if (current) setError(cause.message) })
    return () => { current = false }
  }, [workspaceId, designId])

  const toggle = (frameId: string): void => setChosen((previous) => {
    const next = new Set(previous)
    if (!next.delete(frameId)) next.add(frameId)
    return next
  })

  const handOff = async (): Promise<void> => {
    if (!agent || !projectId || !chosen.size || busy) return
    setBusy(true)
    setError(null)
    try {
      const model = preferences.modelsByAgent[agent.id]
      const reasoningEffort = model ? preferences.reasoningByAgentModel[JSON.stringify([agent.id, model])] : undefined
      const task = await window.anvil.designs.handoff({
        workspaceId, designId, projectId, frameIds: frames.filter((frame) => chosen.has(frame.id)).map((frame) => frame.id),
        agentId: agent.id, ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(instructions.trim() ? { instructions: instructions.trim() } : {})
      })
      onClose()
      setMode('code')
      await openTask(task.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="design-handoff-title" className={cn(modal.panel, modal.width.normal, 'no-drag m-auto text-fg backdrop:bg-black/55')}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
      <h2 id="design-handoff-title" className={modal.title}>Hand off to code</h2>
      <p className={modal.copy}>Starts a coding task in a project. The agent reads these frames, tokens and components and builds them with the project's own stack.</p>
      <label className="mb-3 flex flex-col gap-1 text-xs text-dim">
        Project
        <select value={projectId} onChange={(event) => setProjectId(event.target.value)} className="h-8 border border-line-strong bg-void px-2 text-sm text-fg">
          {!projects.length && <option value="">no projects in this workspace</option>}
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <fieldset className="mb-3">
        <legend className="mb-1 text-xs text-dim">Frames</legend>
        <ul className="max-h-48 overflow-y-auto border border-line">
          {frames.map((frame) => (
            <li key={frame.id}>
              <label className="flex h-7 items-center gap-2 px-2 font-mono text-xs hover:bg-hover">
                <input type="checkbox" checked={chosen.has(frame.id)} onChange={() => toggle(frame.id)} />
                <span className="truncate text-fg">{frame.name}</span>
                <span className="ml-auto text-faint">{frame.width}×{frame.height}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <label className="flex flex-col gap-1 text-xs text-dim">
        Notes for the agent (optional)
        <textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} rows={3}
          placeholder="Replace the current pricing page; keep the existing checkout flow"
          className="resize-none border border-line-strong bg-void p-2 text-sm text-fg placeholder:text-faint" />
      </label>
      {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
      <div className={modal.actions}>
        <span className="truncate font-mono text-[11px] text-faint">{agent ? `${agent.label}${preferences.modelsByAgent[agent.id] ? ` · ${preferences.modelsByAgent[agent.id]}` : ''}` : 'no agent available'}</span>
        <span className="flex gap-2">
          <button type="button" className={btn.ghost} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className={btn.primary} disabled={!agent || !projectId || !chosen.size || busy} onClick={() => void handOff()}>
            {busy ? 'Starting…' : `Hand off ${chosen.size} ${chosen.size === 1 ? 'frame' : 'frames'}`}
          </button>
        </span>
      </div>
    </dialog>
  )
}
