import { useEffect, useState } from 'react'
import type { Task, TaskCheckpoint, TaskDiff } from '@anvil/protocol/types'
import { btn, cn } from '../../ui'

export function useReviewRange(task: Task, visible: boolean) {
  const [points, setPoints] = useState<TaskCheckpoint[]>([])
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; diff?: TaskDiff; error?: string }>()
  const [historyError, setHistoryError] = useState(false)
  const enabled = Boolean(task.projectId && task.headCommit && task.checkoutMode !== 'local')
  const baseline = task.reviewState?.baseline
  const stageIndex = points.findIndex(point => point.label.startsWith('Stage · '))
  const stageEnd = stageIndex >= 0 ? points[stageIndex] : undefined
  const stageStart = stageEnd && points[stageIndex + 1]
  const startId = from === 'latest-stage' ? stageStart?.id : from
  const endId = from === 'latest-stage' ? stageEnd?.id : to
  const key = JSON.stringify([task.id, task.headCommit, task.baseBranch, baseline, startId, endId, revision])
  const comparing = enabled && !!from
  useEffect(() => {
    if (!enabled || !visible) return
    let live = true
    void window.anvil.tasks.checkpoints(task.id).then((items) => {
      if (live) {
        setPoints(items.filter(point => point.commit))
        setHistoryError(false)
      }
    }).catch(() => { if (live) setHistoryError(true) })
    return () => { live = false }
  }, [enabled, visible, task.id, task.headCommit, task.factoryRun?.stage, revision])

  useEffect(() => {
    if (!comparing || !visible) return
    let live = true
    const source = from === 'baseline' || from === 'base' ? from : 'checkpoint'
    void window.anvil.tasks.compare({
      taskId: task.id, from: source, checkpointId: source === 'checkpoint' ? startId : undefined,
      toCheckpointId: endId || undefined
    }).then(diff => { if (live) setResult({ key, diff }) })
      .catch(error => { if (live) setResult({ key, error: String(error) }) })
    return () => { live = false }
  }, [comparing, visible, key, task.id, from, startId, endId])

  const previousTurn = points.find(point => point.label === 'Before follow-up')

  const label = (point: TaskCheckpoint) => `${point.label} · ${new Date(point.createdAt).toLocaleString()} · ${point.commit?.slice(0, 7)}`
  const selector = 'min-w-0 max-w-full truncate rounded-ui-sm border border-line-strong bg-raised px-2 py-1 text-xs text-soft'
  const toolbar = enabled && (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs text-dim">
      Compare
      <select aria-label="Review range" className={selector} value={from} onChange={event => {
        setFrom(event.target.value)
        setTo('')
      }}>
        <option value="">Entire task</option>
        <option value="baseline" disabled={!baseline}>Since last review</option>
        {task.baseBranch && <option value="base">Against current {task.baseBranch}</option>}
        {previousTurn && <option value={previousTurn.id}>Since last follow-up</option>}
        {stageStart && stageEnd && <option value="latest-stage">Latest stage · {stageEnd.label.slice(8)}</option>}
        {points.length > 0 && <optgroup label="From checkpoint">
          {points.filter(point => point !== previousTurn).map(point =>
            <option key={point.id} value={point.id}>{label(point)}</option>)}
        </optgroup>}
      </select>
      {comparing && from !== 'base' && from !== 'baseline' && from !== 'latest-stage' && <>
        to
        <select aria-label="End checkpoint" className={selector} value={to} onChange={event => setTo(event.target.value)}>
          <option value="">Task head</option>
          {points.filter(point => point.id !== from).map(point =>
            <option key={point.id} value={point.id}>{label(point)}</option>)}
        </select>
      </>}
      <button type="button" className={cn(btn.text, 'text-xs')} onClick={() => setRevision(value => value + 1)}>{comparing ? 'Refresh' : 'Refresh history'}</button>
      {historyError && <span role="alert">Checkpoint history unavailable</span>}
      {comparing ? <span>Comparison only · Leave notes on Entire task</span> :
        <span>{baseline ? `Last reviewed ${baseline.slice(0, 7)}` : 'View every file to save a review point'}</span>}
    </div>
  )
  return { toolbar, comparing, diff: result?.key === key ? result.diff : undefined, error: result?.key === key ? result.error : undefined }
}
