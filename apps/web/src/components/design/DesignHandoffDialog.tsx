import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../../state/store'
import { useComposerPreferences } from '../../state/composer-preferences'
import { btn, cn, modal } from '../../ui'
import { ComposerModelPicker } from '../ComposerModelPicker'

const NEW_PROJECT = ''

export function DesignHandoffDialog({ workspaceId, designId, onClose }: { workspaceId: string; designId: string; onClose: () => void }): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const projects = useStore((state) => state.projects)
  const design = useStore((state) => state.designs.find((entry) => entry.id === designId))
  const agents = useStore((state) => state.agents)
  const setMode = useStore((state) => state.setMode)
  const openTask = useStore((state) => state.openTask)
  const createProject = useStore((state) => state.createProject)
  const linkDesign = useStore((state) => state.linkDesign)
  const preferences = useComposerPreferences()
  const designTask = useStore((state) => state.tasks.reduce<typeof state.tasks[number] | undefined>(
    (latest, task) => task.designId === designId && (!latest || task.startedAt > latest.startedAt) ? task : latest, undefined))
  const [choice, setChoice] = useState<{ agentId: string; model: string } | null>(null)
  const designAgent = agents.find((entry) => entry.id === designTask?.agentId)
  const agent = agents.find((entry) => entry.id === choice?.agentId) ?? designAgent ?? agents.find((entry) => entry.id === preferences.agentId) ?? agents[0]
  const model = choice && choice.agentId === agent?.id ? choice.model
    : designAgent && designAgent === agent ? designTask?.model ?? ''
    : agent ? preferences.modelsByAgent[agent.id] ?? '' : ''
  const linked = projects.find((project) => project.id === design?.projectId)?.id
  const [projectId, setProjectId] = useState<string>(linked ?? NEW_PROJECT)
  const [name, setName] = useState(() => (design?.name ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 64) || 'app')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const creating = projectId === NEW_PROJECT

  useEffect(() => {
    dialog.current?.showModal()
    return () => dialog.current?.close()
  }, [])

  const ready = Boolean(agent && prompt.trim() && (!creating || name.trim()) && !busy)

  const handOff = async (): Promise<void> => {
    if (!agent || !ready) return
    setBusy(true)
    setError(null)
    try {
      const target = creating ? (await createProject(name.trim())).id : projectId
      if (creating) setProjectId(target)
      if (target !== linked) await linkDesign(designId, target)
      const reasoningEffort = !model ? undefined
        : designTask?.agentId === agent.id && designTask.model === model ? designTask.reasoningEffort
        : preferences.reasoningByAgentModel[JSON.stringify([agent.id, model])]
      const task = await window.anvil.designs.handoff({
        workspaceId, designId, projectId: target, prompt: prompt.trim(),
        agentId: agent.id, ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {})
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
      <p className={modal.copy}>Starts a coding task in a project with your prompt, or scaffolds a new app first.</p>
      <label className="mb-3 flex flex-col gap-1 text-xs text-dim">
        Project
        <select value={projectId} disabled={busy} onChange={(event) => setProjectId(event.target.value)} className="h-8 border border-line-strong bg-void px-2 text-sm text-fg">
          <option value={NEW_PROJECT}>New app from this design…</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      {creating && (
        <label className="mb-3 flex flex-col gap-1 text-xs text-dim">
          New project name
          <input value={name} disabled={busy} maxLength={64} onChange={(event) => setName(event.target.value)}
            className="h-8 border border-line-strong bg-void px-2 font-mono text-sm text-fg" />
        </label>
      )}
      <label className="flex flex-col gap-1 text-xs text-dim">
        Prompt
        <textarea autoFocus value={prompt} disabled={busy} onChange={(event) => setPrompt(event.target.value)} rows={4}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && ready) {
              event.preventDefault()
              void handOff()
            }
          }}
          placeholder={creating ? 'Build the pricing page with Next.js and Tailwind' : 'Create the design of the pricing page'}
          className="resize-none border border-line-strong bg-void p-2 text-sm text-fg placeholder:text-faint" />
      </label>
      {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
      <div className={modal.actions}>
        <span className="flex min-w-0">
          <ComposerModelPicker agentId={agent?.id ?? ''} agents={agents} value={model}
            selectedModels={agent ? { ...preferences.modelsByAgent, [agent.id]: model } : preferences.modelsByAgent}
            onChange={(agentId, next) => setChoice({ agentId, model: next })} />
        </span>
        <span className="flex shrink-0 gap-2">
          <button type="button" className={btn.ghost} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className={btn.primary} disabled={!ready} onClick={() => void handOff()}>
            {busy ? 'Starting…' : creating ? 'Create app' : 'Hand off'}
          </button>
        </span>
      </div>
    </dialog>
  )
}
