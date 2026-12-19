import { expect, test } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../apps/server/src/store'
import { GitDeliveryManager } from '../apps/server/src/git'
import { git } from '../apps/server/src/git/command'
import { captureCheckpoint, restoreFiles } from '../apps/server/src/tasks/checkpoints'
import { migrationsFolder } from './migration-fixture'
import { resolveBranch } from '../apps/server/src/tasks/handoff'
import { onTestCleanup } from './test-cleanup'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'checkpoint-test-'))
  const store = new Store(':memory:', { migrationsFolder })
  const gitDelivery = new GitDeliveryManager(join(root, 'trees'))
  onTestCleanup(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  store.addProject({ id: 'project', name: 'Example', path: root, createdAt: 1, monthlyTokenLimit: null,
    monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  store.addTask({ id: 'task', projectId: 'project', prompt: 'Test', title: 'Task', cwd: root, checkoutMode: 'local',
    agentId: 'codex', agentLabel: 'Codex', startedAt: 1, status: 'succeeded', deliveryStatus: 'no_changes',
    sessionId: 'old', inputTokens: 5, outputTokens: 3, totalTokens: 8, cachedTokens: 0, costUsd: null,
    filesChanged: 0, additions: 0, deletions: 0 })
  return { store, root, gitDelivery }
}

test('rewinding preserves alternate history, usage and recovery checkpoints', async () => {
  const context = fixture()
  const { store } = context
  const message = (id: string) => store.appendEvent({ id, taskId: 'task', kind: 'output', category: 'message', stream: 'stdout', text: id, ts: 1 })
  const task = () => store.getTask('task')!
  message('first')
  const first = await captureCheckpoint(context, task(), 'Manual')
  expect(first.commit).toBeNull()
  message('second')
  const backup = await captureCheckpoint(context, task(), 'Before restore')
  store.restoreConversation('task', first.id)
  expect(task().sessionId).toBeUndefined()
  expect(task().totalTokens).toBe(8)
  message('alternate')
  const alternate = await captureCheckpoint(context, task(), 'Manual')
  expect(store.readEvents('task').map(e => e.id)).toEqual(['first', 'alternate'])
  expect(store.checkpointConversation('task', backup.id, 10).map(e => e.text)).toEqual(['first', 'second'])
  store.restoreConversation('task', backup.id)
  expect(store.readConversation('task', 10).map(e => e.text)).toEqual(['first', 'second'])
  store.restoreConversation('task', alternate.id)
  expect(store.readTaskOutput('task', { limit: 10 }).events.map(e => e.text)).toEqual(['first', 'alternate'])
  expect(store.listCheckpoints('task')[0].id).toBe(alternate.id)
  await expect(restoreFiles(context, task(), first, task)).rejects.toThrow(/worktree/)
})

test('isolated restores preserve branch history and refuse dirty or shared worktrees', async () => {
  const context = fixture()
  const { root, store, gitDelivery } = context
  await git(root, ['init'])
  await git(root, ['config', 'user.email', 'example@example.invalid'])
  await git(root, ['config', 'user.name', 'Example'])
  writeFileSync(join(root, 'file'), 'initial')
  await git(root, ['add', 'file'])
  await git(root, ['commit', '-m', 'base'])
  const baseCommit = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim()
  const cwd = gitDelivery.taskWorktreePath('task')
  await git(root, ['worktree', 'add', '-b', 'test-branch', cwd])
  store.updateTask('task', { checkoutMode: 'worktree', branchName: 'test-branch', baseCommit, cwd })
  const task = () => store.getTask('task')!
  const first = await captureCheckpoint(context, task(), 'Manual')
  expect(first.commit).toBeTruthy()
  writeFileSync(join(cwd, 'file'), 'changed')
  const checkpoint = await captureCheckpoint(context, task(), 'With changes')
  const branch = resolveBranch(store, task().workspaceId, {
    agentId: 'codex', prompt: 'Explore', projectId: 'project', checkoutMode: 'worktree',
    branchOf: { taskId: task().id, kind: 'implementation', checkpointId: checkpoint.id }
  })!
  const fork = await gitDelivery.prepareBranch(root, 'fork', undefined, branch.origin.base)
  expect(readFileSync(join(fork.cwd, 'file'), 'utf8')).toBe('changed')
  expect((await git(fork.cwd, ['rev-parse', 'HEAD^'])).stdout.trim()).toBe(baseCommit)
  expect((await git(fork.cwd, ['rev-parse', 'HEAD'])).stdout.trim()).not.toBe(checkpoint.commit)
  expect((await git(root, ['rev-parse', 'HEAD'])).stdout.trim()).toBe(baseCommit)
  await expect(restoreFiles(context, task(), first, task)).rejects.toThrow(/pending/)
  await git(cwd, ['commit', '-am', 'change'])
  const previous = (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim()
  const restored = await restoreFiles(context, task(), first, task)
  expect(restored.filesChanged).toBe(0)
  expect(readFileSync(join(cwd, 'file'), 'utf8')).toBe('initial')
  expect((await git(cwd, ['rev-parse', 'HEAD^'])).stdout.trim()).toBe(previous)
  store.addTask({ ...task(), id: 'other' })
  await expect(restoreFiles(context, task(), first, task)).rejects.toThrow(/isolated/)
}, 30000)
