import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { temporaryTaskBranch } from '@anvil/protocol/task-branch'
import type { FinalizedCheckout, FinalizeOptions, GitContext, PreparedCheckout } from './types'
import { git } from './command'
import { withRepoLock, repositoryRoot, commonGitDirectory, branchCheckout, checkoutBusy, requireBranchName } from './repository'
import { commitCheckout, createInitialCommit } from './commits'

export function taskWorktree(context: GitContext, taskId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(taskId)) {
    throw new Error('Invalid task ID')
  }
  const root = typeof context.worktreesRoot === 'string' ? context.worktreesRoot : context.worktreesRoot(taskId)
  return join(root, taskId)
}

/** Called only after deletion or settlement, once the agent has stopped. */
export async function releaseWorktree(
  context: GitContext,
  taskId: string,
  projectPath?: string,
  expectedBranch?: string
): Promise<void> {
  const worktree = taskWorktree(context, taskId)
  await releaseShipCheckout(context, taskId)
  try {
    // Older callers only know the task ID. Keep their worktree cleanup working
    // until lifecycle code can supply the persisted repository and branch.
    if (projectPath === undefined || expectedBranch === undefined) {
      if (!existsSync(worktree)) return
      await withRepoLock(context, worktree, async () => {
        if (existsSync(worktree)) {
          const commonDir = (await git(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trim()
          await git(commonDir, ['worktree', 'remove', '--force', worktree])
        }
      })
      return
    }

    const repoRoot = await repositoryRoot(projectPath)
    await withRepoLock(context, repoRoot, async () => {
      if (existsSync(worktree)) {
        await verifyTaskWorktree(repoRoot, worktree, expectedBranch)
        // Windows cannot remove the working directory of the Git process itself.
        const commonDir = (await git(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trim()
        await git(commonDir, ['worktree', 'remove', '--force', worktree])
      }
    })
  } catch (error) {
    console.warn(`Could not clean up task worktree for ${taskId}:`, error)
  }
}

export async function verifyTaskWorktree(repoRoot: string, worktree: string, branchName: string): Promise<void> {
  const root = await repositoryRoot(worktree)
  if (root !== await realpath(worktree) || await commonGitDirectory(repoRoot) !== await commonGitDirectory(worktree)) {
    throw new Error('The task worktree does not belong to this repository. No files were changed.')
  }
  if ((await git(worktree, ['branch', '--show-current'])).stdout.trim() !== branchName) {
    throw new Error('The task worktree switched away from the task branch. No files were changed.')
  }
}

async function taskCwd(projectPath: string, repoRoot: string, worktree: string): Promise<string> {
  const cwd = join(worktree, relative(repoRoot, await realpath(projectPath)))
  await mkdir(cwd, { recursive: true })
  return cwd
}

export async function prepareBranch(
  context: GitContext,
  projectPath: string,
  taskId: string,
  check: () => void = () => {},
  base?: { commit: string; branch: string }
): Promise<PreparedCheckout> {
  const repoRoot = await repositoryRoot(projectPath)
  return withRepoLock(context, repoRoot, async () => {
    check()
    const head = await git(repoRoot, ['rev-parse', '--verify', 'HEAD'], [0, 128])
    const initializedRepository = head.exitCode !== 0
    if (initializedRepository) {
      check()
      const branchRef = (await git(repoRoot, ['symbolic-ref', 'HEAD'])).stdout.trim()
      await createInitialCommit(repoRoot, branchRef)
    }
    const baseCommit = base?.commit ?? (await git(repoRoot, ['rev-parse', 'HEAD'])).stdout.trim()
    const baseBranch = base?.branch ?? ((await git(repoRoot, ['branch', '--show-current'])).stdout.trim() || baseCommit)
    const branchName = temporaryTaskBranch(taskId)
    check()
    const worktree = taskWorktree(context, taskId)
    await mkdir(dirname(taskWorktree(context, taskId)), { recursive: true })
    await git(repoRoot, ['worktree', 'add', '-b', branchName, worktree, baseCommit])
    return { cwd: await taskCwd(projectPath, repoRoot, worktree), baseCommit, baseBranch, branchName, initializedRepository }
  })
}

/** Reuse the same worktree across issues, completion, restart and follow-ups. */
export async function checkoutBranch(
  context: GitContext,
  projectPath: string,
  taskId: string,
  branchName: string,
  baseBranch?: string,
  check: () => void = () => {}
): Promise<PreparedCheckout> {
  const repoRoot = await repositoryRoot(projectPath)
  return withRepoLock(context, repoRoot, async () => {
    check()
    const worktree = taskWorktree(context, taskId)
    const current = (await git(repoRoot, ['branch', '--show-current'])).stdout.trim()
    if (!existsSync(worktree)) {
      await mkdir(dirname(taskWorktree(context, taskId)), { recursive: true })
      await git(repoRoot, ['worktree', 'prune'])
      check()
      await git(repoRoot, ['worktree', 'add', worktree, branchName])
    }
    await verifyTaskWorktree(repoRoot, worktree, branchName)
    return {
      cwd: await taskCwd(projectPath, repoRoot, worktree), branchName, baseBranch: baseBranch ?? current,
      baseCommit: (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim(), initializedRepository: false
    }
  })
}

/** Manual rebase uses the task's retained worktree while rewriting its branch. */
export async function createRebaseWorktree(
  context: GitContext,
  projectPath: string,
  taskId: string,
  branchName: string,
  check: () => void
): Promise<string> {
  const worktreePath = taskWorktree(context, taskId)
  if (existsSync(worktreePath)) {
    await verifyTaskWorktree(projectPath, worktreePath, branchName)
    if ((await git(worktreePath, ['status', '--porcelain=v1', '--untracked-files=all'])).stdout.trim()) {
      throw new Error('Commit or stash changes in the task worktree before rebasing.')
    }
    return worktreePath
  }
  await mkdir(dirname(taskWorktree(context, taskId)), { recursive: true })
  check()
  await git(projectPath, ['worktree', 'prune'], [0, 1, 128])
  check()
  await git(projectPath, ['worktree', 'add', worktreePath, branchName])
  return worktreePath
}

/** Current commit of the task worktree, or null when there is none to read.
 * Runs synchronously so turn-end recording stays ordered with the exit event. */
export function worktreeHead(context: GitContext, taskId: string): string | null {
  const worktree = taskWorktree(context, taskId)
  if (!existsSync(worktree)) {
    return null
  }
  try {
    const head = execFileSync('git', ['-C', worktree, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    return head.trim() || null
  } catch {
    return null
  }
}

export function crewCheckoutPath(context: GitContext, ownerTaskId: string, name: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Invalid crew checkout name')
  return join(dirname(taskWorktree(context, ownerTaskId)), `${ownerTaskId}-${name}`)
}

const SHIP_CHECKOUT = 'ship'

export interface ShipCheckout {
  path: string
  cwd: string
  syncCwd: string
  managed: boolean
}

export async function prepareShipCheckout(
  context: GitContext,
  projectPath: string,
  taskId: string,
  targetBranch: string,
  check: () => void = () => {}
): Promise<ShipCheckout> {
  const shipPath = crewCheckoutPath(context, taskId, SHIP_CHECKOUT)
  const repoRoot = await repositoryRoot(projectPath)
  requireBranchName(targetBranch)
  try {
    await git(repoRoot, ['check-ref-format', `refs/heads/${targetBranch}`])
  } catch {
    throw new Error(`${JSON.stringify(targetBranch)} is not a valid ship target branch. Choose another branch in the project settings.`)
  }
  await mkdir(dirname(shipPath), { recursive: true })
  return withRepoLock(context, repoRoot, async () => {
    check()
    const local = await git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${targetBranch}`], [0, 1])
    if (local.exitCode !== 0) {
      const remote = await git(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${targetBranch}^{commit}`], [0, 1])
      if (remote.exitCode !== 0) {
        throw new Error(`The ship target branch ${targetBranch} does not exist in this project. Choose another branch in the project settings.`)
      }
      await git(repoRoot, ['branch', '--track', '--end-of-options', targetBranch, `refs/remotes/origin/${targetBranch}`])
    }
    await git(repoRoot, ['worktree', 'prune'], [0, 1, 128])
    let existing = await branchCheckout(repoRoot, targetBranch)
    if (existing && basename(existing).endsWith(`-${SHIP_CHECKOUT}`) && dirname(existing) === await realpath(dirname(shipPath))) {
      await git(repoRoot, ['worktree', 'remove', '--force', existing])
      existing = null
    }
    const home = existing ? await taskCwd(projectPath, repoRoot, existing) : undefined
    if (home && !await checkoutBusy(existing!)) return { path: existing!, cwd: home, syncCwd: home, managed: false }
    if (existsSync(shipPath)) await git(repoRoot, ['worktree', 'remove', '--force', shipPath], [0, 128])
    check()
    if (existing) {
      const tip = (await git(repoRoot, ['rev-parse', '--verify', `refs/heads/${targetBranch}^{commit}`])).stdout.trim()
      await git(repoRoot, ['worktree', 'add', '--detach', shipPath, tip])
    } else {
      await git(repoRoot, ['worktree', 'add', '--end-of-options', shipPath, targetBranch])
    }
    const path = await realpath(shipPath)
    const cwd = await taskCwd(projectPath, repoRoot, path)
    return { path, cwd, syncCwd: home ?? cwd, managed: true }
  })
}

export async function releaseShipCheckout(context: GitContext, taskId: string): Promise<void> {
  const shipPath = crewCheckoutPath(context, taskId, SHIP_CHECKOUT)
  if (!existsSync(shipPath)) return
  try {
    await withRepoLock(context, shipPath, async () => {
      if (!existsSync(shipPath)) return
      const commonDir = (await git(shipPath, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trim()
      await git(commonDir, ['worktree', 'remove', '--force', shipPath])
    })
  } catch (error) {
    console.warn(`Could not clean up the ship checkout for ${taskId}:`, error)
  }
}

export interface CrewCheckout {
  /** The worktree root. */
  path: string
  /** The project folder inside it, which differs from the root for projects in a subfolder. */
  cwd: string
  branchName?: string
}

/** A disposable detached checkout of one commit, for agents that inspect a task without editing it. */
export async function addInspectionWorktree(
  context: GitContext,
  projectPath: string,
  ownerTaskId: string,
  name: string,
  commit: string,
  check: () => void = () => {}
): Promise<CrewCheckout> {
  const path = crewCheckoutPath(context, ownerTaskId, name)
  const repoRoot = await repositoryRoot(projectPath)
  await mkdir(dirname(path), { recursive: true })
  await withRepoLock(context, repoRoot, async () => {
    check()
    if (existsSync(path)) await git(repoRoot, ['worktree', 'remove', '--force', path], [0, 128])
    await git(repoRoot, ['worktree', 'prune'], [0, 1, 128])
    check()
    await git(repoRoot, ['worktree', 'add', '--detach', path, commit])
  })
  return { path, cwd: await taskCwd(projectPath, repoRoot, path) }
}

/** A writable worktree on its own branch, for crew workers that build in parallel. */
export async function addWorkerWorktree(
  context: GitContext,
  projectPath: string,
  ownerTaskId: string,
  name: string,
  baseCommit: string,
  check: () => void = () => {}
): Promise<CrewCheckout> {
  const path = crewCheckoutPath(context, ownerTaskId, name)
  const branchName = temporaryTaskBranch(`${ownerTaskId}-${name}`)
  const repoRoot = await repositoryRoot(projectPath)
  await mkdir(dirname(path), { recursive: true })
  await withRepoLock(context, repoRoot, async () => {
    check()
    if (existsSync(path)) await git(repoRoot, ['worktree', 'remove', '--force', path], [0, 128])
    await git(repoRoot, ['worktree', 'prune'], [0, 1, 128])
    check()
    await git(repoRoot, ['worktree', 'add', '-B', branchName, path, baseCommit])
  })
  return { path, cwd: await taskCwd(projectPath, repoRoot, path), branchName }
}

export async function commitWorkerWorktree(
  context: GitContext,
  projectPath: string,
  ownerTaskId: string,
  name: string,
  baseCommit: string,
  message: string,
  options: FinalizeOptions = {}
): Promise<FinalizedCheckout> {
  const path = crewCheckoutPath(context, ownerTaskId, name)
  const repoRoot = await repositoryRoot(projectPath)
  return withRepoLock(context, repoRoot, async () => commitCheckout(path, baseCommit, message, options))
}

export async function removeCrewCheckout(context: GitContext, projectPath: string, ownerTaskId: string, name: string, deleteBranch = false): Promise<void> {
  const path = crewCheckoutPath(context, ownerTaskId, name)
  const repoRoot = await repositoryRoot(projectPath)
  await withRepoLock(context, repoRoot, async () => {
    if (existsSync(path)) await git(repoRoot, ['worktree', 'remove', '--force', path], [0, 128])
    await git(repoRoot, ['worktree', 'prune'], [0, 1, 128])
    if (deleteBranch) await git(repoRoot, ['branch', '-D', temporaryTaskBranch(`${ownerTaskId}-${name}`)], [0, 1])
  })
}

/** Moves the task branch to another commit, e.g. the winning best-of-N candidate. */
export async function resetTaskWorktree(context: GitContext, projectPath: string, taskId: string, commit: string): Promise<void> {
  const worktree = taskWorktree(context, taskId)
  const repoRoot = await repositoryRoot(projectPath)
  await withRepoLock(context, repoRoot, async () => {
    await git(worktree, ['reset', '--hard', commit])
    await git(worktree, ['clean', '-fd'])
  })
}

export type TaskMergeResult = { status: 'merged'; headCommit: string } | { status: 'conflicted'; files: string[] }

/** Merges a crew worker's branch into the task branch, leaving conflicts in place for a repair agent. */
export async function mergeIntoTaskWorktree(context: GitContext, projectPath: string, taskId: string, branch: string, message: string, checkout?: string): Promise<TaskMergeResult> {
  const worktree = checkout ? crewCheckoutPath(context, taskId, checkout) : taskWorktree(context, taskId)
  const repoRoot = await repositoryRoot(projectPath)
  return withRepoLock(context, repoRoot, async () => {
    const merged = await git(worktree, ['merge', '--no-ff', '-m', message, branch], [0, 1])
    if (merged.exitCode === 0) return { status: 'merged', headCommit: (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim() }
    const files = (await git(worktree, ['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').map((line) => line.trim()).filter(Boolean)
    if (!files.length) throw new Error(merged.stderr.trim() || merged.stdout.trim() || `Could not merge ${branch}`)
    return { status: 'conflicted', files }
  })
}

/** Commits a merge a repair agent resolved; returns the files still unmerged, if any. */
export async function concludeTaskMerge(context: GitContext, projectPath: string, taskId: string, checkout?: string): Promise<{ unresolved: string[]; headCommit: string }> {
  const worktree = checkout ? crewCheckoutPath(context, taskId, checkout) : taskWorktree(context, taskId)
  const repoRoot = await repositoryRoot(projectPath)
  return withRepoLock(context, repoRoot, async () => {
    const unresolved = (await git(worktree, ['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').map((line) => line.trim()).filter(Boolean)
    if (unresolved.length) return { unresolved, headCommit: '' }
    const merging = (await git(worktree, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], [0, 1])).exitCode === 0
    if (merging) {
      await git(worktree, ['add', '--all'])
      await git(worktree, ['commit', '--no-edit'])
    }
    return { unresolved: [], headCommit: (await git(worktree, ['rev-parse', 'HEAD'])).stdout.trim() }
  })
}

export async function changeDiff(projectPath: string, from: string, to: string, maxPatchChars: number): Promise<{ stat: string; patch?: string }> {
  const repoRoot = await repositoryRoot(projectPath)
  const range = `${from}..${to}`
  const stat = (await git(repoRoot, ['diff', '--stat=120', '--no-color', range])).stdout.trim()
  const patch = (await git(repoRoot, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', range])).stdout
  return { stat, ...(patch.length <= maxPatchChars ? { patch } : {}) }
}

export async function changedFiles(projectPath: string, from: string, to: string): Promise<string[]> {
  const repoRoot = await repositoryRoot(projectPath)
  return (await git(repoRoot, ['diff', '--name-only', `${from}..${to}`])).stdout.split('\n').map((line) => line.trim()).filter(Boolean)
}
