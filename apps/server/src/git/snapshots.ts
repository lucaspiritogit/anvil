import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GitContext } from './types'
import { git } from './command'
import { repositoryRoot, withRepoLock } from './repository'

function snapshotRef(taskId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(taskId)) throw new Error('Invalid task ID')
  return `refs/anvil/crews/${taskId}`
}

async function withScratch<T>(action: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'anvil-snapshot-'))
  try {
    return await action(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function workingTree(repoRoot: string): Promise<string> {
  return withScratch(async (directory) => {
    const index = join(directory, 'index')
    const current = (await git(repoRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).stdout.trim()
    await copyFile(current, index).catch(() => {})
    const env = { GIT_INDEX_FILE: index }
    await git(repoRoot, ['add', '--all'], [0], env)
    return (await git(repoRoot, ['write-tree'], [0], env)).stdout.trim()
  })
}

export async function snapshotCheckout(context: GitContext, projectPath: string, taskId: string): Promise<string> {
  const ref = snapshotRef(taskId)
  const repoRoot = await repositoryRoot(projectPath)
  return withRepoLock(context, repoRoot, async () => {
    const tree = await workingTree(repoRoot)
    const previous = (await git(repoRoot, ['rev-parse', '-q', '--verify', `${ref}^{commit}`], [0, 1])).stdout.trim()
    const parent = previous || (await git(repoRoot, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'], [0, 1])).stdout.trim()
    if (parent && (await git(repoRoot, ['rev-parse', `${parent}^{tree}`])).stdout.trim() === tree) return parent
    const commit = (await git(repoRoot, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Anvil crew snapshot'])).stdout.trim()
    await git(repoRoot, ['update-ref', ref, commit])
    return commit
  })
}

export async function applyToCheckout(context: GitContext, projectPath: string, from: string, to: string): Promise<void> {
  const repoRoot = await repositoryRoot(projectPath)
  await withRepoLock(context, repoRoot, () => withScratch(async (directory) => {
    const patch = join(directory, 'change.patch')
    await git(repoRoot, ['diff', '--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv',
      '--src-prefix=a/', '--dst-prefix=b/', `--output=${patch}`, from, to, '--'])
    if (!(await stat(patch)).size) return
    try {
      await git(repoRoot, ['apply', '--whitespace=nowarn', patch])
    } catch (error) {
      throw new Error(`The local checkout changed while the crew worked, so the crew's result could not be applied to it. ${error instanceof Error ? error.message : String(error)}`)
    }
  }))
}

export async function changedPaths(projectPath: string, from: string, to: string): Promise<string[]> {
  return (await git(projectPath, ['diff', '--name-only', '--no-renames', '--relative', '-z', from, to, '--', '.'])).stdout.split('\0').filter(Boolean)
}

export async function dropCheckoutSnapshots(context: GitContext, projectPath: string, taskId: string): Promise<void> {
  const ref = snapshotRef(taskId)
  try {
    const repoRoot = await repositoryRoot(projectPath)
    await withRepoLock(context, repoRoot, async () => {
      await git(repoRoot, ['update-ref', '-d', ref], [0, 1, 128])
    })
  } catch (error) {
    console.warn(`Could not remove the crew snapshots for ${taskId}:`, error)
  }
}
