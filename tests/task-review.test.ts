import { expect, test } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import {
  compareTasksInInboxGroup,
  isTaskFinishedUnseen,
  isTaskWorking,
  taskActivityAt,
  taskInboxGroup,
  taskNeedsReview
} from '@anvil/protocol/task-review'

const makeTask = (patch: Partial<Task> = {}): Task => ({
  workspaceId: 'default', id: 'task', projectId: 'project', title: 'task', prompt: 'task',
  agentId: 'codex', agentLabel: 'Codex', cwd: '/tmp/project', status: 'succeeded',
  deliveryStatus: 'no_changes', startedAt: 100, endedAt: 200,
  inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0,
  filesChanged: 0, additions: 0, deletions: 0,
  ...patch
})

test('finished tasks of any checkout mode need review until they are seen', () => {
  for (const checkoutMode of ['local', 'worktree'] as const) {
    const task = makeTask({ checkoutMode })
    expect(taskNeedsReview(task, undefined)).toBe(true)
    expect(taskNeedsReview(task, 150)).toBe(true)
    expect(taskNeedsReview(task, 250)).toBe(false)
  }
})

test('reviewable delivery keeps the review state even after the task is seen', () => {
  for (const checkoutMode of ['local', 'worktree'] as const) {
    expect(taskNeedsReview(makeTask({ checkoutMode, deliveryStatus: 'reviewable' }), 250)).toBe(true)
  }
})

test('approved, settled, and unfinished tasks never need review', () => {
  expect(taskNeedsReview(makeTask({ deliveryStatus: 'approved' }), undefined)).toBe(false)
  expect(taskNeedsReview(makeTask({ checkoutMode: 'local', deliveryStatus: 'approved' }), undefined)).toBe(false)
  expect(taskNeedsReview(makeTask({ settledAt: 300 }), undefined)).toBe(false)
  expect(taskNeedsReview(makeTask({ status: 'running', endedAt: undefined }), undefined)).toBe(false)
  expect(taskNeedsReview(makeTask({ status: 'failed' }), undefined)).toBe(false)
})

test('unseen tracking compares against the finish time and includes failed tasks', () => {
  expect(isTaskFinishedUnseen(makeTask({ endedAt: undefined }), 50)).toBe(true)
  expect(isTaskFinishedUnseen(makeTask({ endedAt: undefined }), 150)).toBe(false)
  expect(isTaskFinishedUnseen(makeTask({ status: 'failed', deliveryStatus: 'agent_failed' }), undefined)).toBe(true)
  expect(isTaskFinishedUnseen(makeTask({ status: 'failed', deliveryStatus: 'agent_failed' }), 200)).toBe(false)
  expect(isTaskFinishedUnseen(makeTask({ status: 'cancelled' }), undefined)).toBe(false)
  expect(isTaskFinishedUnseen(makeTask({ settledAt: 300 }), undefined)).toBe(false)
})

test('working detection covers running tasks and active delivery states', () => {
  expect(isTaskWorking(makeTask({ status: 'running', deliveryStatus: 'working', endedAt: undefined }))).toBe(true)
  expect(isTaskWorking(makeTask({ deliveryStatus: 'finalizing' }))).toBe(true)
  expect(isTaskWorking(makeTask({ deliveryStatus: 'did_not_commit' }))).toBe(true)
  expect(isTaskWorking(makeTask({ deliveryStatus: 'merge_conflict' }))).toBe(true)
  expect(isTaskWorking(makeTask({ status: 'pending', deliveryStatus: 'preparing', endedAt: undefined }))).toBe(false)
  expect(isTaskWorking(makeTask({ deliveryStatus: 'reviewable' }))).toBe(false)
  expect(isTaskWorking(makeTask({ deliveryStatus: 'merge_conflict', settledAt: 300 }))).toBe(false)
})

test('inbox groups follow what a task needs, not whether it was opened', () => {
  const review = makeTask({ id: 'review', deliveryStatus: 'reviewable' })
  const localReview = makeTask({ id: 'local', checkoutMode: 'local', deliveryStatus: 'reviewable' })
  const agentFailed = makeTask({ id: 'failed', status: 'failed', deliveryStatus: 'agent_failed' })
  const deliveryFailed = makeTask({ id: 'delivery-failed', deliveryStatus: 'failed' })
  for (const waiting of [review, localReview, agentFailed, deliveryFailed]) {
    expect(taskInboxGroup(waiting, undefined)).toBe('needs-you')
    expect(taskInboxGroup(waiting, 250)).toBe('needs-you')
  }

  const approved = makeTask({ id: 'approved', deliveryStatus: 'approved' })
  const noChanges = makeTask({ id: 'no-changes', deliveryStatus: 'no_changes' })
  const localDone = makeTask({ id: 'local-done', checkoutMode: 'local', deliveryStatus: 'unavailable' })
  for (const finished of [approved, noChanges, localDone]) {
    expect(taskInboxGroup(finished, undefined)).toBe('needs-you')
    expect(taskInboxGroup(finished, 150)).toBe('needs-you')
    expect(taskInboxGroup(finished, 200)).toBe('done')
  }

  const running = makeTask({ id: 'running', status: 'running', deliveryStatus: 'working', endedAt: undefined })
  const finalizing = makeTask({ id: 'finalizing', deliveryStatus: 'finalizing' })
  const didNotCommit = makeTask({ id: 'did-not-commit', deliveryStatus: 'did_not_commit' })
  const conflict = makeTask({ id: 'conflict', deliveryStatus: 'merge_conflict' })
  const queued = makeTask({ id: 'queued', status: 'pending', deliveryStatus: 'preparing', endedAt: undefined })
  for (const working of [running, finalizing, didNotCommit, conflict, queued]) {
    expect(taskInboxGroup(working, undefined)).toBe('working')
    expect(taskInboxGroup(working, 250)).toBe('working')
  }

  expect(taskInboxGroup(makeTask({ status: 'cancelled', deliveryStatus: 'unavailable' }), undefined)).toBe('done')
})

test('tasks in one inbox group sort by most recent activity with queued tasks last', () => {
  const runningOld = makeTask({ id: 'running-old', status: 'running', deliveryStatus: 'working', startedAt: 150, endedAt: undefined })
  const conflictNew = makeTask({ id: 'conflict-new', deliveryStatus: 'merge_conflict', startedAt: 50, endedAt: 400 })
  const queued = makeTask({ id: 'queued', status: 'pending', deliveryStatus: 'preparing', startedAt: 500, endedAt: undefined })

  expect(taskActivityAt(runningOld)).toBe(150)
  expect(taskActivityAt(conflictNew)).toBe(400)
  expect([queued, runningOld, conflictNew].sort(compareTasksInInboxGroup).map((task) => task.id)).toEqual([
    'conflict-new',
    'running-old',
    'queued'
  ])
})
