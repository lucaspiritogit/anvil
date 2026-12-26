import { expect, test, vi } from 'vitest'
import { onTestCleanup } from './test-cleanup'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitDeliveryManager } from '../apps/server/src/git'
import { detectLandedTasks, LandedTaskDetection, markTaskShipped } from '../apps/server/src/tasks/landed-detection'
import { settlementDeadline } from '@anvil/protocol/task-settlement'
import type { Store } from '../apps/server/src/store'
import type { Project, Task } from '@anvil/protocol/types'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function fixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'anvil-landed-')))
  onTestCleanup(() => rm(directory, { recursive: true, force: true }))
  const repo = join(directory, 'project')
  execFileSync('git', ['init', '-b', 'main', repo])
  git(repo, 'config', 'user.name', 'Anvil test')
  git(repo, 'config', 'user.email', 'anvil-test@example.invalid')
  await writeFile(join(repo, 'file.txt'), 'base\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'Base')
  const baseCommit = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'switch', '-c', 'anvil/task')
  await writeFile(join(repo, 'file.txt'), 'task\n')
  git(repo, 'commit', '-am', 'Task')
  const headCommit = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'switch', 'main')
  const manager = new GitDeliveryManager(join(directory, 'worktrees'))
  const project = { id: 'project', name: 'project', path: repo, createdAt: 0, monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' } as Project
  const tasks = new Map<string, Task>([['task', {
    id: 'task', workspaceId: 'workspace', projectId: 'project', agentId: 'claude', agentLabel: 'Claude', prompt: '', title: 'Task', cwd: repo,
    status: 'succeeded', startedAt: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
    deliveryStatus: 'reviewable', branchName: 'anvil/task', baseCommit, headCommit, filesChanged: 1, additions: 1, deletions: 1
  } as Task]])
  const store = {
    getTasks: () => [...tasks.values()],
    getTask: (id: string) => tasks.get(id),
    getProjects: () => [project],
    activityChanged: () => {},
    updateTask: (id: string, patch: Partial<Task>) => {
      const next = { ...tasks.get(id)!, ...patch }
      tasks.set(id, next)
      return next
    }
  } as unknown as Store
  return { repo, manager, store, tasks, headCommit }
}

test('leaves a task ready to ship while its head is not on the target branch', async () => {
  const { manager, store, tasks } = await fixture()
  expect(await detectLandedTasks(store, manager, 'workspace')).toEqual([])
  expect(tasks.get('task')!.deliveryStatus).toBe('reviewable')
})

test('marks a task shipped once the target branch contains its head commit', async () => {
  const { repo, manager, store, tasks } = await fixture()
  git(repo, 'merge', '--no-ff', '-m', 'Merge by hand', 'anvil/task')
  const landed = await detectLandedTasks(store, manager, 'workspace')
  expect(landed.map((item) => [item.task.id, item.targetBranch, item.origin])).toEqual([['task', 'main', false]])
  expect(tasks.get('task')).toMatchObject({ deliveryStatus: 'approved', shippedBranch: 'main', pushedCommit: undefined })
  expect(tasks.get('task')!.shippedCommit).toBeUndefined()
})

test('detects a head commit that only reached the origin tracking branch', async () => {
  const { repo, manager, store, tasks, headCommit } = await fixture()
  git(repo, 'update-ref', 'refs/remotes/origin/main', headCommit)
  const landed = await detectLandedTasks(store, manager, 'workspace')
  expect(landed.map((item) => item.origin)).toEqual([true])
  expect(tasks.get('task')).toMatchObject({ deliveryStatus: 'approved', shippedBranch: 'main', pushedCommit: headCommit })
  expect(tasks.get('task')!.shippedCommit).toBeUndefined()
})

test('ignores tasks without commits of their own', async () => {
  const { manager, store, tasks } = await fixture()
  tasks.set('task', { ...tasks.get('task')!, headCommit: tasks.get('task')!.baseCommit })
  expect(await detectLandedTasks(store, manager, 'workspace')).toEqual([])
  expect(tasks.get('task')!.deliveryStatus).toBe('reviewable')
})

test('only checks the requested tasks when given task ids', async () => {
  const { repo, manager, store, tasks } = await fixture()
  git(repo, 'merge', '--no-ff', '-m', 'Merge by hand', 'anvil/task')
  expect(await detectLandedTasks(store, manager, 'workspace', ['other'])).toEqual([])
  expect(tasks.get('task')!.deliveryStatus).toBe('reviewable')
})

test('reruns detection after activity that arrived during the throttle window', async () => {
  vi.useFakeTimers()
  try {
    const detect = vi.fn(async () => [])
    const detection = new LandedTaskDetection(() => ['workspace'], detect, () => {}, 60_000)
    detection.refreshIfStale()
    await vi.advanceTimersByTimeAsync(0)
    expect(detect).toHaveBeenCalledTimes(1)
    detection.refreshIfStale()
    detection.refreshIfStale()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(detect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(detect).toHaveBeenCalledTimes(2)
    await detection.close()
  } finally {
    vi.useRealTimers()
  }
})

async function originFixture() {
  const f = await fixture()
  const origin = join(f.repo, '..', 'origin.git')
  const clone = join(f.repo, '..', 'clone')
  execFileSync('git', ['clone', '-q', '--bare', f.repo, origin], { stdio: 'pipe' })
  git(f.repo, 'remote', 'add', 'origin', origin)
  git(f.repo, 'fetch', '-q', 'origin')
  execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'pipe' })
  git(clone, 'config', 'user.name', 'Anvil test')
  git(clone, 'config', 'user.email', 'anvil-test@example.invalid')
  const land = async (contents: Record<string, string>): Promise<string> => {
    for (const [name, text] of Object.entries(contents)) await writeFile(join(clone, name), text)
    git(clone, 'add', '.')
    git(clone, 'commit', '-qm', 'Land')
    git(clone, 'push', '-q', 'origin', 'main')
    return git(clone, 'rev-parse', 'HEAD')
  }
  const commitTask = async (contents: Record<string, string>): Promise<string> => {
    git(f.repo, 'switch', '-q', 'anvil/task')
    for (const [name, text] of Object.entries(contents)) await writeFile(join(f.repo, name), text)
    git(f.repo, 'add', '.')
    git(f.repo, 'commit', '-qm', 'More work')
    const head = git(f.repo, 'rev-parse', 'HEAD')
    git(f.repo, 'switch', '-q', 'main')
    f.tasks.set('task', { ...f.tasks.get('task')!, headCommit: head })
    return head
  }
  const mark = (commit?: string) => markTaskShipped(f.store, f.manager, 'task', commit)
  const refused = async (commit: string | undefined, reason: string | RegExp) => {
    await expect(mark(commit)).rejects.toThrow(reason)
    expect(f.tasks.get('task')!.deliveryStatus).toBe('reviewable')
  }
  return { ...f, origin, clone, land, commitTask, mark, refused }
}

test('marks work pushed from another clone, updating only the tracking ref', async () => {
  const f = await originFixture()
  git(f.clone, 'merge', '-q', '--no-ff', '-m', 'Merge', 'origin/anvil/task')
  git(f.clone, 'push', '-q', 'origin', 'main')
  await writeFile(join(f.repo, 'file.txt'), 'unsaved\n')
  const local = git(f.repo, 'for-each-ref', 'refs/heads')
  const status = git(f.repo, 'status', '--porcelain')
  expect(await detectLandedTasks(f.store, f.manager, 'workspace')).toEqual([])
  expect(await f.mark()).toMatchObject({ status: 'shipped', landed: { targetBranch: 'main', origin: true } })
  expect(f.tasks.get('task')).toMatchObject({ deliveryStatus: 'approved', shippedBranch: 'main', pushedCommit: f.headCommit })
  expect(git(f.repo, 'rev-parse', 'origin/main')).toBe(git(f.clone, 'rev-parse', 'HEAD'))
  expect([git(f.repo, 'for-each-ref', 'refs/heads'), git(f.repo, 'status', '--porcelain')]).toEqual([local, status])
  const reviewedAt = f.tasks.get('task')!.reviewedAt
  expect(await f.mark()).toMatchObject({ status: 'already_shipped' })
  expect(f.tasks.get('task')!.reviewedAt).toBe(reviewedAt)
})

test('marks a squash-landed task only with its commit, recording it as shipped and pushed', async () => {
  const f = await originFixture()
  const squash = await f.land({ 'file.txt': 'task\n' })
  await f.refused(undefined, 'pass that commit as landed_commit')
  expect(await f.mark(squash.slice(0, 10))).toMatchObject({ status: 'shipped', landed: { origin: true, landedCommit: squash } })
  expect(f.tasks.get('task')).toMatchObject({ deliveryStatus: 'approved', shippedCommit: squash, pushedCommit: squash, shippedHead: f.headCommit, headCommit: f.headCommit })
  const shipped = f.tasks.get('task')!
  expect(settlementDeadline(shipped, 15)).toBe(shipped.reviewedAt! + 15 * 60_000)
})

test('accepts a conflict-resolved squash and a rebased series, but not part of the work', async () => {
  const f = await originFixture()
  await f.commitTask({ 'file.txt': 'one\ntwo\nthree\nfour\n', 'other.txt': 'other work\n' })
  await f.land({ 'file.txt': 'upstream\n' })
  const partial = await f.land({ 'file.txt': 'upstream\none\ntwo\nthree\nfour changed\n' })
  await f.refused(partial, '1 of the 2 files')
  const last = await f.land({ 'other.txt': 'other work\n' })
  const later = await f.land({ 'unrelated.txt': 'later\n' })
  await f.refused(later, "does not contain this task's changes")
  expect(await f.mark(last)).toMatchObject({ status: 'shipped', landed: { landedCommit: last } })
})

test('refuses work that is missing, unrelated, unpushed or unreachable', async () => {
  const f = await originFixture()
  await f.refused(undefined, 'origin/main does not contain')
  const unrelated = await f.land({ 'file.txt': 'someone else\n' })
  await f.refused(unrelated, "does not contain this task's changes")
  await f.refused(f.headCommit, 'is not on origin/main')
  await f.refused('0123456789', 'was not found')
  await writeFile(join(f.repo, 'file.txt'), 'task\n')
  git(f.repo, 'commit', '-qam', 'Local squash')
  await f.refused(git(f.repo, 'rev-parse', 'HEAD'), 'is not on origin/main')
  await rm(f.origin, { recursive: true, force: true })
  await f.refused(unrelated, /from origin/)
})

test('refuses tasks that are running, gated, unchanged or archived', async () => {
  const f = await originFixture()
  const task = f.tasks.get('task')!
  const reason = (patch: Partial<Task>) => {
    f.tasks.set('task', { ...task, ...patch })
    return expect(f.mark()).rejects
  }
  await reason({ status: 'running' }).toThrow('still running')
  await reason({ status: 'pending', factoryRun: { waitingFor: 'Approve?' } as Task['factoryRun'] }).toThrow('waiting for the user')
  await reason({ status: 'failed' }).toThrow('did not finish successfully')
  await reason({ deliveryStatus: 'no_changes' }).toThrow('no code changes')
  await reason({ settledAt: 1 }).toThrow('archived')
})

test('marks a squash in a project without an origin, without claiming a push or offering undo', async () => {
  const f = await fixture()
  await writeFile(join(f.repo, 'file.txt'), 'task\n')
  git(f.repo, 'commit', '-qam', 'Local squash')
  const squash = git(f.repo, 'rev-parse', 'HEAD')
  expect(await markTaskShipped(f.store, f.manager, 'task', squash)).toMatchObject({ landed: { origin: false, landedCommit: squash } })
  expect(f.tasks.get('task')).toMatchObject({ deliveryStatus: 'approved', pushedCommit: undefined })
  expect(f.tasks.get('task')!.shippedCommit).toBeUndefined()
})
