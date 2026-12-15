import { expect, test, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { onTestCleanup } from './test-cleanup'
import { Store } from '../apps/server/src/store'
import { GitDeliveryManager } from '../apps/server/src/git'
import { registerReviewHandlers } from '../apps/server/src/handlers/review'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import type { Project, Task } from '@anvil/protocol/types'

function setup(options: { origin?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-ship-target-')))
  onTestCleanup(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' })
  git('config', 'user.name', 'Anvil test')
  git('config', 'user.email', 'anvil-test@example.invalid')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(repo, 'base.txt'), 'base\n')
  git('add', '.')
  git('commit', '-m', 'Base')
  const baseCommit = git('rev-parse', 'HEAD')
  if (options.origin) {
    execFileSync('git', ['init', '--bare', '-b', 'main', join(root, 'origin.git')], { stdio: 'ignore' })
    git('remote', 'add', 'origin', join(root, 'origin.git'))
    git('push', 'origin', 'main')
  }
  git('branch', 'release')
  git('checkout', '-b', 'task')
  writeFileSync(join(repo, 'task.txt'), 'task\n')
  git('add', '.')
  git('commit', '-m', 'wip')
  const headCommit = git('rev-parse', 'HEAD')

  const store = new Store(join(root, randomUUID(), 'config.json'), { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  onTestCleanup(() => store.close())
  const project: Project = {
    id: 'project', name: 'Project', path: repo, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
  }
  store.addProject(project)
  const gitDelivery = new GitDeliveryManager(join(root, 'worktrees'))
  const events: { taskId: string; text: string }[] = []
  const registry = createHandlerRegistry()
  registerReviewHandlers(registry, {
    store,
    agentProcesses: { isRunning: () => false, generateText: vi.fn(async () => 'feat: drafted') } as never,
    gitDelivery,
    send: () => {},
    recordSystemEvent: (taskId: string, text: string) => { events.push({ taskId, text }) },
    requireFinishedTask: () => {},
    runSessionTurn: (async () => ({ taskId: '', code: 1, cancelled: false, error: 'The agent failed.' })) as never
  })
  const task = store.addTask({
    id: randomUUID(), projectId: project.id, agentId: 'codex', agentLabel: 'Codex',
    checkoutMode: 'worktree',
    prompt: 'Change', title: 'Change thing', cwd: repo, status: 'succeeded', startedAt: Date.now(),
    deliveryStatus: 'reviewable', baseBranch: 'main', branchName: 'task', baseCommit, headCommit,
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
    filesChanged: 1, additions: 1, deletions: 0
  })
  const shipCheckout = gitDelivery.crewCheckoutPath(task.id, 'ship')
  return { root, repo, git, store, registry, gitDelivery, events, task, baseCommit, headCommit, shipCheckout }
}

test('ships to the default branch even while the project has the task branch checked out', async () => {
  const { git, store, registry, task, baseCommit, shipCheckout } = setup()

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }) as Task

  expect(shipped).toMatchObject({ deliveryStatus: 'approved', shippedBranch: 'main' })
  expect(git('rev-parse', 'main')).toBe(shipped.shippedCommit)
  expect(git('rev-parse', 'main^')).toBe(baseCommit)
  expect(git('log', '-1', '--format=%s', 'main')).toBe('feat: ship')
  expect(git('branch', '--show-current')).toBe('task')
  expect(git('status', '--porcelain')).toBe('')
  expect(existsSync(shipCheckout)).toBe(false)
  expect(git('worktree', 'list', '--porcelain')).not.toContain(shipCheckout)

  const reopened = await registry.invoke('tasks:undo-ship', task.id) as Task
  expect(reopened).toMatchObject({ deliveryStatus: 'reviewable' })
  expect(reopened.shippedCommit).toBeUndefined()
  expect(git('rev-parse', 'main')).toBe(baseCommit)
  expect(store.getTask(task.id)?.shippedBranch).toBeUndefined()
})

test('merges in the checkout that already has the target branch', async () => {
  const { repo, git, registry, task, shipCheckout } = setup()
  git('checkout', 'main')

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }) as Task

  expect(git('rev-parse', 'HEAD')).toBe(shipped.shippedCommit)
  expect(existsSync(join(repo, 'task.txt'))).toBe(true)
  expect(git('status', '--porcelain')).toBe('')
  expect(existsSync(shipCheckout)).toBe(false)

  await registry.invoke('tasks:undo-ship', task.id)
  expect(existsSync(join(repo, 'task.txt'))).toBe(false)
})

test('ships to the branch chosen in the project settings', async () => {
  const { git, store, registry, task, baseCommit } = setup()
  store.updateProject('project', { shipBranch: 'release' })

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }) as Task

  expect(shipped.shippedBranch).toBe('release')
  expect(git('rev-parse', 'release')).toBe(shipped.shippedCommit)
  expect(git('rev-parse', 'main')).toBe(baseCommit)

  store.updateProject('project', { shipBranch: null })
  expect(store.getProjects()[0].shipBranch).toBeUndefined()
})

test('reports a missing target branch in the task output', async () => {
  const { store, registry, task, events } = setup()
  store.updateProject('project', { shipBranch: 'gone' })

  await expect(registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }))
    .rejects.toThrow(/gone does not exist/)

  expect(events.at(-1)?.text).toMatch(/^Could not ship: The ship target branch gone does not exist/)
  expect(store.getTask(task.id)).toMatchObject({ deliveryStatus: 'reviewable' })
})

test('pushes the target branch and can push it again later without a checkout', async () => {
  const { root, git, registry, task } = setup({ origin: true })
  const remote = (...args: string[]): string => execFileSync('git', args, { cwd: join(root, 'origin.git'), encoding: 'utf8' }).trim()

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, message: 'feat: ship' }) as Task

  expect(shipped).toMatchObject({ deliveryStatus: 'approved', pushedCommit: shipped.shippedCommit })
  expect(remote('rev-parse', 'main')).toBe(shipped.shippedCommit)
  expect(git('branch', '--show-current')).toBe('task')

  const preview = await registry.invoke('tasks:push-preview', task.id)
  expect(preview).toMatchObject({ targetBranch: 'main', targetCommit: shipped.shippedCommit })
})

test('keeps the ship checkout while a merge conflict is paused and removes it on abort', async () => {
  const { repo, git, store, registry, task, shipCheckout } = setup()
  git('checkout', 'main')
  writeFileSync(join(repo, 'task.txt'), 'main\n')
  git('add', '.')
  git('commit', '-m', 'Main adds the same file')
  git('checkout', 'release')

  const paused = await registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }) as Task

  expect(paused.deliveryStatus).toBe('merge_conflict')
  expect(paused.mergeConflict).toMatchObject({ targetBranch: 'main', repositoryRoot: realpathSync(shipCheckout) })
  expect(git('status', '--porcelain')).toBe('')
  await vi.waitFor(() => expect(store.getTask(task.id)?.deliveryStatus).toBe('reviewable'), { timeout: 10_000 })
  await vi.waitFor(() => expect(existsSync(shipCheckout)).toBe(false), { timeout: 10_000 })
  expect(git('rev-parse', 'main')).toBe(paused.mergeConflict!.targetCommit)
})

test('ships while the target branch is checked out with local changes', async () => {
  const { repo, git, registry, task, shipCheckout } = setup()
  git('checkout', 'main')
  writeFileSync(join(repo, 'base.txt'), 'edited locally\n')
  writeFileSync(join(repo, 'notes.txt'), 'untracked\n')

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }) as Task

  expect(shipped).toMatchObject({ deliveryStatus: 'approved', shippedBranch: 'main' })
  expect(git('branch', '--show-current')).toBe('main')
  expect(git('rev-parse', 'HEAD')).toBe(shipped.shippedCommit)
  expect(existsSync(join(repo, 'task.txt'))).toBe(true)
  expect(git('status', '--porcelain', '--untracked-files=all').split('\n').map((line) => line.trim()).sort()).toEqual(['?? notes.txt', 'M base.txt'])
  expect(existsSync(shipCheckout)).toBe(false)
})

test('leaves the target alone when local changes overlap the shipped files', async () => {
  const { repo, git, store, registry, task, events, baseCommit, shipCheckout } = setup()
  git('checkout', 'main')
  writeFileSync(join(repo, 'task.txt'), 'in the way\n')

  await expect(registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' })).rejects.toThrow(/could not be brought into/)

  expect(git('rev-parse', 'main')).toBe(baseCommit)
  expect(store.getTask(task.id)).toMatchObject({ deliveryStatus: 'reviewable' })
  expect(events.at(-1)?.text).toMatch(/^Could not ship: /)
  expect(existsSync(shipCheckout)).toBe(false)
})

test('rejects target branch names that Git would read as options', async () => {
  const { git, store, registry, task, baseCommit } = setup()
  store.updateProject('project', { shipBranch: '-m' })

  await expect(registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' })).rejects.toThrow(/not a valid ship target branch/)

  expect(git('rev-parse', 'main')).toBe(baseCommit)
  expect(git('branch', '--show-current')).toBe('task')
})

test('targets a branch that only exists on origin', async () => {
  const { git, store, registry, gitDelivery, task, repo, baseCommit } = setup({ origin: true })
  git('push', 'origin', 'main:develop')
  git('fetch', 'origin')
  store.updateProject('project', { shipBranch: 'develop' })

  expect(await gitDelivery.getMergePreview(repo, 'task', 'develop')).toMatchObject({ targetBranch: 'develop', targetCommit: baseCommit })

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }) as Task
  expect(git('rev-parse', 'develop')).toBe(shipped.shippedCommit)
})
