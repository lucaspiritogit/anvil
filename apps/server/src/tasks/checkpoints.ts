import { realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Task, TaskCheckpoint } from '@anvil/protocol/types'
import { git } from '../git/command'
import { workingTree } from '../git/snapshots'
import { commonGitDirectory, repositoryRoot } from '../git/repository'
import { parseNumstat } from '../git/commits'
import { usesManagedWorktree } from './checkout'
import type { TaskContext } from './context'

type Context = Pick<TaskContext, 'store' | 'gitDelivery'>
const identity = { name: 'Anvil', email: 'anvil@example.invalid' }
const ref = (task: Task) => 'refs/anvil/checkpoints/' + task.id
const read = async (cwd: string, ...args: string[]) => (await git(cwd, args)).stdout.trim()

async function isolated({ store, gitDelivery }: Context, task: Task): Promise<string> {
  const project = store.getProjects(task.workspaceId).find(p => p.id === task.projectId)
  const error = new Error('Files require an isolated task worktree on its original branch.')
  if (!project || !usesManagedWorktree(task) || !task.branchName || task.crewPattern) throw error
  const expected = gitDelivery.taskWorktreePath(task.id)
  if (resolve(task.cwd) !== resolve(expected)) throw error
  const cwd = await realpath(expected)
  if (cwd !== join(await realpath(dirname(expected)), task.id) || cwd !== await repositoryRoot(cwd)) throw error
  const common = await commonGitDirectory(cwd)
  if (common !== await commonGitDirectory(project.path) || common === await realpath(await read(cwd, 'rev-parse', '--absolute-git-dir')) ||
    await read(cwd, 'branch', '--show-current') !== task.branchName) throw error
  if (store.getTasks(task.workspaceId).some(t => t.id !== task.id && t.settledAt === undefined && resolve(t.cwd) === resolve(task.cwd))) throw error
  return cwd
}

async function snapshot(context: Context, task: Task) {
  const cwd = await isolated(context, task)
  const tree = await workingTree(cwd)
  const previous = (await git(cwd, ['rev-parse', '--verify', '-q', ref(task)], [0, 1])).stdout.trim()
  const head = await read(cwd, 'rev-parse', 'HEAD')
  if (previous && tree === await read(cwd, 'rev-parse', previous + '^{tree}')) return previous
  const commit = (await git(cwd, ['commit-tree', tree, '-p', head, ...(previous && previous !== head ? ['-p', previous] : []),
    '-m', 'Anvil checkpoint'], [0], {}, identity)).stdout.trim()
  await git(cwd, ['update-ref', ref(task), commit, previous])
  return commit
}

export async function captureCheckpoint(context: Context, task: Task, label: string): Promise<TaskCheckpoint> {
  const { store, gitDelivery } = context
  const commit = usesManagedWorktree(task) && task.branchName && !task.crewPattern && typeof gitDelivery.withRepoLock === 'function'
    ? await gitDelivery.withRepoLock(task.cwd, () => snapshot(context, task)).catch(error => {
      if (label === 'Manual') throw error
      return null
    })
    : null
  return store.saveCheckpoint(task, label, commit)
}

export async function removeCheckpointRef(context: Context, path: string, task: Task) {
  await context.gitDelivery.withRepoLock(path, async () => {
    await git(path, ['update-ref', '-d', ref(task)])
  })
}

export async function restoreFiles(context: Context, task: Task, target: TaskCheckpoint, check: () => Task) {
  const base = task.baseCommit
  const commit = target.commit
  if (!commit || !base || !task.branchName || !usesManagedWorktree(task) || task.deliveryStatus === 'approved') {
    throw Error('Only unshipped worktree checkpoints can restore files.')
  }
  return context.gitDelivery.withRepoLock(task.cwd, async () => {
    const cwd = await isolated(context, task)
    const head = await read(cwd, 'rev-parse', 'HEAD')
    if (task.headCommit && task.headCommit !== head) throw Error('The task branch has changed. Refresh the task before restoring.')
    if (await read(cwd, 'status', '--porcelain', '--untracked-files=all')) throw Error('Commit or move pending worktree edits before restoring files.')
    const tree = await read(cwd, 'rev-parse', commit + '^{tree}')
    const stats = parseNumstat(await read(cwd, 'diff', '--numstat', base, commit, '--'))
    const headCommit = (await git(cwd, ['commit-tree', tree, '-p', head, '-m', 'Restore Anvil checkpoint ' + target.label],
      [0], {}, identity)).stdout.trim()
    check()
    await git(cwd, ['read-tree', '-m', '-u', head, commit])
    try {
      check()
      await git(cwd, ['update-ref', 'refs/heads/' + task.branchName, headCommit, head])
    } catch (error) {
      await git(cwd, ['read-tree', '-m', '-u', commit, head])
      throw error
    }
    return context.store.updateTask(task.id, {
      ...stats, headCommit, checks: undefined, reviewedAt: undefined,
      ...(task.status === 'succeeded' ? { deliveryStatus: stats.filesChanged ? 'reviewable' as const : 'no_changes' as const } : {})
    })!
  })
}
