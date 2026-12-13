import { expect, test, vi } from 'vitest'
import { onTestCleanup } from './test-cleanup'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitDeliveryManager } from '../apps/server/src/git'
import { detectLandedTasks, LandedTaskDetection } from '../apps/server/src/tasks/landed-detection'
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
