import { git } from './command'
import type {
  GitContext,
  PreparedCheckout,
  FinalizeOptions,
  FinalizedCheckout,
  IssueDiffSource
} from './types'
import type { MergeResult } from './types'
import type {
  ProjectGitStatus,
  ProjectBranches,
  PullRequestGitPreview,
  TaskDiff,
  TaskMergeConflict,
  TaskMergeConflictSnapshot,
  TaskMergePreview,
  TaskPushPreview,
  BranchSyncStatus
} from '@anvil/protocol/types'
import { status, init, branches, switchProjectBranch, createProjectBranch, resolveWorktreeBase, withRepoLock, defaultBranch } from './repository'
import { releaseWorktree, prepareBranch, checkoutBranch, worktreeHead, taskWorktree, crewCheckoutPath, addInspectionWorktree, addWorkerWorktree, commitWorkerWorktree, removeCrewCheckout, resetTaskWorktree, mergeIntoTaskWorktree, concludeTaskMerge, changedFiles, changeDiff, prepareShipCheckout, releaseShipCheckout, type CrewCheckout, type ShipCheckout, type TaskMergeResult } from './worktrees'
import { renameTaskBranch, finalizeBranch } from './task-branches'
import { getPullRequestPreview, pushPullRequestBranch } from './pull-requests'
import { abortMergeConflict, completeMergeConflict, getMergeConflict, getMergePreview, getPushPreview, landedBranchRefs, merge, push, saveMergeConflictFile, squashMergedCommit, undoShippedCommit, validateMergeConflict } from './merge'
import { getSyncStatus, pull, type BranchSyncTarget } from './sync'
import { snapshotCheckout, applyToCheckout, changedPaths, dropCheckoutSnapshots } from './snapshots'
import { getDiff, getIssueDiff, getWorkingTreeDiff, scopedPaths, workingTreeState } from './diff'

export type { PreparedCheckout, FinalizeOptions, FinalizedCheckout, IssueDiffSource, MergeResult } from './types'

interface LocalShip {
  sync: BranchSyncStatus
  startedAt: number
}

interface ExistingCommit {
  headCommit: string
  subject: string
}

async function matchingLocalCommit(repoPath: string, paths: string[], { sync, startedAt }: LocalShip): Promise<ExistingCommit | undefined> {
  const tip = await git(repoPath, ['log', '-1', '--format=%H%x00%ct%x00%P%x00%s'])
  const [headCommit, timestamp, parents, subject] = tip.stdout.trimEnd().split('\0')
  if (parents.includes(' ') || Number(timestamp) < Math.floor(startedAt / 1000)) return
  if (sync.remoteCommit) {
    if (headCommit === sync.remoteCommit) return
    const containsRemote = await git(repoPath, ['merge-base', '--is-ancestor', sync.remoteCommit, headCommit], [0, 1])
    if (containsRemote.exitCode !== 0) return
  }
  const prefix = (await git(repoPath, ['rev-parse', '--show-prefix'])).stdout.trimEnd()
  const expected = new Set(paths.map((path) => prefix + path))
  const diff = await git(repoPath, ['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', headCommit])
  const files = diff.stdout.split('\0').filter(Boolean)
  if (files.length !== expected.size || files.some((file) => !expected.has(file))) return
  return { headCommit, subject }
}

export class GitDeliveryManager {
  private readonly context: GitContext
  private readonly workingTrees = new Map<string, Map<string, string>>()

  constructor(worktreesRoot: GitContext['worktreesRoot'], remoteGit: typeof git = git) {
    this.context = { worktreesRoot, remoteGit, repoLocks: new Map() }
  }

  status(projectPath: string): Promise<ProjectGitStatus> {
    return status(projectPath)
  }

  init(projectPath: string): Promise<ProjectGitStatus> {
    return init(projectPath)
  }

  branches(projectPath: string): Promise<ProjectBranches> {
    return branches(projectPath)
  }

  switchProjectBranch(projectPath: string, branchName: string): Promise<ProjectBranches> {
    return switchProjectBranch(this.context, projectPath, branchName)
  }

  createProjectBranch(projectPath: string, branchName: string): Promise<ProjectBranches> {
    return createProjectBranch(this.context, projectPath, branchName)
  }

  resolveWorktreeBase(projectPath: string, requested: string): Promise<{ commit: string; branch: string }> {
    return resolveWorktreeBase(projectPath, requested)
  }

  releaseWorktree(taskId: string): Promise<void>
  releaseWorktree(projectPath: string, taskId: string, expectedBranch: string): Promise<void>
  releaseWorktree(projectPathOrTaskId: string, taskId?: string, expectedBranch?: string): Promise<void> {
    if (taskId === undefined) return releaseWorktree(this.context, projectPathOrTaskId)
    return releaseWorktree(this.context, taskId, projectPathOrTaskId, expectedBranch)
  }

  addInspectionWorktree(projectPath: string, ownerTaskId: string, name: string, commit: string, check: () => void = () => {}): Promise<CrewCheckout> {
    return addInspectionWorktree(this.context, projectPath, ownerTaskId, name, commit, check)
  }

  taskWorktreePath(taskId: string): string {
    return taskWorktree(this.context, taskId)
  }

  crewCheckoutPath(ownerTaskId: string, name: string): string {
    return crewCheckoutPath(this.context, ownerTaskId, name)
  }

  addWorkerWorktree(projectPath: string, ownerTaskId: string, name: string, baseCommit: string, check: () => void = () => {}): Promise<CrewCheckout> {
    return addWorkerWorktree(this.context, projectPath, ownerTaskId, name, baseCommit, check)
  }

  commitWorkerWorktree(projectPath: string, ownerTaskId: string, name: string, baseCommit: string, message: string, options?: FinalizeOptions): Promise<FinalizedCheckout> {
    return commitWorkerWorktree(this.context, projectPath, ownerTaskId, name, baseCommit, message, options)
  }

  removeCrewCheckout(projectPath: string, ownerTaskId: string, name: string, deleteBranch = false): Promise<void> {
    return removeCrewCheckout(this.context, projectPath, ownerTaskId, name, deleteBranch)
  }

  resetTaskWorktree(projectPath: string, taskId: string, commit: string): Promise<void> {
    return resetTaskWorktree(this.context, projectPath, taskId, commit)
  }

  mergeIntoTaskWorktree(projectPath: string, taskId: string, branch: string, message: string, checkout?: string): Promise<TaskMergeResult> {
    return mergeIntoTaskWorktree(this.context, projectPath, taskId, branch, message, checkout)
  }

  concludeTaskMerge(projectPath: string, taskId: string, checkout?: string): Promise<{ unresolved: string[]; headCommit: string }> {
    return concludeTaskMerge(this.context, projectPath, taskId, checkout)
  }

  snapshotCheckout(projectPath: string, taskId: string): Promise<string> {
    return snapshotCheckout(this.context, projectPath, taskId)
  }

  applyToCheckout(projectPath: string, from: string, to: string): Promise<void> {
    return applyToCheckout(this.context, projectPath, from, to)
  }

  changedPaths(projectPath: string, from: string, to: string): Promise<string[]> {
    return changedPaths(projectPath, from, to)
  }

  dropCheckoutSnapshots(projectPath: string, taskId: string): Promise<void> {
    return dropCheckoutSnapshots(this.context, projectPath, taskId)
  }

  changedFiles(projectPath: string, from: string, to: string): Promise<string[]> {
    return changedFiles(projectPath, from, to)
  }

  changeDiff(projectPath: string, from: string, to: string, maxPatchChars: number): Promise<{ stat: string; patch?: string }> {
    return changeDiff(projectPath, from, to, maxPatchChars)
  }

  prepareBranch(
    projectPath: string,
    taskId: string,
    check: () => void = () => {},
    base?: { commit: string; branch: string }
  ): Promise<PreparedCheckout> {
    return prepareBranch(this.context, projectPath, taskId, check, base)
  }

  checkoutBranch(
    projectPath: string,
    taskId: string,
    branchName: string,
    baseBranch?: string,
    check: () => void = () => {}
  ): Promise<PreparedCheckout> {
    return checkoutBranch(this.context, projectPath, taskId, branchName, baseBranch, check)
  }

  renameTaskBranch(
    projectPath: string,
    taskId: string,
    branchName: string,
    proposedName: string,
    check: () => void = () => {},
    save?: (name: string) => void
  ): Promise<string> {
    return renameTaskBranch(this.context, projectPath, taskId, branchName, proposedName, check, save)
  }

  finalizeBranch(
    projectPath: string,
    taskId: string,
    branchName: string,
    _baseBranch: string | undefined,
    baseCommit: string,
    title: string,
    options: FinalizeOptions = {}
  ): Promise<FinalizedCheckout> {
    return finalizeBranch(this.context, projectPath, taskId, branchName, _baseBranch, baseCommit, title, options)
  }

  withRepoLock<T>(repoRoot: string, action: () => Promise<T>): Promise<T> {
    return withRepoLock(this.context, repoRoot, action)
  }

  getPullRequestPreview(projectPath: string, branchName: string, targetBranch?: string): Promise<PullRequestGitPreview> {
    return getPullRequestPreview(this.context, projectPath, branchName, targetBranch)
  }

  pushPullRequestBranch(
    projectPath: string,
    expected: PullRequestGitPreview,
    check: () => void = () => {}
  ): Promise<void> {
    return pushPullRequestBranch(this.context, projectPath, expected, check)
  }

  getMergePreview(projectPath: string, branchName: string, targetBranch?: string): Promise<TaskMergePreview> {
    return getMergePreview(projectPath, branchName, targetBranch)
  }

  defaultBranch(projectPath: string): Promise<string | null> {
    return defaultBranch(projectPath)
  }

  landedBranchRefs(projectPath: string, commit: string, targetBranch: string): Promise<{ local: boolean; origin: boolean }> {
    return landedBranchRefs(projectPath, commit, targetBranch)
  }

  prepareShipCheckout(projectPath: string, taskId: string, targetBranch: string, check: () => void = () => {}): Promise<ShipCheckout> {
    return prepareShipCheckout(this.context, projectPath, taskId, targetBranch, check)
  }

  releaseShipCheckout(taskId: string): Promise<void> {
    return releaseShipCheckout(this.context, taskId)
  }

  merge(
    projectPath: string,
    branchName: string,
    expected: TaskMergePreview,
    check: () => void = () => {}
  ): Promise<MergeResult> {
    return merge(this.context, projectPath, branchName, expected, check)
  }

  validateMergeConflict(
    projectPath: string,
    expected: Parameters<typeof validateMergeConflict>[1]
  ): Promise<string[]> {
    return validateMergeConflict(projectPath, expected)
  }

  getMergeConflict(projectPath: string, conflict: TaskMergeConflict): Promise<TaskMergeConflictSnapshot> {
    return getMergeConflict(this.context, projectPath, conflict)
  }

  saveMergeConflictFile(
    projectPath: string,
    conflict: TaskMergeConflict,
    path: string,
    contents: string,
    expectedContentsHash: string,
    check: () => void = () => {}
  ): Promise<TaskMergeConflictSnapshot> {
    return saveMergeConflictFile(this.context, projectPath, conflict, path, contents, expectedContentsHash, check)
  }

  completeMergeConflict(
    projectPath: string,
    conflict: TaskMergeConflict,
    check: () => void = () => {}
  ): Promise<string> {
    return completeMergeConflict(this.context, projectPath, conflict, check)
  }

  abortMergeConflict(
    projectPath: string,
    conflict: TaskMergeConflict,
    check: () => void = () => {}
  ): Promise<void> {
    return abortMergeConflict(this.context, projectPath, conflict, check)
  }

  squashMergedCommit(
    projectPath: string,
    expected: { targetBranch: string; targetCommit: string; mergedCommit: string },
    message: string,
    check: () => void = () => {}
  ): Promise<string> {
    return squashMergedCommit(this.context, projectPath, expected, message, check)
  }

  undoShippedCommit(
    projectPath: string,
    shippedCommit: string,
    paths: string[] | undefined,
    check: () => void = () => {},
    shippedBranch?: string
  ): Promise<{ branch: string; restoredCommit: string }> {
    return undoShippedCommit(this.context, projectPath, shippedCommit, paths, check, shippedBranch)
  }

  getPushPreview(projectPath: string, expectedTargetBranch?: string, requiredCommit?: string): Promise<TaskPushPreview> {
    return getPushPreview(this.context, projectPath, expectedTargetBranch, requiredCommit)
  }

  push(
    projectPath: string,
    expected: TaskPushPreview,
    requiredCommit?: string,
    check: () => void = () => {}
  ): Promise<void> {
    return push(this.context, projectPath, expected, requiredCommit, check)
  }

  getSyncStatus(projectPath: string): Promise<BranchSyncStatus> {
    return getSyncStatus(this.context, projectPath)
  }

  pull(projectPath: string, expected: BranchSyncTarget, check: () => void = () => {}): Promise<BranchSyncStatus> {
    return pull(this.context, projectPath, expected, check)
  }

  getDiff(repoPath: string, baseCommit: string, headCommit: string): Promise<TaskDiff> {
    return getDiff(repoPath, baseCommit, headCommit)
  }

  getWorkingTreeDiff(repoPath: string, paths: string[]) {
    return getWorkingTreeDiff(repoPath, paths)
  }

  async captureWorkingTree(taskId: string, repoPath: string): Promise<void> {
    if (this.workingTrees.has(taskId)) return
    const state = await workingTreeState(repoPath).catch(() => undefined)
    if (state && !this.workingTrees.has(taskId)) this.workingTrees.set(taskId, state)
  }

  async takeWorkingTreeChanges(taskId: string, repoPath: string): Promise<string[]> {
    const before = this.workingTrees.get(taskId)
    if (!before) return []
    this.workingTrees.delete(taskId)
    const after = await workingTreeState(repoPath)
    return [...after].filter(([path, hash]) => before.get(path) !== hash).map(([path]) => path)
  }

  commitPaths(repoPath: string, paths: string[], message: string): Promise<string>
  commitPaths(repoPath: string, paths: string[], message: string, ship: LocalShip): Promise<string | ExistingCommit>
  commitPaths(repoPath: string, paths: string[], message: string, ship?: LocalShip): Promise<string | ExistingCommit> {
    return withRepoLock(this.context, repoPath, async () => {
      const scoped = scopedPaths(repoPath, paths)
      if (!scoped.length) throw new Error('This task has no files to commit')
      if (ship && (await git(repoPath, ['branch', '--show-current'])).stdout.trim() !== ship.sync.branch) {
        throw new Error('The checked-out branch changed while shipping. Try again.')
      }
      const env = { GIT_LITERAL_PATHSPECS: '1' }
      const root = (await git(repoPath, ['rev-parse', '--show-toplevel'])).stdout.trim()
      const status = await git(repoPath, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--',
        ...scoped.map((path) => `./${path}`)], [0], env)
      const unstaged = new Set<string>()
      const changed = new Set<string>()
      for (const entry of status.stdout.split('\0')) {
        if (entry.length < 4) continue
        const path = entry.slice(3)
        changed.add(path)
        if (entry[1] !== ' ') unstaged.add(path)
      }
      if (!changed.size) {
        const existing = ship && await matchingLocalCommit(repoPath, scoped, ship)
        if (existing) return existing
        throw new Error('The task files have no uncommitted changes. They may already be committed.')
      }
      if (unstaged.size) await git(root, ['add', '-A', '--', ...[...unstaged].map((path) => `./${path}`)], [0], env)
      await git(root, ['commit', '--only', '-m', message, '--', ...[...changed].map((path) => `./${path}`)], [0], env)
      return (await git(root, ['rev-parse', 'HEAD'])).stdout.trim()
    })
  }

  worktreeHead(taskId: string): string | null {
    return worktreeHead(this.context, taskId)
  }

  getIssueDiff(repoPath: string, source: IssueDiffSource): Promise<TaskDiff | null> {
    return getIssueDiff(repoPath, source)
  }
}
