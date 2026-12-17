import { useState } from 'react'
import { budgetHold, budgetUsage } from '@anvil/protocol/budget'
import type { Task } from '@anvil/protocol/types'
import { formatCost, formatTokensCompact } from '../format'
import { useStore } from '../state/store'
import { btn } from '../ui'

export function SessionUsage({ task }: { task: Task }) {
  const tasks = useStore(state => state.tasks)
  const usage = budgetUsage(task, tasks)
  const costs = []
  if (usage.reported) costs.push(formatCost(usage.reported) + ' reported')
  if (usage.estimated) costs.push(formatCost(usage.estimated) + ' estimated')
  if (usage.missing && costs.length) costs.push('partial')
  const tokens = usage.tokens.toLocaleString() + (task.budget?.maxTokens ? ' / ' + task.budget.maxTokens.toLocaleString() : '')
  const description = ['Session and all its tasks', tokens + ' tokens', ...costs].join(' · ')
  return <span title={description} aria-label={description} className="text-xs tabular-nums text-dim @max-[640px]:hidden">
    {formatTokensCompact(usage.tokens)}{task.budget?.maxTokens ? ' / ' + formatTokensCompact(task.budget.maxTokens) : ''} tokens
    {costs.length > 0 && <span className="@max-[900px]:hidden"> · {costs.join(' · ')}</span>}
  </span>
}

export function BudgetPause({ task }: { task: Task }) {
  const tasks = useStore(state => state.tasks)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { reason, owner, limit } = budgetHold(task, tasks) ?? {}
  const paused = (task.error || task.deliveryError)?.startsWith('Budget paused')
  if (task.settledAt !== undefined || (!paused && !(task.kind === 'session' && reason))) return null
  const resume = paused && !reason && task.status === 'pending'

  async function act() {
    setBusy(true)
    setError('')
    try {
      if (resume) {
        await useStore.getState().steerTask(task.id, 'Continue the current assignment.')
      } else if (owner && limit) {
        const budget = { ...owner.budget }
        delete budget[limit]
        await window.anvil.tasks.updateBudget({ taskId: owner.id, budget })
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!reason && !resume) return null
  return <div role="status" className="flex shrink-0 items-center gap-3 px-5 py-1 text-xs text-soft">
    {error || reason || 'Ready to resume'}
    {(resume || (owner && limit)) && <button type="button" className={btn.ghost} disabled={busy} onClick={() => void act()}>
      {resume ? 'Resume stage' : owner?.kind === 'session' ? 'Remove session limit' : 'Remove task limit'}
    </button>}
  </div>
}
