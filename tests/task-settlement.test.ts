import { rendererEvent } from './renderer-fixture'
import { expect, test, vi } from 'vitest'
import { join } from 'node:path'
import { Store } from '../apps/server/src/store'
import { TaskIssues } from '../apps/server/src/tasks/task-issues'
import { registerTestIpc } from './test-ipc'
import type { Task } from '@anvil/protocol/types'
import { GitDeliveryManager, handlers, testHome } from './issue-tracker-doubles'
import { TASK_SETTLE_TTL_MS, settlementDeadline } from '@anvil/protocol/task-settlement'

test('settles eligible tasks at the review TTL and persists manual settlement', async () => {
  const options = { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') }
  const database = join(testHome, '.anvil-composer/config.json')
  const store = new Store(database, options)
  const releaseWorktree = vi.spyOn(GitDeliveryManager.prototype, 'releaseWorktree')
  registerTestIpc()
  store.addProject({
    id: 'project', name: 'Test', path: testHome, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
  })
  const call = (name: string, input?: unknown): any => handlers.get(name)!(rendererEvent, input)
  let now = 1_800_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const addTask = (id: string, patch: Partial<Task> = {}): Task => {
    const task: Task = {
      workspaceId: 'default',
      id, projectId: 'project', title: id, prompt: id, agentId: 'codex', agentLabel: 'Codex',
      cwd: testHome, status: 'succeeded', deliveryStatus: 'reviewable', branchName: 'task',
      headCommit: 'a'.repeat(40),
      startedAt: now - 24 * 60 * 60 * 1000, endedAt: now - 3 * 24 * 60 * 60 * 1000,
      inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0,
      filesChanged: 1, additions: 1, deletions: 0, ...patch
    }
    store.addTask(task)
    store.appendEvent({ id: `${id}-output`, taskId: id, ts: now, stream: 'stdout', kind: 'output', category: 'message', text: 'Task completed' })
    store.saveTaskExecution({ ...new TaskIssues(store).initialize(id, testHome), phase: 'complete' })
    return task
  }
  try {
    const inbox = addTask('inbox')
    const action = { taskId: inbox.id, activityAt: inbox.endedAt }
    call('tasks:triage', { ...action, snoozedUntil: now + 60000 })
    call('tasks:triage', { ...action, read: false })
    expect(store.getTask(inbox.id)?.triage).toEqual({ seenAt: 0, snoozedUntil: now + 60000 })
    call('tasks:triage', { ...action, read: true, snoozedUntil: 0 })
    expect(store.getTask(inbox.id)?.triage).toEqual({ seenAt: inbox.endedAt })
    store.updateTask(inbox.id, { endedAt: now })
    call('tasks:triage', { ...action, read: true })
    expect(store.getTask(inbox.id)?.triage).toBeUndefined()
    const file = { taskId: inbox.id, path: 'file.ts', fingerprint: 'file-v1', viewed: true, completedHead: inbox.headCommit }
    call('tasks:review-file', file)
    expect(store.getTask(inbox.id)?.reviewState).toEqual({ files: { 'file.ts': 'file-v1' }, baseline: inbox.headCommit })
    store.updateTask(inbox.id, { headCommit: 'b'.repeat(40) })
    expect((await call('tasks:compare', { taskId: inbox.id, from: 'baseline' })).patch).toBe(inbox.headCommit + '..' + 'b'.repeat(40))
    await expect(call('tasks:compare', { taskId: inbox.id, from: 'checkpoint', checkpointId: 'missing' })).rejects.toThrow(/no longer available/)
    const older = store.saveCheckpoint(inbox, 'Task started', 'c'.repeat(40))
    const newer = store.saveCheckpoint(inbox, 'Stage · implement', 'd'.repeat(40))
    expect((await call('tasks:compare', { taskId: inbox.id, from: 'checkpoint', checkpointId: older.id, toCheckpointId: newer.id })).patch)
      .toBe(older.commit + '..' + newer.commit)
    call('tasks:review-file', { ...file, viewed: false })
    expect(store.getTask(inbox.id)?.reviewState?.files).toEqual({})
    addTask('reviewed')
    const approved: Task = await call('tasks:approve', { taskId: 'reviewed', preview: await call('tasks:merge-preview', 'reviewed') })
    expect(approved.reviewedAt).toBe(now)
    now += 15 * 60_000 - 1
    call('tasks:list')
    expect(store.getTask('reviewed')?.settledAt, 'Approval starts a fresh 15-minute countdown, not task creation').toBe(undefined)
    now += 1
    call('tasks:list')
    expect(store.getTask('reviewed')?.settledAt, 'Settles at the 15-minute boundary').toBe(now)
    expect(releaseWorktree).toHaveBeenCalledWith(testHome, 'reviewed', 'task')
    expect(store.getTaskExecution('reviewed'), 'Settling retains execution metadata').toBeTruthy()
    expect(store.readEvents('reviewed').length, 'Settling retains output').toBeTruthy()

    addTask('manual', { deliveryStatus: 'approved', reviewedAt: now })
    const manual: Task = call('tasks:settle', 'manual')
    expect(manual.settledAt, 'Manual settling does not wait for the TTL').toBe(now)
    expect(releaseWorktree).toHaveBeenCalledWith(testHome, 'manual', 'task')
    now += 1
    expect(call('tasks:settle', 'manual').settledAt, 'Settling is idempotent').toBe(manual.settledAt)

    for (const [id, patch] of [
      ['unreviewed', {}],
      ['running', { status: 'running', deliveryStatus: 'working' }],
      ['failed', { status: 'failed', deliveryStatus: 'agent_failed' }],
      ['cancelled', { status: 'cancelled', deliveryStatus: 'agent_failed' }]
    ] as [string, Partial<Task>][]) {
      addTask(id, patch)
      expect(() => call('tasks:settle', id)).toThrow(id === 'running' ? /not finished executing/ : /successful, reviewed/)
    }
    addTask('merge-conflict', {
      deliveryStatus: 'merge_conflict',
      mergeConflict: {
        id: 'conflict', taskId: 'merge-conflict', workspaceId: 'default', projectId: 'project',
        repositoryRoot: testHome, sourceBranch: 'task', targetBranch: 'main',
        sourceCommit: 'a'.repeat(40), targetCommit: 'b'.repeat(40), mergeHeadCommit: 'a'.repeat(40),
        conflictedFiles: ['src/conflicted.ts'], requestedAction: 'merge', createdAt: now
      }
    })
    expect(() => call('tasks:settle', 'merge-conflict')).toThrow(/successful, reviewed/)
    addTask('no-changes', { deliveryStatus: 'no_changes' })
    addTask('legacy-approved', { deliveryStatus: 'approved' })
    call('tasks:list')
    expect(store.getTask('no-changes')?.settledAt, 'No-change successes need no code review').toBeTruthy()
    expect(store.getTask('legacy-approved')?.settledAt, 'Older approvals fall back to completion time').toBeTruthy()
    for (const id of ['unreviewed', 'running', 'failed', 'cancelled', 'merge-conflict']) {
      expect(store.getTask(id)?.settledAt, `${id} must remain visible regardless of age`).toBe(undefined)
    }

    const restored = call('tasks:unarchive', 'no-changes')
    expect(restored.settledAt).toBeUndefined()
    expect(restored.unarchivedAt).toBe(now)
    now += 1
    expect(call('tasks:unarchive', 'no-changes').unarchivedAt).toBe(restored.unarchivedAt)
    call('tasks:list')
    const restarted = new Store(database, options)
    expect(restarted.getTask('no-changes')?.settledAt).toBeUndefined()
    expect(restarted.getTask('no-changes')?.unarchivedAt).toBe(restored.unarchivedAt)
    expect(restarted.getTask('manual')?.settledAt).toBe(manual.settledAt)
    expect(restarted.getTask('reviewed')?.reviewedAt).toBe(approved.reviewedAt)
    restarted.close()
    store.updateTask('manual', { status: 'running' })
    expect(store.getTask('manual')?.settledAt, 'Resuming a task returns it to active work').toBe(undefined)
    expect(store.getTask('manual')?.reviewedAt).toBe(undefined)
  } finally {
    store.close()
  }
})

test('archives shipped tasks on a configurable countdown that interaction restarts', () => {
  const minute = 60_000
  const options = { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') }
  const database = join(testHome, '.anvil-composer/config.json')
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date', 'setInterval', 'clearInterval'] })
  const store = new Store(database, options)
  registerTestIpc()
  const call = (name: string, input?: unknown): any => handlers.get(name)!(rendererEvent, input)
  const archived = (id: string) => store.getTask(id)?.settledAt !== undefined
  const add = (id: string, patch: Partial<Task> = {}): Task => store.addTask({
    workspaceId: 'default', id, projectId: 'countdown', title: id, prompt: id, agentId: 'codex', agentLabel: 'Codex', cwd: testHome,
    status: 'succeeded', deliveryStatus: 'approved', startedAt: 1, endedAt: Date.now(), reviewedAt: Date.now(),
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0, filesChanged: 1, additions: 1, deletions: 0, ...patch
  })
  try {
    store.addProject({
      id: 'countdown', name: 'Countdown', path: join(testHome, 'countdown'), createdAt: 0,
      monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
    })
    expect(store.getSettings().shippedArchiveMinutes).toBe(15)
    add('idle')
    add('opened')
    add('read')
    add('snoozed', { triage: { snoozedUntil: Date.now() + 60 * minute } })
    add('queued', { promptQueue: [{ id: 'q', message: 'Next', queuedAt: 1 }] })
    add('unchanged', { deliveryStatus: 'no_changes' })
    add('local', { checkoutMode: 'local' })
    add('session', { kind: 'session' })
    vi.advanceTimersByTime(10 * minute)
    call('tasks:viewing', { clientId: 'window', taskId: 'opened', open: true })
    call('tasks:triage', { taskId: 'read', activityAt: store.getTask('read')!.endedAt, read: true })
    vi.advanceTimersByTime(6 * minute)
    expect(archived('idle'), 'The timer archives without a client request').toBe(true)
    expect(['opened', 'read', 'snoozed', 'queued', 'unchanged', 'local', 'session'].filter(archived)).toEqual([])

    for (let elapsed = 0; elapsed < 40; elapsed++) {
      call('tasks:viewing', { clientId: 'window', taskId: 'opened', open: true })
      vi.advanceTimersByTime(minute)
    }
    expect(archived('read')).toBe(true)
    expect(archived('opened'), 'An open task stays').toBe(false)
    vi.setSystemTime(Date.now() + 60 * minute)
    call('tasks:list')
    expect(archived('opened'), 'An open task stays after the computer sleeps').toBe(false)

    call('tasks:viewing', { clientId: 'window', taskId: 'opened', open: false })
    const closedAt = Date.now()
    vi.advanceTimersByTime(14 * minute)
    expect(archived('opened'), 'Closing restarts the countdown').toBe(false)
    const restarted = new Store(database, options)
    expect(settlementDeadline(restarted.getTask('opened')!), 'The deadline survives a restart').toBe(closedAt + 15 * minute)
    restarted.close()
    vi.advanceTimersByTime(2 * minute)
    expect(archived('opened')).toBe(true)

    call('tasks:unarchive', 'opened')
    vi.advanceTimersByTime(14 * minute)
    expect(archived('opened')).toBe(false)
    vi.advanceTimersByTime(2 * minute)
    expect(archived('opened')).toBe(true)

    store.setSettings({ shippedArchiveMinutes: 60 })
    add('hour')
    vi.advanceTimersByTime(59 * minute)
    expect(archived('hour')).toBe(false)
    vi.advanceTimersByTime(2 * minute)
    expect(archived('hour')).toBe(true)
    expect(() => store.setSettings({ shippedArchiveMinutes: 0 })).toThrow(/archive delay/)

    add('crashed')
    call('tasks:viewing', { clientId: 'gone', taskId: 'crashed', open: true })
    vi.advanceTimersByTime(62 * minute)
    expect(archived('crashed'), 'A client that disappeared stops holding the task').toBe(true)
    expect(['queued', 'unchanged', 'local', 'session'].filter(archived)).toEqual([])
    vi.setSystemTime(Date.now() + TASK_SETTLE_TTL_MS)
    call('tasks:list')
    expect(['unchanged', 'local', 'session'].filter(archived)).toEqual(['unchanged', 'local'])
  } finally {
    store.close()
    vi.useRealTimers()
  }
})

test('never settles a session on the TTL but archives it on request', () => {
  const store = new Store(join(testHome, 'session-settlement/config.json'), { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  try {
    const idle: Task = {
      workspaceId: 'default', id: 'idle-task', title: 'Idle', prompt: 'Idle', agentId: 'codex', agentLabel: 'Codex',
      cwd: testHome, checkoutMode: 'local', status: 'succeeded', deliveryStatus: 'no_changes', startedAt: 1, endedAt: 2,
      inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0, filesChanged: 0, additions: 0, deletions: 0
    }
    store.addTask(idle)
    store.addTask({ ...idle, id: 'idle-session', kind: 'session' })
    expect(settlementDeadline(store.getTask('idle-task')!)).toBe(2 + TASK_SETTLE_TTL_MS)
    expect(settlementDeadline(store.getTask('idle-session')!)).toBeUndefined()
    const later = 2 + TASK_SETTLE_TTL_MS * 10
    expect(store.settleDueTasks(later).map((task) => task.id)).toEqual(['idle-task'])
    expect(store.getTask('idle-session')?.settledAt).toBeUndefined()
    expect(store.settleTask('idle-session', later)).toMatchObject({ kind: 'session', settledAt: later })
    expect(store.unarchiveTask('idle-session').settledAt).toBeUndefined()
    expect(store.settleDueTasks(later + TASK_SETTLE_TTL_MS * 10)).toEqual([])
  } finally {
    store.close()
  }
})

test('retries branch-aware cleanup for tasks settled before startup', () => {
  const options = { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') }
  const database = join(testHome, '.anvil-composer/config.json')
  const store = new Store(database, options)
  store.addProject({
    id: 'project', name: 'Test', path: testHome, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
  })
  store.addTask({
    workspaceId: 'default', id: 'settled', projectId: 'project', title: 'Settled', prompt: 'Settled',
    agentId: 'codex', agentLabel: 'Codex', cwd: testHome, status: 'succeeded', deliveryStatus: 'approved',
    branchName: 'anvil/settled', startedAt: 1, endedAt: 2, reviewedAt: 3, settledAt: 4,
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0,
    filesChanged: 1, additions: 1, deletions: 0
  })
  store.close()

  const releaseWorktree = vi.spyOn(GitDeliveryManager.prototype, 'releaseWorktree')
  registerTestIpc()
  expect(releaseWorktree).toHaveBeenCalledWith(testHome, 'settled', 'anvil/settled')
})
