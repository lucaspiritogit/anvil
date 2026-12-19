import { useEffect, useState } from 'react'
import type { Task, TaskCheckpoint } from '@anvil/protocol/types'
import { ConversationBranch } from './ConversationBranch'
import { btn } from '../ui'

export function CheckpointHistory({ task }: { task: Task }) {
  const [entries, setEntries] = useState<TaskCheckpoint[]>([])
  const [selected, setSelected] = useState<string>()
  const [mode, setMode] = useState<'conversation' | 'files' | 'both'>('conversation')
  const [pending, setPending] = useState(false)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const idle = task.status !== 'running' && task.settledAt === undefined && !task.mergeConflict &&
    (task.status !== 'pending' || !!task.factoryRun?.waitingFor)
  useEffect(() => {
    let current = true
    void window.anvil.tasks.checkpoints(task.id).then(list => {
      if (current) setEntries(list)
    }).catch(cause => { if (current) setError(String(cause)) })
    return () => { current = false }
  }, [task.id, task.status, task.deliveryStatus, task.factoryRun?.stage, revision])
  async function change(checkpointId?: string) {
    setPending(true)
    setError('')
    try {
      if (checkpointId) await window.anvil.tasks.restore({ taskId: task.id, checkpointId, mode })
      else await window.anvil.tasks.checkpoint(task.id)
      setSelected(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRevision(value => value + 1)
      setPending(false)
    }
  }
  return <div className="space-y-2 text-xs text-soft">
    <button type="button" className={btn.ghost} disabled={pending || !idle} onClick={() => void change()}>Save checkpoint</button>
    {!idle && <p className="text-dim">Changes require an idle, unarchived task.</p>}
    {error && <p className="text-danger" role="alert">{error}</p>}
    <ol className="max-h-80 divide-y divide-line overflow-auto">
      {entries.map(entry => <li key={entry.id} className="space-y-1 py-2">
        <div className="font-medium">{entry.label}</div>
        <div className="text-dim">{new Date(entry.createdAt).toLocaleString()} · {entry.commit ? entry.commit.slice(0, 7) : 'Conversation only'}</div>
        <div className="flex flex-wrap items-center gap-2">
          <ConversationBranch task={task} checkpointId={entry.id} hasSnapshot={!!entry.commit} />
          <button className={btn.ghost} disabled={!idle || pending} aria-expanded={selected === entry.id} onClick={() => {
            setMode('conversation')
            setSelected(selected === entry.id ? undefined : entry.id)
          }}>{selected === entry.id ? 'Cancel' : 'Restore…'}</button>
        </div>
        {selected === entry.id && <div className="space-y-2 border-l border-line-strong pl-2">
          <select className="w-full bg-raised p-1" aria-label="Restore scope" value={mode} disabled={pending} onChange={e => setMode(e.target.value as typeof mode)}>
            <option value="conversation">Conversation only</option>
            {entry.commit && task.deliveryStatus !== 'approved' && <>
              <option value="files">Files only</option>
              <option value="both">Conversation and files</option>
            </>}
          </select>
          <p className="text-dim">A recovery checkpoint will be saved first. {mode !== 'files' && 'Later messages will be hidden and provider context will restart. '} {mode !== 'conversation' && 'A new commit will restore files in the clean task worktree. '}Execution and billing history stay unchanged.</p>
          <button className={btn.primary} disabled={pending || !idle} onClick={() => void change(entry.id)}>Confirm restore</button>
        </div>}
      </li>)}
    </ol>
  </div>
}
