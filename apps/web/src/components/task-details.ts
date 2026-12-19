import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import type { Issue, Task, TaskTurnUsage } from '@anvil/protocol/types'

export function inputMix(input: number, cached: number, output: number, total: number) {
  const fresh = Math.max(0, Math.min(input, total - output - cached))
  return { fresh, cacheShare: fresh + cached ? cached / (fresh + cached) : null }
}

export function usageByStage(turns: TaskTurnUsage[]) {
  const rows = new Map<string, { name: string; total: number; turns: number; cost: number | null }>()
  for (const turn of turns) {
    const name = turn.stage ?? (turn.workerId ? 'Crew' : 'Other turns')
    const row = rows.get(name) ?? { name, total: 0, turns: 0, cost: null }
    row.total += turn.totalTokens
    row.turns++
    if (turn.costUsd !== null) row.cost = (row.cost ?? 0) + turn.costUsd
    rows.set(name, row)
  }
  return [...rows.values()]
}

export interface PlanProgress {
  done: number
  total: number
}

export interface PatchFileStat {
  path: string
  status: 'A' | 'M' | 'D' | 'R'
  additions: number
  deletions: number
}

export interface TokenShare {
  key: 'input' | 'output' | 'cached'
  label: string
  tokens: number
}

export function planProgress(issues: readonly Pick<Issue, 'status'>[] | undefined): PlanProgress | null {
  if (!issues?.length) return null
  return { done: issues.filter((issue) => issue.status === 'complete').length, total: issues.length }
}

export function planProgressLabel(plan: PlanProgress | null): string {
  return plan ? `Plan ${plan.done}/${plan.total}` : 'Details'
}

function unquote(path: string): string {
  return path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path
}

export function patchFileStats(patch: string): PatchFileStat[] {
  const files: PatchFileStat[] = []
  let current: PatchFileStat | null = null
  let inHunk = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line)
      current = { path: unquote(match?.[2] ?? line.slice(11)), status: 'M', additions: 0, deletions: 0 }
      files.push(current)
      inHunk = false
      continue
    }
    if (!current) continue
    if (!inHunk) {
      if (line.startsWith('new file mode')) current.status = 'A'
      else if (line.startsWith('deleted file mode')) current.status = 'D'
      else if (line.startsWith('rename to ')) { current.status = 'R'; current.path = unquote(line.slice(10)) }
      else if (line.startsWith('+++ b/')) current.path = unquote(line.slice(6))
      else if (line.startsWith('@@')) inHunk = true
      continue
    }
    if (line.startsWith('+')) current.additions++
    else if (line.startsWith('-')) current.deletions++
  }
  return files
}

export function tokenShares(task: Pick<Task, 'agentId' | 'inputTokens' | 'outputTokens' | 'cachedTokens'> & Partial<Pick<Task, 'totalTokens'>>): TokenShare[] {
  const input = task.totalTokens === undefined
    ? agentCapabilities(task.agentId).cachedInputIncluded ? Math.max(0, task.inputTokens - task.cachedTokens) : task.inputTokens
    : inputMix(task.inputTokens, task.cachedTokens, task.outputTokens, task.totalTokens).fresh
  return [
    { key: 'input', label: 'Input', tokens: input },
    { key: 'output', label: 'Output', tokens: task.outputTokens },
    { key: 'cached', label: 'Cached input', tokens: task.cachedTokens }
  ]
}

export function checkoutLabel(task: Pick<Task, 'checkoutMode' | 'baseBranch'>): string {
  const mode = task.checkoutMode === 'local' ? 'Checkout' : 'Worktree'
  return task.baseBranch ? `${mode} · ${task.baseBranch}` : mode
}
