import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ConversationOrigin, Task, TaskHandoff } from '@anvil/protocol/types'
import { useStore } from '../state/store'
import { useTaskComposerDraft } from '../state/task-composer-drafts'
import { btn, cn, modal } from '../ui'
import { ComposerModelPicker } from './ComposerModelPicker'

interface Props {
  task: Task
  checkpointId?: string
  hasSnapshot?: boolean
  sequence?: number
}

export function ConversationBranch(props: Props) {
  const [open, setOpen] = useState(false)
  const from = props.sequence !== undefined || props.checkpointId
  return <>
    <button type="button" className="shrink-0 rounded-ui-sm px-2 py-1 text-xs text-dim hover:bg-hover hover:text-fg focus-visible:text-fg"
      title="Fork a conversation or start a read-only side chat" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {from ? 'Fork here' : 'Fork'}
    </button>
    {open && createPortal(<BranchDialog {...props} close={() => setOpen(false)} />, document.body)}
  </>
}

export function BranchDialog({ task, sequence, checkpointId, hasSnapshot, close }: Props & { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const agents = useStore(s => s.agents)
  const [kind, setKind] = useState<ConversationOrigin['kind']>('fork')
  const [selection, select] = useState({ agentId: task.agentId, model: task.model ?? '' })
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const side = kind === 'side'
  const implementation = kind === 'implementation'
  const available = agents.filter(a => side ? agentCapabilities(a).readOnlyChat : !agentCapabilities(a).localTasksOnly)
  const agent = available.find(a => a.id === selection.agentId) ?? available[0]
  const model = agent?.id === selection.agentId ? selection.model : agent?.defaultModel ?? ''
  const title = ((side ? 'Side chat · ' : 'Fork · ') + task.title).slice(0, 60)
  useEffect(() => { dialog.current?.showModal() }, [])
  const submit = async () => {
    if (!agent || busy || implementation && !prompt.trim()) return
    setBusy(true)
    setError('')
    try {
      const created = await useStore.getState().startTask({
        branchOf: { kind, taskId: task.id, sequence, checkpointId },
        machineId: task.machineId, projectId: task.projectId ?? null,
        agentId: agent.id, model: model || undefined,
        ...(implementation ? { prompt: prompt.trim(), checkoutMode: 'worktree' as const } :
          { kind: 'session' as const, checkoutMode: 'local' as const, runTitle: name.trim() || title, prompt: '', sessionMode: side ? 'chat' as const : 'auto' as const })
      })
      if (created) {
        close()
        await useStore.getState().openTask(created.id)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }
  return <dialog ref={dialog} aria-label="Branch conversation" className={cn(modal.panel, 'm-auto w-[min(460px,94vw)] text-fg backdrop:bg-black/55')}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <form onSubmit={event => { event.preventDefault(); void submit() }}>
      <h2 className={modal.title}>Branch conversation</h2>
      <p className="mb-4 truncate text-xs text-dim">{task.title} · {checkpointId ? 'Selected checkpoint' : sequence ? 'Through this message' : 'Latest activity'}</p>
      <fieldset disabled={busy} className="min-w-0 space-y-3 text-sm">
        <div className="flex gap-1 rounded-ui-md bg-canvas p-1">
          {(['fork', 'side', 'implementation'] as const).map(mode =>
            mode === 'implementation' && (!task.projectId || sequence !== undefined || checkpointId && !hasSnapshot) ? null :
            <button key={mode} type="button" aria-pressed={kind === mode} onClick={() => { setKind(mode); setError('') }}
              className={cn('flex-1 rounded-ui-sm py-1.5 text-xs', mode === kind ? 'bg-raised text-accent' : 'text-dim hover:text-fg')}>
              {mode === 'fork' ? 'Fork' : mode === 'side' ? 'Side chat' : 'New task'}
            </button>)}
        </div>
        <p className="text-xs leading-5 text-dim">{side ? 'Ask questions in a read-only session. No tasks or tools that change the project are available.' :
          implementation ? 'Start work in an isolated worktree from ' + (checkpointId ? 'the checkpoint snapshot.' : task.headCommit ? task.headCommit.slice(0, 8) + '.' : 'the current project commit.') :
          'Continue in an independent session with a bounded history. Files stay in the current project checkout.'}</p>
        {implementation ? <label className="block">Task instructions
          <textarea required rows={4} value={prompt} onChange={e => setPrompt(e.target.value)} className="mt-1 block w-full rounded-ui-md border border-line bg-canvas p-2" />
        </label> : <label className="block">Session name
          <input value={name} placeholder={title} maxLength={60} onChange={e => setName(e.target.value)} className="mt-1 block w-full rounded-ui-md border border-line bg-canvas p-2" />
        </label>}
        {agent ? <div className="flex items-center justify-between">Model
          <ComposerModelPicker agents={available} agentId={agent.id} selectedModels={{ [agent.id]: model }} value={model}
            onChange={(agentId, model) => select({ agentId, model })} fallbackLabel={agent.label} ghost />
        </div> : <p role="alert">No compatible provider available.</p>}
      </fieldset>
      {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
      <div className={cn(modal.actions, 'mt-4 justify-end')}>
        <button type="button" className={btn.ghost} disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className={btn.primary} disabled={busy || !agent || implementation && !prompt.trim()}>
          {busy ? 'Creating…' : implementation ? 'Start task' : side ? 'Start side chat' : 'Create fork'}
        </button>
      </div>
    </form>
  </dialog>
}

function InheritedContext({ taskId, close }: { taskId: string; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [context, setContext] = useState<TaskHandoff | null>()
  useEffect(() => {
    dialog.current?.showModal()
    let live = true
    void window.anvil.tasks.handoff(taskId).then(result => { if (live) setContext(result) })
      .catch(() => { if (live) setContext(null) })
    return () => { live = false }
  }, [taskId])
  const records = context && [
    ['Objective', context.objective], ['Earlier context', context.inherited], ['Memory', context.memory],
    ['Branch', context.branch], ['Changed files', context.changedFiles?.join('\n')],
    ['Stage', context.stage], ['Worker reports', context.workerReports?.join('\n\n')],
    ['Waiting for', context.pending], ['Blocker', context.blocker],
    ...context.recentTurns.flatMap(turn => [[turn.source === 'user' ? 'You' : 'Anvil', turn.message], ['Assistant', turn.reply]])
  ]
  return <dialog ref={dialog} onCancel={close} aria-label="Inherited context"
    className={cn(modal.panel, 'm-auto max-h-[80dvh] w-[min(560px,94vw)] overflow-auto text-fg backdrop:bg-black/55')}>
    <div className="flex items-center justify-between">
      <h2 className={modal.title}>Inherited context</h2>
      <button className={btn.ghost} onClick={close}>Close</button>
    </div>
    <p className="mb-3 text-xs text-dim">This snapshot stays fixed when the original conversation changes. Long entries may be shortened.</p>
    {records ? records.map(([label, value], index) => value && <div key={index} className="border-t border-line py-3">
      <h3 className="mb-1 font-medium text-accent">{label}</h3>
      <p className="whitespace-pre-wrap break-words text-sm text-soft">{value}</p>
    </div>) : <p>{context === undefined ? 'Loading…' : 'Context unavailable.'}</p>}
  </dialog>
}

export function ConversationSource({ task }: { task: Task }) {
  const [preview, setPreview] = useState(false)
  const source = useStore(s => s.tasks.find(item => item.id === task.origin?.taskId))
  const draft = useTaskComposerDraft('steer:' + task.origin?.taskId)
  const events = useStore(s => task.origin?.kind === 'side' && s.taskEventHistory?.followingLatest ? s.eventsByTask[task.id] : undefined)
  const origin = task.origin
  if (!origin) return null
  const chunks: string[] = []
  if (task.status === 'succeeded' && events) {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (event.kind === 'output' && event.stream === 'stdout' && event.category === 'message' && !event.workerId) chunks.push(event.text)
      else if (chunks.length || event.kind === 'delivery' && event.text.startsWith('You')) break
    }
  }
  const reply = chunks.reverse().join('')
  const open = () => source && void useStore.getState().openTask(source.id)
  return <div className="flex items-center gap-2 border-b border-line px-4 py-1.5 text-xs text-dim">
    <span className="shrink-0">{origin.kind === 'side' ? 'Read-only side chat' : 'Fork'} from</span>
    <button disabled={!source} type="button" className="truncate text-soft enabled:hover:text-accent" onClick={open}>{origin.title}</button>
    <button type="button" className="shrink-0 hover:text-accent" onClick={() => setPreview(true)}>View context</button>
    {preview && <InheritedContext taskId={task.id} close={() => setPreview(false)} />}
    {source && source.settledAt === undefined && origin.kind === 'side' && reply && <button type="button"
      className="ml-auto shrink-0 text-accent" onClick={() => {
        draft.setPrompt([draft.prompt, 'Side chat reply for context:\n' + reply].filter(Boolean).join('\n\n'))
        open()
      }}>Add reply to draft</button>}
  </div>
}
