import type { Task } from './types'

export interface RunBudgetSettings {
  maxTokens?: number
  maxUsd?: number
  maxWorkers?: number
  maxIterations?: number
  usdPerMillion?: number
}

export function budgetUsage(task: Task, tasks: Task[]) {
  const members = task.kind === 'session'
    ? [task, ...tasks.filter(item => item.parentTaskId === task.id && item.workspaceId === task.workspaceId)]
    : [task]
  let tokens = 0
  let reported = 0
  let estimated = 0
  let missing = false
  for (const member of members) {
    tokens += member.totalTokens
    if (member.costUsd !== null) reported += member.costUsd
    const unpriced = member.costUsd === null ? member.totalTokens : member.unpricedTokens ?? 0
    if (unpriced && task.budget?.usdPerMillion) estimated += unpriced * task.budget.usdPerMillion / 1_000_000
    else if (unpriced) missing = true
  }
  return { tokens, reported, estimated, missing }
}

export function budgetReason(task: Task, tasks: Task[], starting?: Set<string>): string | undefined {
  return budgetHold(task, tasks, starting)?.reason
}

export function budgetHold(task: Task, tasks: Task[], starting?: Set<string>): {
  owner: Task
  limit?: 'maxTokens' | 'maxUsd' | 'maxIterations'
  reason: string
} | undefined {
  const parent = task.parentTaskId ? tasks.find(item => item.id === task.parentTaskId && item.workspaceId === task.workspaceId) : undefined
  for (const owner of [task, parent]) {
    if (!owner?.budget) continue
    const limits = owner.budget
    const name = owner.kind === 'session' ? 'Session' : 'Task'
    const usage = budgetUsage(owner, tasks)
    if (limits.maxTokens && usage.tokens >= limits.maxTokens) return { owner, limit: 'maxTokens', reason: name + ' token limit reached' }
    if (limits.maxUsd && usage.missing) return { owner, limit: 'maxUsd', reason: name + ' cost unavailable. The provider did not report a price.' }
    if (limits.maxUsd && usage.reported + usage.estimated >= limits.maxUsd) return { owner, limit: 'maxUsd', reason: name + ' USD limit reached' }
    if (limits.maxIterations && (task.factoryRun?.iterations ?? 0) >= limits.maxIterations) return { owner, limit: 'maxIterations', reason: name + ' factory iteration limit reached' }
    if (owner === parent && limits.maxWorkers && (task.status !== 'running' || task.deliveryStatus === 'preparing')) {
      const workers = tasks.filter(item => item.parentTaskId === owner.id && item.id !== task.id && item.status === 'running' &&
        (item.deliveryStatus !== 'preparing' || starting?.has(item.id)))
      if (workers.length >= limits.maxWorkers) return { owner, reason: 'Waiting for a free session worker' }
    }
  }
}
