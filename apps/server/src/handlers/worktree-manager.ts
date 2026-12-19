import { basename, dirname, join, relative, resolve } from 'node:path'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import type { Project, Task, WorktreeEntry } from '@anvil/protocol/types'
import type { HandlerRegistry } from '../handler-registry'
import type { TaskContext } from '../tasks/context'
import { taskOperationKind, withTaskOperation } from '../tasks/operations'
import { usesManagedWorktree } from '../tasks/checkout'
import { git } from '../git/command'
import { verifyTaskWorktree } from '../git/worktrees'

type Context = Pick<TaskContext, 'store' | 'gitDelivery' | 'agentProcesses'>

async function directoryBytes(path: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += await directoryBytes(child)
    else if (entry.isFile()) total += (await lstat(child)).size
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

export async function worktreeInventory(context: Context, project: Project, workspaceId: string, remove?: { taskId: string; branch: string }, guard?: () => void): Promise<WorktreeEntry[]> {
  const { store, agentProcesses } = context
  const root = join(store.getWorkspaceDirectory(workspaceId), 'worktrees')
  const entries: WorktreeEntry[] = []
  const listing = await git(project.path, ['worktree', 'list', '--porcelain', '-z'])
  for (const block of listing.stdout.split('\0\0').slice(1)) {
    const fields = block.split('\0')
    const path = resolve(fields[0].slice('worktree '.length))
    const taskId = basename(path)
    if (relative(root, dirname(path)) !== '' || !/^[a-zA-Z0-9_-]+$/.test(taskId) || (remove && remove.taskId !== taskId)) continue
    const branch = fields.find(line => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? ''
    const task = store.getTask(taskId)
    if (task && (task.workspaceId !== workspaceId || task.projectId !== project.id)) continue
    const row: WorktreeEntry = { taskId, path, branch, orphan: !task, title: task?.title ?? 'Orphaned checkout', bytes: null }
    entries.push(row)
    try {
      if ((await realpath(path)) !== join(await realpath(root), taskId)) throw Error('Linked directory')
      await verifyTaskWorktree(project.path, path, branch)
      if (!remove) row.bytes = await directoryBytes(path).catch(() => null)
      if (!branch || fields.some(field => field.startsWith('locked'))) throw Error('Detached or locked')
      if (task) {
        if (!usesManagedWorktree(task) || task.branchName !== branch) throw Error('Ownership changed')
        if (task.status === 'running' || task.status === 'pending' || task.mergeConflict || task.checks?.status === 'running' ||
          task.deliveryStatus === 'finalizing' || (!remove && taskOperationKind(store, taskId))) throw Error('In use')
        if (!task.settledAt && task.deliveryStatus !== 'approved') throw Error('Awaiting merge or archive')
      } else {
        const dir = (await git(path, ['rev-parse', '--absolute-git-dir'])).stdout.trim()
        if (await readFile(join(dir, 'anvil-owner'), 'utf8').catch(() => '') !== taskId) throw Error('Ownership unverified')
      }
      if ((await git(path, ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'])).stdout) throw Error('Uncommitted files')
      if (agentProcesses.isTaskActive(taskId)) throw Error('Agent running')
    } catch (error) {
      row.reason = error instanceof Error ? error.message : String(error)
    }
    if (remove) {
      if (row.reason) throw Error(row.reason)
      guard?.()
      if (branch !== remove.branch || (!task && store.getTask(taskId)) || store.getTask(taskId)?.checks?.status === 'running') {
        throw Error('Checkout changed. Refresh and retry.')
      }
      await git(project.path, ['worktree', 'remove', path])
    }
  }
  if (remove && !entries.length) throw Error('Worktree unavailable')
  return entries
}

export function cleanWorktree(context: Context, project: Project, workspaceId: string, input: { taskId: string; branch: string }): Promise<void> {
  const { store, gitDelivery } = context
  const clean = (check?: () => void) => gitDelivery.withRepoLock(project.path, async () => {
    await worktreeInventory(context, project, workspaceId, input, () => {
      check?.()
      if (!store.getProjects(workspaceId).some(item => item.id === project.id && item.path === project.path)) throw Error('Project changed')
    })
  })
  return store.getTask(input.taskId) ? withTaskOperation(store, input.taskId, 'cleanup', check => clean(check)) : clean()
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
  ipc.handle('projects:cleanWorktree', (input) => {
    const { project, workspaceId } = selected(input.projectId)
    return cleanWorktree(context, project, workspaceId, input)
  })
}
