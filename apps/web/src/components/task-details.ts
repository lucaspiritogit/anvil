import type { Issue, Task } from '@anvil/protocol/types'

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

export function tokenShares(task: Pick<Task, 'agentId' | 'inputTokens' | 'outputTokens' | 'cachedTokens'>): TokenShare[] {
  const input = task.agentId === 'codex' ? Math.max(0, task.inputTokens - task.cachedTokens) : task.inputTokens
  return [
    { key: 'input', label: 'Input', tokens: input },
    { key: 'output', label: 'Output', tokens: task.outputTokens },
    { key: 'cached', label: 'Cache read', tokens: task.cachedTokens }
  ]
}

export function checkoutLabel(task: Pick<Task, 'checkoutMode' | 'baseBranch'>): string {
  const mode = task.checkoutMode === 'local' ? 'Checkout' : 'Worktree'
  return task.baseBranch ? `${mode} · ${task.baseBranch}` : mode
}
