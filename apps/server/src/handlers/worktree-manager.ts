import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import type { Project, Task, WorktreeEntry, WorktreeSoftBlocker } from '@anvil/protocol/types'
import type { HandlerRegistry } from '../handler-registry'
import type { TaskContext } from '../tasks/context'
import { taskOperationKind, withTaskOperation } from '../tasks/operations'
import { usesManagedWorktree } from '../tasks/checkout'
import { git } from '../git/command'
import { status } from '../git/repository'
import { verifyTaskWorktree } from '../git/worktrees'

type Context = Pick<TaskContext, 'store' | 'gitDelivery' | 'agentProcesses'>

const missing = (error: NodeJS.ErrnoException): undefined => {
  if (error.code !== 'ENOENT') throw error
}

async function directoryBytes(path: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true }).catch(missing) ?? []) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += await directoryBytes(child)
    else if (entry.isFile()) total += (await lstat(child).catch(missing))?.size ?? 0
  }
  return total
}

export function cleanupDue(project: Project, task: Task, now: number): boolean {
  const profile = project.worktreeProfile
  if (!profile || profile.cleanup === 'manual' || task.status === 'running' || task.status === 'pending' ||
    task.checks?.status === 'running' || task.mergeConflict || task.deliveryStatus === 'finalizing') return false
  const since = profile.cleanup === 'archive' ? task.settledAt
    : task.deliveryStatus === 'approved' ? task.reviewedAt : undefined
  return since !== undefined && since + profile.retainDays * 86400000 <= now
}

interface ManagedCheckout {
  taskId: string
  path: string
  branch: string
  head: string
  locked: boolean
  task?: Task
}

async function managedCheckouts({ store }: Context, project: Project, workspaceId: string): Promise<ManagedCheckout[]> {
  const root = join(store.getWorkspaceDirectory(workspaceId), 'worktrees')
  const repository = await status(project.path)
  if (!repository.pathExists) throw Error(`The project folder is missing: ${project.path}`)
  if (!repository.gitAvailable) throw Error('Git could not run in the project folder. Check that Git is installed and the folder is readable.')
  if (!repository.isRepository) {
    if (!existsSync(join(project.path, '.git')) && !store.getTasks(workspaceId).some(task =>
      task.projectId === project.id && usesManagedWorktree(task) && existsSync(join(root, task.id)))) return []
    throw Error(`Git cannot read the project repository: ${project.path}`)
  }
  const roots = [root, await realpath(root).catch(() => root)]
  const listing = await git(project.path, ['worktree', 'list', '--porcelain', '-z'])
  return listing.stdout.split('\0\0').slice(1).flatMap(block => {
    const fields = block.split('\0')
    if (!fields[0].startsWith('worktree ')) return []
    const value = (prefix: string) => fields.find(line => line.startsWith(prefix))?.slice(prefix.length) ?? ''
    const path = resolve(value('worktree '))
    const taskId = basename(path)
    if (!roots.some(item => relative(item, dirname(path)) === '') || !/^[a-zA-Z0-9_-]+$/.test(taskId)) return []
    const task = store.getTask(taskId)
    if (task && (task.workspaceId !== workspaceId || task.projectId !== project.id)) return []
    return [{ taskId, path, branch: value('branch refs/heads/'), head: value('HEAD '),
      locked: fields.some(line => line === 'locked' || line.startsWith('locked ')), task }]
  })
}

async function requireDirectory({ taskId, path }: ManagedCheckout): Promise<void> {
  const target = await realpath(path).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT' ? Error('The worktree folder is missing') : error
  })
  if (target !== join(await realpath(dirname(path)), taskId)) throw Error('The worktree folder links to another directory')
}

async function requireOwnership(project: Project, { taskId, path, branch, locked, task }: ManagedCheckout): Promise<void> {
  if (!existsSync(join(path, '.git'))) throw Error('The worktree folder is no longer a Git checkout')
  await verifyTaskWorktree(project.path, path, branch)
  if (locked) throw Error('The worktree is locked')
  if (!branch) throw Error('The worktree is not on a branch')
  if (task) {
    if (!usesManagedWorktree(task) || task.branchName !== branch) throw Error('The worktree does not match its task branch')
    return
  }
  const dir = (await git(path, ['rev-parse', '--absolute-git-dir'])).stdout.trim()
  if (await readFile(join(dir, 'anvil-owner'), 'utf8').catch(() => '') !== taskId) throw Error('Ownership unverified')
}

async function uncommittedChanges({ path, head }: ManagedCheckout): Promise<{ count: number; fingerprint: string }> {
  const output = (await git(path, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none'])).stdout
  const changes = output.split('\0').filter(Boolean)
  const stats = await Promise.all(changes.map(async change => {
    const file = change.split(' ').slice(change[0] === '?' ? 1 : change[0] === 'u' ? 10 : 8).join(' ')
    const stat = await lstat(join(path, file)).catch(() => undefined)
    return stat ? [stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(':') : ''
  }))
  return { count: changes.length, fingerprint: createHash('sha256').update(JSON.stringify([head, changes, stats])).digest('hex') }
}

function taskBlocker({ store }: Context, task: Task, removing: boolean): string | undefined {
  if (task.status === 'running') return 'The task is running'
  if (task.status === 'pending') return 'The task is pending'
  if (task.deliveryStatus === 'finalizing') return 'The task is finalizing its changes'
  if (task.checks?.status === 'running') return 'Checks are running'
  if (task.mergeConflict || task.deliveryStatus === 'merge_conflict') return 'The task has an unresolved merge conflict'
  if (!removing && taskOperationKind(store, task.id)) return 'Another task operation is in progress'
  return undefined
}

async function inspectCheckout(context: Context, project: Project, checkout: ManagedCheckout, removing = false): Promise<WorktreeEntry> {
  const { store, agentProcesses } = context
  const { taskId, path, branch } = checkout
  let blocker: string | undefined
  let changes = { count: 0, fingerprint: '' }
  try {
    await requireDirectory(checkout)
    await requireOwnership(project, checkout)
    changes = await uncommittedChanges(checkout)
  } catch (error) {
    blocker = error instanceof Error ? error.message : String(error)
  }
  const task = store.getTask(taskId)
  const active = agentProcesses.isTaskActive(taskId)
  if (task?.branchName !== checkout.task?.branchName) blocker ??= 'Checkout changed. Refresh and retry.'
  blocker = (task && taskBlocker(context, task, removing)) ?? (active ? 'An agent is running' : blocker)
  const softBlockers: WorktreeSoftBlocker[] = []
  if (task && !task.settledAt && task.deliveryStatus !== 'approved') softBlockers.push('awaiting')
  if (changes.count) softBlockers.push('uncommitted')
  return {
    taskId, path, branch, orphan: !task, title: task?.title ?? 'Orphaned checkout',
    state: active || task?.status === 'running' ? 'running' : blocker ? 'blocked' : changes.count ? 'uncommitted' : 'clean',
    ...(blocker ? { blocker } : {}), softBlockers, uncommittedFiles: changes.count, fingerprint: changes.fingerprint
  }
}

export async function worktreeInventory(context: Context, project: Project, workspaceId: string): Promise<WorktreeEntry[]> {
  const entries: WorktreeEntry[] = []
  for (const checkout of await managedCheckouts(context, project, workspaceId)) entries.push(await inspectCheckout(context, project, checkout))
  return entries
}

async function managedCheckout(context: Context, project: Project, workspaceId: string, taskId: string): Promise<ManagedCheckout> {
  const checkout = (await managedCheckouts(context, project, workspaceId)).find(item => item.taskId === taskId)
  if (!checkout) throw Error('Worktree unavailable')
  return checkout
}

export async function worktreeSize(context: Context, project: Project, workspaceId: string, taskId: string): Promise<number> {
  const checkout = await managedCheckout(context, project, workspaceId, taskId)
  await requireDirectory(checkout)
  return directoryBytes(checkout.path)
}

type CleanInput = Omit<IpcRequests['projects:cleanWorktree'], 'projectId'>

export async function cleanWorktree(context: Context, project: Project, workspaceId: string, input: CleanInput): Promise<void> {
  const { store, gitDelivery } = context
  const accepted = input.accept ?? []
  if (accepted.length && !input.fingerprint) throw Error('Refresh the worktree list before deleting this checkout.')
  const clean = (check?: () => void) => gitDelivery.withRepoLock(project.path, async () => {
    const checkout = await managedCheckout(context, project, workspaceId, input.taskId)
    const entry = await inspectCheckout(context, project, checkout, true)
    if (entry.blocker) throw Error(entry.blocker)
    const refused = entry.softBlockers.filter(item => !accepted.includes(item))
    if (refused.length) throw Error(refused.map(item => item === 'uncommitted' ? 'Uncommitted files' : 'Awaiting merge or archive').join('. '))
    check?.()
    if (!store.getProjects(workspaceId).some(item => item.id === project.id && item.path === project.path)) throw Error('Project changed')
    if (entry.branch !== input.branch || (input.fingerprint !== undefined && entry.fingerprint !== input.fingerprint) || (!check && !entry.orphan)) {
      throw Error('Checkout changed. Refresh and retry.')
    }
    await git(project.path, ['worktree', 'remove', ...(entry.softBlockers.includes('uncommitted') ? ['--force'] : []), checkout.path])
  })
  await managedCheckout(context, project, workspaceId, input.taskId)
  await (store.getTask(input.taskId) ? withTaskOperation(store, input.taskId, 'cleanup', check => clean(check)) : clean())
}

export function registerWorktrees(ipc: HandlerRegistry, context: Context): void {
  const selected = (id: string) => {
    const workspaceId = context.store.getActiveWorkspace().id
    const project = context.store.getProjects(workspaceId).find(item => item.id === id)
    if (!project) throw Error('Project unavailable')
    return { project, workspaceId }
  }
  ipc.handle('projects:worktrees', (id) => {
    const { project, workspaceId } = selected(id)
    return worktreeInventory(context, project, workspaceId)
  })
  ipc.handle('projects:worktreeSize', ({ projectId, taskId }) => {
    const { project, workspaceId } = selected(projectId)
    return worktreeSize(context, project, workspaceId, taskId)
  })
  ipc.handle('projects:cleanWorktree', (input) => {
    const { project, workspaceId } = selected(input.projectId)
    return cleanWorktree(context, project, workspaceId, input)
  })
}
