import { useState } from 'react'
import type { Task } from '@anvil/protocol/types'
import { overlappingFiles, taskDependencies } from '@anvil/protocol/task-dependencies'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { btn } from '../ui'

export function TaskDependencies({ task }: { task: Task }) {
  const tasks = useStore(state => state.tasks)
  const open = useStore(state => state.openTask)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!task.factoryRun || task.deliveryStatus === 'approved' || task.settledAt) return null
  const { upstream, stale, reason } = taskDependencies(task, id => tasks.find(item => item.id === id))
  const overlaps = overlappingFiles(task, tasks)
  if (!reason && !upstream.length && !overlaps.length) return null

  const rebase = async () => {
    setBusy(true)
    setError('')
    try {
      await window.anvil.tasks.rebaseDependencies(task.id)
      await useStore.getState().loadTaskDiff(task.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return <div className="shrink-0 space-y-1 px-3 pb-2 text-xs text-soft">
    {upstream.length > 0 && <div className="flex flex-wrap items-baseline gap-2">
      <span className="text-dim">Depends on</span>
      {upstream.map(source => <button key={source.id} type="button" onClick={() => void open(source.id)}
        className="max-w-full truncate underline decoration-line-strong underline-offset-2 hover:text-fg">
        {taskName(source)} {task.factoryRun?.dependencyHeads?.[source.id]?.slice(0, 7)}
      </button>)}
    </div>}
    {reason && <p className="text-warn-text">{reason}</p>}
    {!!stale.length && <div className="flex flex-wrap items-center gap-2 text-warn-text">
      Changed upstream · {stale.map(taskName).join(', ')}
      {!reason && task.deliveryStatus === 'reviewable' && <button type="button" className={btn.ghost} disabled={busy}
        title="Replay this task’s commits on the latest prerequisite versions and clear previous checks" onClick={() => void rebase()}>
        {busy ? 'Rebasing…' : 'Rebase on dependencies'}
      </button>}
    </div>}
    {overlaps.map(item => <button key={item.task.id} type="button" onClick={() => void open(item.task.id)}
      className="block max-w-full truncate text-left text-warn-text hover:underline" title={item.files.join('\n')}>
      Overlap with {taskName(item.task)} · {item.files.join(', ')}
    </button>)}
    {error && <p role="alert" className="text-danger-text">{error}</p>}
  </div>
}
