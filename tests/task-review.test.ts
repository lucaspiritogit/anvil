import { expect, test } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import {
  compareTasksByInboxOrder,
  isTaskFinishedUnseen,
  isTaskWorking,
  taskActivityAt,
  taskAttentionRank,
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

test('inbox rank orders unseen finished, working, queued, then opened idle sessions', () => {
  const unseenReview = makeTask({ id: 'review', deliveryStatus: 'reviewable' })
  const unseenApproved = makeTask({ id: 'approved', deliveryStatus: 'approved' })
  const unseenNoChanges = makeTask({ id: 'no-changes', deliveryStatus: 'no_changes' })
  const unseenLocal = makeTask({ id: 'local', checkoutMode: 'local', deliveryStatus: 'reviewable' })
  const unseenFailed = makeTask({ id: 'failed', status: 'failed', deliveryStatus: 'agent_failed' })
  const running = makeTask({ id: 'running', status: 'running', deliveryStatus: 'working', endedAt: undefined })
  const finalizing = makeTask({ id: 'finalizing', deliveryStatus: 'finalizing' })
  const didNotCommit = makeTask({ id: 'did-not-commit', deliveryStatus: 'did_not_commit' })
  const conflict = makeTask({ id: 'conflict', deliveryStatus: 'merge_conflict' })
  const queued = makeTask({ id: 'queued', status: 'pending', deliveryStatus: 'preparing', endedAt: undefined })
  const cancelled = makeTask({ id: 'cancelled', status: 'cancelled', deliveryStatus: 'unavailable' })

  for (const finished of [unseenReview, unseenApproved, unseenNoChanges, unseenLocal, unseenFailed]) {
    expect(taskAttentionRank(finished, undefined)).toBe(0)
    expect(taskAttentionRank(finished, 150)).toBe(0)
    expect(taskAttentionRank(finished, 200)).toBe(3)
    expect(taskAttentionRank(finished, 250)).toBe(3)
  }

  expect(taskNeedsReview(unseenReview, 250)).toBe(true)

  for (const working of [running, finalizing, didNotCommit, conflict]) {
    expect(taskAttentionRank(working, undefined)).toBe(1)
    expect(taskAttentionRank(working, 250)).toBe(1)
  }

  expect(taskAttentionRank(queued, undefined)).toBe(2)
  expect(taskAttentionRank(cancelled, undefined)).toBe(3)
  expect(taskAttentionRank(makeTask({ settledAt: 300 }), undefined)).toBe(3)
})

test('inbox comparator sorts by attention rank and tie-breaks by most recent activity', () => {
  const unseenOld = makeTask({ id: 'unseen-old', deliveryStatus: 'reviewable', startedAt: 10, endedAt: 100 })
  const unseenNew = makeTask({ id: 'unseen-new', status: 'failed', deliveryStatus: 'agent_failed', startedAt: 20, endedAt: 300 })
  const workingOld = makeTask({ id: 'working-old', status: 'running', deliveryStatus: 'working', startedAt: 150, endedAt: undefined })
  const workingNew = makeTask({ id: 'working-new', deliveryStatus: 'merge_conflict', startedAt: 50, endedAt: 400 })
  const queued = makeTask({ id: 'queued', status: 'pending', deliveryStatus: 'preparing', startedAt: 500, endedAt: undefined })
  const openedNew = makeTask({ id: 'opened-new', deliveryStatus: 'reviewable', startedAt: 10, endedAt: 600 })
  const openedOld = makeTask({ id: 'opened-old', deliveryStatus: 'no_changes', startedAt: 10, endedAt: 200 })

  expect(taskActivityAt(workingOld)).toBe(150)
  expect(taskActivityAt(openedNew)).toBe(600)

  const seenAt = { 'opened-new': 650, 'opened-old': 250 }
  const sorted = [openedOld, queued, workingOld, unseenOld, openedNew, workingNew, unseenNew]
    .sort((first, second) => compareTasksByInboxOrder(first, second, seenAt))

  expect(sorted.map((task) => task.id)).toEqual([
    'unseen-new',
    'unseen-old',
    'working-new',
    'working-old',
    'queued',
    'opened-new',
    'opened-old'
  ])
})
