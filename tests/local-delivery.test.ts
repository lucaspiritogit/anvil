import { expect, test, vi } from 'vitest'
import { onTestCleanup } from './test-cleanup'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { GitDeliveryManager } from '../apps/server/src/git'
import { Store } from '../apps/server/src/store'
import { registerReviewHandlers } from '../apps/server/src/handlers/review'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import type { Project, Task } from '@anvil/protocol/types'

function setup(realGit = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-local-delivery-')))
  onTestCleanup(() => rmSync(home, { recursive: true, force: true }))
  const store = new Store(join(home, `${randomUUID()}`, 'config.json'), { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  onTestCleanup(() => store.close())
  const project: Project = {
    id: 'project', name: 'Project', path: home, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
  }
  store.addProject(project)
  const headCommit = '9'.repeat(40)
  const pushCalls: unknown[][] = []
  const updated: Task[] = []
  const gitDelivery = {
    commitPaths: vi.fn(async () => headCommit),
    getPushPreview: vi.fn(async () => ({
      targetBranch: 'main', targetCommit: headCommit, remote: 'origin',
      remoteTargetCommit: '1'.repeat(40), remoteUrlHash: 'f'.repeat(64)
    })),
    push: vi.fn(async (...args: unknown[]) => { pushCalls.push(args) }),
    getSyncStatus: vi.fn(async () => ({
      branch: 'main', localCommit: '1'.repeat(40), remoteCommit: '1'.repeat(40), ahead: 0, behind: 0, overlappingPaths: [] as string[]
    })),
    pull: vi.fn(async (_path: string, expected: { branch: string; remoteCommit: string }) => ({
      branch: expected.branch, localCommit: expected.remoteCommit, remoteCommit: expected.remoteCommit, ahead: 0, behind: 0, overlappingPaths: []
    })),
    getWorkingTreeDiff: vi.fn(async (_repoPath: string, _paths: string[]) => ({
      patch: '', commits: [], paths: [] as string[], filesChanged: 0, additions: 0, deletions: 0
    }))
  }
  const generateText = vi.fn(async () => 'feat: drafted by the agent')
  const registry = createHandlerRegistry()
  const runSessionTurn = vi.fn(async (_id: string, _input: { prompt: string }) => ({
    code: 0, result: { output: '```commit\nfix: drafted message\n```' }
  }))
  registerReviewHandlers(registry, {
    store,
    agentProcesses: { isRunning: () => false, generateText } as never,
    gitDelivery: realGit ? new GitDeliveryManager(join(home, 'worktrees')) : gitDelivery as never,
    send: (channel: string, payload: unknown) => {
      if (channel === 'task:updated') updated.push(payload as Task)
    },
    recordSystemEvent: (taskId: string, text: string) => { events.push({ taskId, text }) },
    requireFinishedTask: () => {},
    runSessionTurn: runSessionTurn as never
  })
  const events: { taskId: string; text: string }[] = []
  const addLocalTask = (overrides: Partial<Task> = {}): Task => store.addTask({
    id: randomUUID(), projectId: project.id, agentId: 'codex', agentLabel: 'Codex',
    checkoutMode: 'local',
    prompt: 'Change', title: 'Change thing', cwd: home, status: 'succeeded', startedAt: Date.now(),
    deliveryStatus: 'reviewable', reviewPaths: ['src/local.ts'],
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
    filesChanged: 1, additions: 1, deletions: 0,
    ...overrides
  })
  return { store, registry, headCommit, pushCalls, updated, events, gitDelivery, generateText, project, addLocalTask, runSessionTurn }
}

test('ship commits a local task with an agent-written message and records the shipped commit', async () => {
  const { store, registry, headCommit, pushCalls, gitDelivery, generateText, addLocalTask } = setup()
  const task = addLocalTask()

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, push: false }) as Task

  expect(generateText).toHaveBeenCalledTimes(1)
  expect(gitDelivery.commitPaths).toHaveBeenCalledWith(store.getProjects()[0].path, ['src/local.ts'], 'feat: drafted by the agent')
  expect(shipped).toMatchObject({ deliveryStatus: 'approved', headCommit, shippedCommit: headCommit })
  expect(shipped.pushedCommit).toBeUndefined()
  expect(pushCalls).toHaveLength(0)
})

test('ship uses the given message without drafting and pushes by default', async () => {
  const { store, registry, headCommit, pushCalls, gitDelivery, generateText, addLocalTask } = setup()
  const task = addLocalTask()

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, message: 'fix: written by hand' }) as Task

  expect(generateText).not.toHaveBeenCalled()
  expect(gitDelivery.commitPaths).toHaveBeenCalledWith(store.getProjects()[0].path, ['src/local.ts'], 'fix: written by hand')
  expect(shipped).toMatchObject({ shippedCommit: headCommit, pushedCommit: headCommit })
  expect(pushCalls).toHaveLength(1)
})

test('ship falls back to the task title when the agent cannot write a message', async () => {
  const { store, registry, gitDelivery, generateText, events, addLocalTask } = setup()
  generateText.mockRejectedValueOnce(new Error('agent offline'))
  const task = addLocalTask({ title: 'Recolor the header' })

  await registry.invoke('tasks:ship', { taskId: task.id, push: false })

  expect(gitDelivery.commitPaths).toHaveBeenCalledWith(store.getProjects()[0].path, ['src/local.ts'], 'Recolor the header')
  expect(events.some((event) => event.taskId === task.id && event.text.includes('could not write a commit message'))).toBe(true)
})

test('commit-local with push records the pushed head commit on the task', async () => {
  const { store, registry, headCommit, pushCalls, updated, addLocalTask } = setup()
  const task = addLocalTask()

  const committed = await registry.invoke('tasks:commit-local', { taskId: task.id, push: true, message: 'test: push me' }) as Task

  expect(committed).toMatchObject({ deliveryStatus: 'approved', headCommit, pushedCommit: headCommit })
  expect(pushCalls).toHaveLength(1)
  expect(store.getTask(task.id)).toMatchObject({ headCommit, pushedCommit: headCommit })
  expect(updated.at(-1)).toMatchObject({ id: task.id, pushedCommit: headCommit })
})

test('pushing a committed local task records the pushed head commit', async () => {
  const { store, registry, headCommit, pushCalls, updated, addLocalTask } = setup()
  const task = addLocalTask()
  await registry.invoke('tasks:commit-local', { taskId: task.id, push: false, message: 'test: push later' })

  const preview = await registry.invoke('tasks:push-preview', task.id)
  const pushed = await registry.invoke('tasks:push', { taskId: task.id, preview }) as Task

  expect(pushed).toMatchObject({ deliveryStatus: 'approved', headCommit, pushedCommit: headCommit })
  expect(pushCalls).toHaveLength(1)
  expect(store.getTask(task.id)?.pushedCommit).toBe(headCommit)
  expect(updated.at(-1)).toMatchObject({ id: task.id, pushedCommit: headCommit })
})

test('commit-local approves overlapping local tasks whose changes it committed', async () => {
  const { store, registry, headCommit, updated, events, gitDelivery, addLocalTask } = setup()
  const task = addLocalTask({ title: 'Recolor' })
  const sibling = addLocalTask()
  const unrelated = addLocalTask({ reviewPaths: ['src/other.ts'] })

  await registry.invoke('tasks:commit-local', { taskId: task.id, push: false, message: 'test: shared file' })

  expect(gitDelivery.getWorkingTreeDiff).toHaveBeenCalledTimes(1)
  expect(gitDelivery.getWorkingTreeDiff).toHaveBeenCalledWith(store.getProjects()[0].path, ['src/local.ts'])
  expect(store.getTask(sibling.id)).toMatchObject({ deliveryStatus: 'approved', headCommit })
  expect(store.getTask(unrelated.id)).toMatchObject({ deliveryStatus: 'reviewable' })
  expect(updated.at(-1)).toMatchObject({ id: sibling.id, deliveryStatus: 'approved' })
  expect(events).toContainEqual({ taskId: sibling.id, text: `Changes were committed with "Recolor" as ${headCommit.slice(0, 8)}.` })
})

test('commit-local refreshes overlapping local tasks that still have changes', async () => {
  const { store, registry, gitDelivery, addLocalTask } = setup()
  const task = addLocalTask()
  const sibling = addLocalTask({ reviewPaths: ['src/local.ts', 'src/rest.ts'], filesChanged: 2, additions: 4, deletions: 1 })
  gitDelivery.getWorkingTreeDiff.mockResolvedValueOnce({
    patch: 'diff --git a/src/rest.ts b/src/rest.ts', commits: [], paths: ['src/rest.ts'], filesChanged: 1, additions: 2, deletions: 0
  })

  await registry.invoke('tasks:commit-local', { taskId: task.id, push: false, message: 'test: partial overlap' })

  expect(store.getTask(sibling.id)).toMatchObject({
    deliveryStatus: 'reviewable', reviewPaths: ['src/rest.ts'], filesChanged: 1, additions: 2, deletions: 0
  })
  expect(store.getTask(sibling.id)?.headCommit).toBeUndefined()
})

test('ship failures are written to the task log and shown on the task', async () => {
  const { store, registry, events, gitDelivery, addLocalTask } = setup()
  const task = addLocalTask()
  gitDelivery.commitPaths.mockRejectedValueOnce(new Error('Git has no author name and email for this commit.'))

  await expect(registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }))
    .rejects.toThrow('Git has no author name and email for this commit.')

  expect(events).toContainEqual({ taskId: task.id, text: 'Could not ship: Git has no author name and email for this commit.' })
  expect(store.getTask(task.id)).toMatchObject({ deliveryStatus: 'reviewable', deliveryError: 'Could not ship: Git has no author name and email for this commit.' })

  const shipped = await registry.invoke('tasks:ship', { taskId: task.id, push: false, message: 'feat: ship' }) as Task
  expect(shipped.deliveryError).toBeUndefined()
})

test('commit-local with push refuses to commit when origin has new commits', async () => {
  const { store, registry, gitDelivery, addLocalTask } = setup()
  const task = addLocalTask()
  gitDelivery.getSyncStatus.mockResolvedValueOnce({
    branch: 'main', localCommit: '1'.repeat(40), remoteCommit: '2'.repeat(40), ahead: 0, behind: 2, overlappingPaths: []
  })

  await expect(registry.invoke('tasks:commit-local', { taskId: task.id, push: true, message: 'test: behind' }))
    .rejects.toThrow('origin/main has 2 new commits. Pull before committing and pushing.')

  expect(gitDelivery.commitPaths).not.toHaveBeenCalled()
  expect(store.getTask(task.id)).toMatchObject({ deliveryStatus: 'reviewable' })
})

test('pull fast-forwards the checkout and refreshes local task diffs', async () => {
  const { store, registry, events, gitDelivery, addLocalTask } = setup()
  const task = addLocalTask()
  const sibling = addLocalTask({ reviewPaths: ['src/rest.ts'] })
  gitDelivery.getWorkingTreeDiff.mockImplementation(async (_repoPath: string, paths: string[]) => ({
    patch: 'diff', commits: [], paths, filesChanged: 1, additions: 7, deletions: 3
  }))
  const target = { branch: 'main', localCommit: '1'.repeat(40), remoteCommit: '2'.repeat(40) }

  const status = await registry.invoke('tasks:pull', { taskId: task.id, ...target })

  expect(status).toMatchObject({ localCommit: target.remoteCommit, behind: 0 })
  expect(gitDelivery.pull).toHaveBeenCalledWith(store.getProjects()[0].path, target, expect.any(Function))
  expect(store.getTask(task.id)).toMatchObject({ deliveryStatus: 'reviewable', additions: 7, deletions: 3 })
  expect(store.getTask(sibling.id)).toMatchObject({ deliveryStatus: 'reviewable', additions: 7, deletions: 3 })
  expect(events).toContainEqual({ taskId: task.id, text: 'Pulled main from origin, fast-forwarding 11111111 to 22222222.' })
})

test.each(['normal', 'during draft', 'same path', 'other path'])('local Ship pushes only when it creates the commit (%s)', async (scenario) => {
  const { project, registry, addLocalTask, runSessionTurn, events, store } = setup(true)
  const git = (...args: string[]) => execFileSync('git', ['-C', project.path, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Anvil test')
  git('config', 'user.email', 'anvil-test@example.invalid')
  git('init', '--bare', 'origin.git')
  git('remote', 'add', 'origin', join(project.path, 'origin.git'))
  git('commit', '--allow-empty', '-m', 'Base')
  git('push', 'origin', 'main')
  const base = git('rev-parse', 'HEAD')
  const task = addLocalTask({ reviewPaths: ['file.txt'], sessionId: 'existing-session' })
  const file = scenario === 'other path' ? 'other.txt' : 'file.txt'
  writeFileSync(join(project.path, file), scenario === 'normal' ? 'task change' : 'independent change')
  const commit = () => {
    git('add', file)
    git('commit', '-m', 'fix: already committed')
  }
  if (scenario === 'same path' || scenario === 'other path') commit()
  if (scenario === 'during draft') runSessionTurn.mockImplementationOnce(async () => {
    commit()
    return { code: 0, result: { output: '```commit\nfix: draft\n```' } }
  })
  const ship = registry.invoke('tasks:ship', { taskId: task.id, push: true })
  if (scenario !== 'normal') {
    await expect(ship).rejects.toThrow('no uncommitted changes')
    expect(store.getTask(task.id)?.deliveryStatus).toBe('reviewable')
    expect(git('--git-dir=origin.git', 'rev-parse', 'main')).toBe(base)
    return
  }
  const shipped = await ship
  const head = git('rev-parse', 'HEAD')
  expect(runSessionTurn.mock.calls[0][1].prompt).toContain('Only draft a commit message')
  expect(git('rev-parse', 'HEAD^')).toBe(base)
  expect(git('--git-dir=origin.git', 'rev-parse', 'main')).toBe(head)
  expect(shipped).toMatchObject({ deliveryStatus: 'approved', headCommit: head, shippedCommit: head, pushedCommit: head })
  const subject = git('log', '-1', '--format=%s')
  expect(events).toContainEqual({ taskId: task.id, text: `Shipped 1 task file as ${head.slice(0, 8)}: ${subject}` })
})
