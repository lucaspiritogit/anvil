import { taskDependencies } from '@anvil/protocol/task-dependencies'
import { checkoutBusy } from '../git/repository'
import { parseNumstat } from '../git/commits'
import type { Task } from '@anvil/protocol/types'
import { formatMemory } from '@anvil/protocol/session-memory'
import type { Store } from '../store'
import { git } from '../git/command'

export function sharedContext(store: Pick<Store, 'getTask' | 'getTaskReport'>, task: Task, upstream: Task[]) {
  if (!task.parentTaskId) return undefined
  const memory = formatMemory(store.getTask(task.parentTaskId)?.sessionNotes).slice(0, 4000)
  const reports = upstream.map(source => ({
    task: source.title,
    commit: source.headCommit,
    result: store.getTaskReport(source.id)?.slice(0, 2400)
  }))
  if (memory || reports.length) return JSON.stringify({ memory, reports })
}

export async function integrateCommits(path: string, commits: string[]): Promise<string> {
  if (!commits.length || commits.some(commit => !/^[a-f0-9]{40,64}$/.test(commit))) throw Error('A finalized commit is required')
  let current = commits[0]
  for (const next of commits.slice(1)) {
    if ((await git(path, ['merge-base', '--is-ancestor', next, current], [0, 1])).exitCode === 0) continue
    if ((await git(path, ['merge-base', '--is-ancestor', current, next], [0, 1])).exitCode === 0) {
      current = next
      continue
    }
    const result = await git(path, ['merge-tree', '--write-tree', '--name-only', current, next], [0, 1])
    const [tree, ...details] = result.stdout.trim().split('\n')
    if (result.exitCode) throw Error('Integration conflict in ' + details.slice(0, 5).join(' ').trim())
    current = (await git(path, ['commit-tree', tree, '-p', current, '-p', next, '-m', 'Combine Anvil task prerequisites'],
      [0], undefined, { name: 'Anvil', email: 'anvil@example.invalid' })).stdout.trim()
  }
  return current
}

export async function previewSquashGroup(path: string, commits: string[]) {
  let target = commits[0]
  for (const incoming of commits.slice(1)) {
    const merged = await integrateCommits(path, [target, incoming])
    if (merged === target) throw Error('This task is already included in the target. Refresh the ship queue.')
    target = (await git(path, ['commit-tree', merged + '^{tree}', '-p', target, '-m', 'Preview Anvil squash'],
      [0], undefined, { name: 'Anvil', email: 'anvil@example.invalid' })).stdout.trim()
  }
  return target
}

export async function dependencyBase(path: string, local: Task[]) {
  if (!local.length) return undefined
  return {
    branch: local[0].branchName ?? local[0].baseBranch ?? local[0].headCommit!,
    commit: await integrateCommits(path, local.map(source => source.headCommit!))
  }
}

export function checkShipDependencies(task: Task, find: (id: string) => Task | undefined, group = new Set<string>()) {
  const { reason, stale, local } = taskDependencies(task, find)
  if (reason) throw Error(reason)
  if (stale.length) throw Error('Rebase ' + task.title + ' on the updated prerequisite ' + stale[0].title + ' before shipping')
  const unshipped = local.filter(source => source.deliveryStatus === 'reviewable')
  for (const source of unshipped) {
    if (!group.has(source.id)) throw Error('Ship ' + source.title + ' before ' + task.title)
  }
  return unshipped
}

export function shipOrder(tasks: Task[], find: (id: string) => Task | undefined) {
  const group = new Set(tasks.map(task => task.id))
  const order = new Map<string, Task>()
  const visiting = new Set<string>()
  const visit = (task: Task) => {
    if (order.has(task.id)) return
    if (visiting.has(task.id)) throw Error('Circular task dependency')
    visiting.add(task.id)
    for (const source of checkShipDependencies(task, find, group)) visit(source)
    order.set(task.id, task)
    visiting.delete(task.id)
  }
  for (const task of tasks) visit(task)
  return [...order.values()]
}

export async function rebaseWorktree(path: string, task: Pick<Task, 'headCommit' | 'baseCommit' | 'branchName'>, commit: string, check: () => void) {
  if (!task.baseCommit || !task.headCommit || !task.branchName || !/^[a-f0-9]{40,64}$/.test(task.baseCommit)) {
    throw Error('A finalized worktree is required')
  }
  if (await checkoutBusy(path)) throw Error('Finish local changes before rebasing')
  const head = (await git(path, ['rev-parse', 'HEAD'])).stdout.trim()
  const current = (await git(path, ['branch', '--show-current'])).stdout.trim()
  if (head !== task.headCommit || current !== task.branchName) throw Error('The branch changed since review')
  check()
  try {
    await git(path, ['-c', 'rebase.updateRefs=false', '-c', 'rebase.autoStash=false', 'rebase', '--onto', commit, task.baseCommit])
  } catch (error) {
    if (await checkoutBusy(path) === 'operation') await git(path, ['rebase', '--abort'])
    throw error
  }
  const headCommit = (await git(path, ['rev-parse', 'HEAD'])).stdout.trim()
  const stats = parseNumstat((await git(path, ['diff', '--numstat', commit, headCommit, '--'])).stdout)
  return { ...stats, headCommit, baseCommit: commit }
}
