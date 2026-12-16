import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import type { ProjectGitStatus, ProjectBranches } from '@anvil/protocol/types'
import type { GitContext } from './types'
import { git } from './command'
import { temporaryTaskBranchPrefix } from '@anvil/protocol/task-branch'

export async function repositoryRoot(projectPath: string): Promise<string> {
  const result = await git(projectPath, ['rev-parse', '--show-toplevel'])
  return realpath(result.stdout.trim())
}

export async function ensureWorktreeRepository(context: GitContext, projectPath: string, check: () => void): Promise<string> {
  const directory = await realpath(projectPath)
  return withLock(context, `init:${directory}`, async () => {
    const result = await git(directory, ['rev-parse', '--show-toplevel'], [0, 128], { LC_ALL: 'C' })
    if (result.exitCode === 0) return realpath(result.stdout.trim())
    if (!result.stderr.startsWith('fatal: not a git repository (or any')) {
      throw new Error(result.stderr.trim())
    }
    const metadata = await lstat(join(directory, '.git')).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (metadata) throw new Error('The project contains invalid Git metadata. Check the .git file or directory.')
    check()
    await git(directory, ['init'])
    return repositoryRoot(directory)
  })
}

export async function commonGitDirectory(projectPath: string): Promise<string> {
  const result = await git(projectPath, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return realpath(result.stdout.trim())
}

/**
 * Resolves whether a project folder is inside a Git work tree. Never throws:
 * a folder without Git, or a machine without the `git` binary, has to keep
 * working with the Git flow skipped rather than failing the task.
 */
export async function status(projectPath: string): Promise<ProjectGitStatus> {
  const pathExists = existsSync(projectPath)
  if (!pathExists) {
    return { isRepository: false, repoRoot: null, gitAvailable: true, pathExists }
  }

  try {
    const result = await git(projectPath, ['rev-parse', '--show-toplevel'], [0, 128, 129])
    const repoRoot = result.stdout.trim()
    if (result.exitCode !== 0 || !repoRoot) {
      return { isRepository: false, repoRoot: null, gitAvailable: true, pathExists }
    }
    return { isRepository: true, repoRoot, gitAvailable: true, pathExists }
  } catch {
    // The folder is there, so the failure is the `git` binary itself.
    return { isRepository: false, repoRoot: null, gitAvailable: false, pathExists }
  }
}

/** Runs `git init` in the project folder and reports the resulting status. */
export async function init(projectPath: string): Promise<ProjectGitStatus> {
  await git(projectPath, ['init'])
  return status(projectPath)
}

export async function branches(projectPath: string): Promise<ProjectBranches> {
  const [current, localBranches, remoteBranches, originHead] = await Promise.all([
    git(projectPath, ['branch', '--show-current']),
    git(projectPath, ['for-each-ref', '--sort=refname', '--format=%(refname)%09%(refname:strip=2)%09%(worktreepath)', 'refs/heads/']),
    git(projectPath, ['for-each-ref', '--sort=refname', '--format=%(refname)%09%(refname:strip=2)%09%(symref)', 'refs/remotes/']),
    git(projectPath, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], [0, 1, 128])
  ])
  const local = localBranches.stdout.split('\n').filter(Boolean).map((line) => {
    const [ref, name, worktreePath] = line.split('\t')
    return { ref, name, worktreePath }
  })
  const remote = remoteBranches.stdout.split('\n').filter(Boolean).flatMap((line) => {
    const [ref, name, symbolicTarget] = line.split('\t')
    return symbolicTarget ? [] : [{ ref, name }]
  })
  const worktreeBases = [
    ...local.map(({ name, ref }) => ({ name, ref, remote: false })),
    ...remote.map(({ name, ref }) => ({ name, ref, remote: true }))
  ]
  const currentBranch = current.stdout.trim() || null
  const originDefaultRef = originHead.stdout.trim()
  const defaultWorktreeBase = worktreeBases.find((candidate) => candidate.ref === originDefaultRef)
    ?? worktreeBases.find((candidate) => candidate.ref === 'refs/remotes/origin/main')
    ?? worktreeBases.find((candidate) => !candidate.remote && candidate.name === currentBranch)
    ?? worktreeBases[0]
    ?? null
  const originDefault = originDefaultRef.startsWith('refs/remotes/origin/') ? originDefaultRef.slice('refs/remotes/origin/'.length) : ''
  const known = (name: string): boolean => local.some((branch) => branch.name === name) ||
    remote.some((branch) => branch.ref === `refs/remotes/origin/${name}`)
  const defaultBranch = (originDefault && known(originDefault) ? originDefault : null)
    ?? ['main', 'master'].find((name) => local.some((branch) => branch.name === name))
    ?? ['main', 'master'].find(known)
    ?? (currentBranch && !currentBranch.startsWith(temporaryTaskBranchPrefix) ? currentBranch : null)
  return {
    currentBranch,
    branches: local.map(({ name, worktreePath }) => ({ name, checkedOut: Boolean(worktreePath) })),
    worktreeBases,
    defaultWorktreeBase,
    defaultBranch
  }
}

export async function defaultBranch(projectPath: string): Promise<string | null> {
  return (await branches(projectPath)).defaultBranch ?? null
}

export async function branchCheckout(projectPath: string, branchName: string): Promise<string | null> {
  const listing = (await git(projectPath, ['worktree', 'list', '--porcelain'])).stdout
  for (const block of listing.split(/\r?\n\r?\n/)) {
    const fields = block.split(/\r?\n/).filter(Boolean)
    const path = fields.find((field) => field.startsWith('worktree '))?.slice('worktree '.length)
    if (!path || !fields.includes(`branch refs/heads/${branchName}`) || !existsSync(path)) continue
    return realpath(path)
  }
  return null
}

export async function checkoutBusy(repoRoot: string): Promise<'operation' | 'changes' | null> {
  for (const operation of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']) {
    const operationPath = (await git(repoRoot, ['rev-parse', '--git-path', operation])).stdout.trim()
    if (existsSync(isAbsolute(operationPath) ? operationPath : join(repoRoot, operationPath))) return 'operation'
  }
  return (await git(repoRoot, ['status', '--porcelain=v1', '--untracked-files=all'])).stdout.trim() ? 'changes' : null
}

export function requireBranchName(name: string): string {
  if (!name || name.startsWith('-') || /[\x00-\x20\x7f]/.test(name)) {
    throw new Error(`${JSON.stringify(name)} is not a valid ship target branch. Choose another branch in the project settings.`)
  }
  return name
}

export async function resolveWorktreeBase(projectPath: string, requested: string): Promise<{ commit: string; branch: string }> {
  const metadata = await branches(projectPath)
  const exactRef = metadata.worktreeBases?.find((candidate) => candidate.ref === requested)
  const named = metadata.worktreeBases?.filter((candidate) => candidate.name === requested) ?? []
  const selected = exactRef ?? (named.length === 1 ? named[0] : undefined)
  if (!selected) {
    if (named.length > 1) throw new Error(`Worktree base ${requested} is ambiguous. Select its full ref.`)
    throw new Error(`Worktree base ${requested} is no longer available`)
  }
  const commit = (await git(projectPath, ['rev-parse', '--verify', `${selected.ref}^{commit}`])).stdout.trim()
  return { commit, branch: selected.name }
}

export async function switchProjectBranch(
  context: GitContext,
  projectPath: string,
  branchName: string
): Promise<ProjectBranches> {
  return withRepoLock(context, projectPath, async () => {
    await git(projectPath, ['check-ref-format', `refs/heads/${branchName}`])
    await git(projectPath, ['show-ref', '--verify', `refs/heads/${branchName}`])
    // Never guess a remote branch or force away local changes.
    await git(projectPath, ['switch', '--no-guess', '--', branchName])
    return branches(projectPath)
  })
}

export async function createProjectBranch(
  context: GitContext,
  projectPath: string,
  branchName: string
): Promise<ProjectBranches> {
  return withRepoLock(context, projectPath, async () => {
    await git(projectPath, ['check-ref-format', '--branch', branchName])
    const existing = await git(projectPath, ['show-ref', '--verify', `refs/heads/${branchName}`], [0, 1, 128])
    if (existing.exitCode === 0) throw new Error(`Branch ${branchName} already exists`)
    await git(projectPath, ['checkout', '-b', branchName])
    return branches(projectPath)
  })
}

export async function withRepoLock<T>(context: GitContext, repoRoot: string, action: () => Promise<T>): Promise<T> {
  // Linked worktrees, subdirectories and symlink aliases share the common Git directory.
  const lockKey = await commonGitDirectory(repoRoot)
  return withLock(context, lockKey, action)
}

async function withLock<T>(context: GitContext, lockKey: string, action: () => Promise<T>): Promise<T> {
  const previous = context.repoLocks.get(lockKey) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolveLock) => {
    release = resolveLock
  })
  const queued = previous.then(() => current)
  context.repoLocks.set(lockKey, queued)
  await previous

  try {
    return await action()
  } finally {
    release()
    if (context.repoLocks.get(lockKey) === queued) {
      context.repoLocks.delete(lockKey)
    }
  }
}
