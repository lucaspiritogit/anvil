import { expect, test } from 'vitest'
import type { BoardCard } from '@anvil/protocol/board'
import type { Issue, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { boardItems, placeBoardItems, taskColumn } from '../apps/web/src/components/board-items'

const makeTask = (id: string, patch: Partial<Task> = {}): Task => ({
  workspaceId: 'ws-1',
  id,
  projectId: 'proj-a',
  title: `Task ${id}`,
  prompt: `Prompt for ${id}`,
  agentId: 'codex',
  agentLabel: 'Codex',
  cwd: '/tmp/proj-a',
  status: 'succeeded',
  deliveryStatus: 'no_changes',
  startedAt: 100,
  endedAt: 200,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  filesChanged: 0,
  additions: 0,
  deletions: 0,
  ...patch
})

const makeIssue = (id: string, status: Issue['status']): Issue => ({
  id, parentId: 'parent', title: id, description: '', checklist: [], validation: '', labels: [], priority: 'medium', dependencies: [], status
})

const makeCard = (id: string, patch: Partial<BoardCard> = {}): BoardCard => ({
  id, workspaceId: 'ws-1', title: id, description: '', status: 'todo', priority: 'none', createdAt: 300, ...patch
})

const ids = (columns: ReturnType<typeof boardItems>) =>
  Object.fromEntries(Object.entries(columns).map(([column, items]) => [column, items.map((item) => item.id)]))

test('tasks land in columns by workflow state, not by whether they were seen', () => {
  expect(taskColumn(makeTask('pending', { status: 'pending', deliveryStatus: 'preparing' }))).toBe('in-progress')
  expect(taskColumn(makeTask('running', { status: 'running', deliveryStatus: 'working' }))).toBe('in-progress')
  expect(taskColumn(makeTask('review', { deliveryStatus: 'reviewable' }))).toBe('in-review')
  expect(taskColumn(makeTask('failed', { status: 'failed', deliveryStatus: 'agent_failed' }))).toBe('in-review')
  expect(taskColumn(makeTask('approved', { deliveryStatus: 'approved' }))).toBe('done')
  expect(taskColumn(makeTask('no-changes'))).toBe('done')
  expect(taskColumn(makeTask('cancelled', { status: 'cancelled' }))).toBe('canceled')
  expect(taskColumn(makeTask('archived-review', { deliveryStatus: 'reviewable', settledAt: 400 }))).toBe('done')
  expect(taskColumn(makeTask('archived-failed', { status: 'failed', settledAt: 400 }))).toBe('canceled')
})

test('cards, tasks and sub-issues share columns, newest first, without sessions or other workspaces', () => {
  const snapshot: TaskIssueSnapshot = {
    parent: { id: 'parent', anvilTaskId: 'running', title: 'Parent', description: '' },
    children: [makeIssue('queued', 'queued'), makeIssue('working', 'working'), makeIssue('blocked', 'blocked'), { ...makeIssue('complete', 'complete'), completedAt: 500 }]
  }
  const columns = boardItems({
    workspaceId: 'ws-1',
    tasks: [
      makeTask('running', { status: 'running', deliveryStatus: 'working', startedAt: 150, endedAt: undefined }),
      makeTask('approved', { deliveryStatus: 'approved' }),
      makeTask('session', { kind: 'session', status: 'running' }),
      makeTask('elsewhere', { workspaceId: 'ws-2' })
    ],
    cards: [makeCard('backlog-card', { status: 'backlog' }), makeCard('todo-card')],
    snapshots: new Map([['running', snapshot]])
  })
  expect(ids(columns)).toEqual({
    backlog: ['backlog-card'],
    todo: ['todo-card', 'queued'],
    'in-progress': ['running', 'working', 'blocked'],
    'in-review': [],
    done: ['complete', 'approved'],
    canceled: []
  })
})

test('a session scope shows only the tasks that session started and hides draft cards', () => {
  const columns = boardItems({
    workspaceId: 'ws-1',
    tasks: [makeTask('child', { parentTaskId: 'session-1' }), makeTask('other')],
    cards: [makeCard('draft')],
    snapshots: new Map(),
    sessionId: 'session-1'
  })
  expect(Object.values(columns).flat().map((item) => item.id)).toEqual(['child'])
})

test('unfinished sub-issues of a cancelled task are canceled too', () => {
  const snapshot: TaskIssueSnapshot = {
    parent: { id: 'parent', anvilTaskId: 'cancelled', title: 'Parent', description: '' },
    children: [makeIssue('left', 'queued'), makeIssue('finished', 'complete')]
  }
  const columns = boardItems({
    workspaceId: 'ws-1',
    tasks: [makeTask('cancelled', { status: 'cancelled' })],
    cards: [],
    snapshots: new Map([['cancelled', snapshot]])
  })
  expect(columns.canceled.map((item) => item.id)).toEqual(['cancelled', 'left'])
  expect(columns.done.map((item) => item.id)).toEqual(['finished'])
})

test('board moves keep execution state intact and expire on workflow transitions', () => {
  const task = makeTask('build', { status: 'running', deliveryStatus: 'working' })
  const issue = makeIssue('check', 'queued')
  const snapshot: TaskIssueSnapshot = {
    parent: { id: 'parent', anvilTaskId: task.id, title: 'Parent', description: '' },
    children: [issue]
  }
  const input = { workspaceId: task.workspaceId, tasks: [task], cards: [], snapshots: new Map([[task.id, snapshot]]) }
  const placements = {
    'task:build': { source: 'in-progress', target: 'backlog' },
    'issue:build:check': { source: 'todo', target: 'in-review' }
  } as const
  const result = placeBoardItems(boardItems(input), placements)
  expect(ids(result.columns)).toMatchObject({ backlog: ['build'], 'in-review': ['check'], todo: [], 'in-progress': [] })
  expect(result.stale).toEqual([])
  expect(task.status).toBe('running')
  expect(issue.status).toBe('queued')
  task.status = 'succeeded'
  task.deliveryStatus = 'reviewable'
  issue.status = 'complete'
  const updated = placeBoardItems(boardItems(input), placements)
  expect(ids(updated.columns)).toMatchObject({ backlog: [], 'in-review': ['build'], done: ['check'] })
  expect(updated.stale.sort()).toEqual(Object.keys(placements).sort())
})
