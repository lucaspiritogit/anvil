import type { FormEvent, JSX } from 'react'
import { useEffect, useState } from 'react'
import { useStore } from '../../state/store'
import { useComposerPreferences } from '../../state/composer-preferences'
import { btn, cn } from '../../ui'
import { TaskOutput } from '../TaskOutput'
import { TaskSteeringComposer } from '../TaskSteeringComposer'

export function DesignAgentPanel(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const designId = useStore((state) => state.activeDesignId)
  const task = useStore((state) => state.tasks
    .filter((entry) => entry.designId !== undefined && entry.designId === designId)
    .reduce<typeof state.tasks[number] | undefined>((latest, entry) => !latest || entry.startedAt > latest.startedAt ? entry : latest, undefined))
  const viewingTask = useStore((state) => state.view.kind === 'task' && state.view.taskId === task?.id)
  const openTask = useStore((state) => state.openTask)
  const agents = useStore((state) => state.agents)
  const preferences = useComposerPreferences()
  const agent = agents.find((entry) => entry.id === preferences.agentId) ?? agents[0]
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (task && !viewingTask) void openTask(task.id)
  }, [task, viewingTask, openTask])

  const start = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!workspaceId || !designId || !agent || !prompt.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const model = preferences.modelsByAgent[agent.id]
      await window.anvil.tasks.start({ workspaceId, designId, checkoutMode: 'local', agentId: agent.id, prompt: prompt.trim(), ...(model ? { model } : {}) })
      setPrompt('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside aria-label="Design agent" className="flex min-h-0 min-w-0 flex-col border-l border-line bg-canvas max-[900px]:hidden">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 font-mono text-[11px] text-dim">
        <span className="text-fg">agent</span>
        {task && <span className="truncate">· {task.agentLabel}</span>}
      </header>
      {!designId ? (
        <p className="p-4 font-mono text-xs text-faint">select a design to start</p>
      ) : task ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col">
            {viewingTask && <TaskOutput key={task.id} task={task} visible presentation={null} />}
          </div>
          <TaskSteeringComposer key={task.id} task={task} />
        </>
      ) : (
        <form className="flex min-h-0 flex-1 flex-col justify-end gap-2 p-3" onSubmit={(event) => { void start(event) }}>
          <p className="font-mono text-xs text-dim">Describe what to design. The agent works on this canvas while you watch.</p>
          <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={5} aria-label="Design request"
            placeholder="A pricing page with three plans and a FAQ"
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void start(event) }}
            className="resize-none border border-line-strong bg-void p-2 text-sm text-fg placeholder:text-faint focus:outline focus:outline-accent" />
          {error && <p role="alert" className="font-mono text-xs text-danger">✕ {error}</p>}
          <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-faint">
            <span className="truncate">{agent ? agent.label : 'no agent available'}</span>
            <button type="submit" className={cn(btn.primary)} disabled={!agent || !prompt.trim() || busy}>design</button>
          </div>
        </form>
      )}
    </aside>
  )
}
