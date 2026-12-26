import { describe, expect, test } from 'vitest'
import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import {
  formatDiffStat, matchesSidebarFilter, matchesSidebarSearch, relativeAge, sessionChildNeedsYou, sidebarSessionStatus, sidebarTree, taskRowMeta
} from '../apps/web/src/components/sidebar-grouping'
import { TASK_STATUS, TASK_STATUS_ORDER, taskStatusKind } from '../apps/web/src/components/task-status'

test('snoozed tasks retain execution state and return to attention at the deadline', () => {
  const task = makeTask('child', { parentTaskId: 'lead', deliveryStatus: 'reviewable', triage: { snoozedUntil: 500 } })
  const tasks = [session('lead'), task]
  const input = { workspaceId: 'ws-1', projects: [project], tasks, taskSeenAt: seen(tasks) }
  const before = sidebarTree({ ...input, now: 499, filter: 'snoozed' })
  expect(before.counts['needs-you']).toBe(0)
  expect(before.sessions[0].attention).toHaveLength(0)
  expect(before.sessions[0].children[0].status).toBe('review')
  const after = sidebarTree({ ...input, now: 500, filter: 'needs-you' })
  expect(after.counts.snoozed).toBe(0)
  expect(after.sessions[0].attention).toHaveLength(1)
  expect(tree([makeTask('manual', { triage: { seenAt: 0 } })]).counts['needs-you']).toBe(1)
})

const project: Project = {
  id: 'proj-a', name: 'Anvil', path: '/tmp/proj-a', createdAt: 1, monthlyTokenLimit: null,
  monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
}

const makeTask = (id: string, patch: Partial<Task> = {}): Task => ({
  workspaceId: 'ws-1', id, projectId: 'proj-a', title: `Task ${id}`, prompt: `Prompt for ${id}`,
  agentId: 'codex', agentLabel: 'Codex', cwd: '/tmp/proj-a', status: 'succeeded', deliveryStatus: 'no_changes',
  startedAt: 100, endedAt: 200, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0,
  filesChanged: 0, additions: 0, deletions: 0, ...patch
})

const session = (id: string, patch: Partial<Task> = {}) => makeTask(id, { kind: 'session', ...patch })
const seen = (tasks: Task[]) => Object.fromEntries(tasks.map((task) => [task.id, 10_000]))
const tree = (tasks: Task[], options: { query?: string; filter?: Parameters<typeof sidebarTree>[0]['filter'] } = {}) =>
  sidebarTree({ workspaceId: 'ws-1', projects: [project], tasks, taskSeenAt: seen(tasks), ...options })
const shape = (result: ReturnType<typeof sidebarTree>) => ({
  sessions: result.sessions.map((group) => [group.session.id, group.children.map((child) => child.task.id)]),
  standalone: result.standalone.map((item) => item.task.id)
})

describe('task status vocabulary', () => {
  test('maps real task state onto six statuses', () => {
    expect(taskStatusKind(makeTask('a', { status: 'running' }))).toBe('running')
    expect(taskStatusKind(makeTask('a', { deliveryStatus: 'finalizing' }))).toBe('running')
    expect(taskStatusKind(makeTask('a', { deliveryStatus: 'merge_conflict' }))).toBe('running')
    expect(taskStatusKind(makeTask('a', { status: 'pending' }))).toBe('idle')
    expect(taskStatusKind(makeTask('a', { status: 'cancelled' }))).toBe('idle')
    expect(taskStatusKind(makeTask('a', { status: 'failed' }))).toBe('failed')
    expect(taskStatusKind(makeTask('a', { deliveryStatus: 'agent_failed' }))).toBe('failed')
    expect(taskStatusKind(makeTask('a', { deliveryStatus: 'reviewable' }))).toBe('review')
    expect(taskStatusKind(makeTask('a', { deliveryStatus: 'approved' }))).toBe('done')
    expect(taskStatusKind(makeTask('a'), 300)).toBe('done')
    expect(taskStatusKind(makeTask('a'), 0)).toBe('review')
    expect(taskStatusKind(session('s', { lastMessage: 'Which branch?' }))).toBe('needs-input')
    expect(taskStatusKind(session('s', { lastMessage: 'Done.' }), 300)).toBe('idle')
    expect(taskStatusKind(session('s', { status: 'running', lastMessage: 'Which branch?' }))).toBe('running')
    expect(taskStatusKind(makeTask('a', { deliveryStatus: 'reviewable', settledAt: 400 }))).toBe('done')
  })

  test('every status has a label and theme-token colour', () => {
    expect(TASK_STATUS_ORDER).toHaveLength(6)
    for (const status of TASK_STATUS_ORDER) expect(TASK_STATUS[status].color).toMatch(/^var\(--color-/)
    expect(new Set(TASK_STATUS_ORDER.map((status) => TASK_STATUS[status].color)).size).toBe(6)
  })
})

describe('sidebar tree', () => {
  test('raises an unread session marked ready for review until it is seen', () => {
    const tasks = [session('recent', { endedAt: 900 }), session('unread')]
    const result = sidebarTree({ workspaceId: 'ws-1', projects: [project], tasks, taskSeenAt: { recent: 1000, unread: 0 } })
    expect(result.sessions.map(group => group.session.id)).toEqual(['unread', 'recent'])
    expect(tree(tasks).sessions.map(group => group.session.id)).toEqual(['recent', 'unread'])
  })

  test('promotes reviews within each list and restores activity order after shipping', () => {
    const tasks = [
      session('busy', { endedAt: 800 }),
      session('older'),
      makeTask('new', { endedAt: 600, parentTaskId: 'older' }),
      makeTask('ready', { deliveryStatus: 'reviewable', parentTaskId: 'older' }),
      makeTask('active', { status: 'running', startedAt: 900, endedAt: undefined }),
      makeTask('first', { deliveryStatus: 'reviewable' }),
      makeTask('second', { deliveryStatus: 'reviewable', endedAt: 300 })
    ]
    expect(shape(tree(tasks))).toEqual({
      sessions: [['older', ['ready', 'new']], ['busy', []]],
      standalone: ['second', 'first', 'active']
    })
    for (const task of tasks) {
      if (task.deliveryStatus === 'reviewable') task.deliveryStatus = 'approved'
    }
    expect(shape(tree(tasks))).toEqual({
      sessions: [['busy', []], ['older', ['new', 'ready']]],
      standalone: ['active', 'second', 'first']
    })
  })

  test('orders tasks and sessions by attention, working, other, then shipped', () => {
    const now = 1000
    const items = (parentTaskId?: string) => [
      makeTask('shipped-asks', { deliveryStatus: 'approved', endedAt: 990, lastMessage: 'Anything else?' }),
      makeTask('shipped', { deliveryStatus: 'approved', endedAt: 980 }),
      makeTask('quiet', { endedAt: 970 }),
      makeTask('snoozed', { deliveryStatus: 'reviewable', endedAt: 960, triage: { snoozedUntil: now + 1 } }),
      makeTask('running', { status: 'running', startedAt: 900, endedAt: undefined }),
      makeTask('failed', { status: 'failed', endedAt: 300 }),
      makeTask('review', { deliveryStatus: 'reviewable', endedAt: 400 }),
      makeTask('asks', { lastMessage: 'Which one?', endedAt: 200 })
    ].map((task) => ({ ...task, parentTaskId }))
    const order = ['review', 'failed', 'asks', 'running', 'quiet', 'snoozed', 'shipped-asks', 'shipped']
    const at = (tasks: Task[]) => shape(sidebarTree({ workspaceId: 'ws-1', projects: [project], tasks, taskSeenAt: seen(tasks), now }))
    expect(at(items()).standalone).toEqual(order)
    expect(at([session('s'), ...items('s')]).sessions).toEqual([['s', order]])
    expect(at([
      session('idle', { endedAt: 999 }),
      session('all-shipped', { endedAt: 998 }),
      makeTask('done', { parentTaskId: 'all-shipped', deliveryStatus: 'approved' }),
      session('working', { endedAt: 150 }),
      makeTask('run', { parentTaskId: 'working', status: 'running', endedAt: undefined }),
      session('waiting', { endedAt: 120 }),
      makeTask('gate', { parentTaskId: 'waiting', lastMessage: 'Approve?' }),
      session('busy', { status: 'running', startedAt: 140, endedAt: undefined })
    ]).sessions.map(([id]) => id)).toEqual(['waiting', 'busy', 'working', 'idle', 'all-shipped'])
  })

  test('nests child tasks under their session and keeps standalone tasks apart', () => {
    const tasks = [
      session('s1', { startedAt: 500, endedAt: undefined, status: 'running' }),
      makeTask('c1', { parentTaskId: 's1', endedAt: 300 }),
      makeTask('c2', { parentTaskId: 's1', endedAt: 400 }),
      makeTask('t1'),
      makeTask('other', { workspaceId: 'ws-2' })
    ]
    expect(shape(tree(tasks))).toEqual({ sessions: [['s1', ['c2', 'c1']]], standalone: ['t1'] })
  })

  test('treats children of missing, archived or non-session parents as standalone', () => {
    const tasks = [
      session('archived', { settledAt: 900 }),
      makeTask('plain'),
      makeTask('gone-child', { parentTaskId: 'gone' }),
      makeTask('archived-child', { parentTaskId: 'archived' }),
      makeTask('plain-child', { parentTaskId: 'plain' })
    ]
    const result = tree(tasks)
    expect(result.sessions).toEqual([])
    expect(Object.fromEntries(result.standalone.map((item) => [item.task.id, item.orphan]))).toEqual({
      plain: undefined, 'gone-child': 'missing', 'archived-child': 'archived', 'plain-child': 'not-session'
    })
  })

  test('drops archived tasks', () => {
    expect(shape(tree([makeTask('t1', { settledAt: 900 })]))).toEqual({ sessions: [], standalone: [] })
  })

  test('lists archived tasks and sessions by archive time and searches them', () => {
    const tasks = [
      makeTask('old', { settledAt: 300 }), session('chat', { settledAt: 400 }), makeTask('new', { settledAt: 500 }),
      makeTask('live'), makeTask('elsewhere', { workspaceId: 'ws-2', settledAt: 600 })
    ]
    const ids = (query?: string) => tree(tasks, { query, filter: 'active' }).archived.map((item) => item.task.id)
    expect(ids()).toEqual(['new', 'chat', 'old'])
    expect(ids('task old')).toEqual(['old'])
  })

  test('flags sessions whose children need you', () => {
    const result = tree([
      session('s1'),
      makeTask('c1', { parentTaskId: 's1', deliveryStatus: 'reviewable' }),
      makeTask('c2', { parentTaskId: 's1', status: 'running' }),
      session('s2'),
      makeTask('c3', { parentTaskId: 's2' })
    ])
    const [first, second] = [result.sessions.find((g) => g.session.id === 's1')!, result.sessions.find((g) => g.session.id === 's2')!]
    expect(sessionChildNeedsYou(first)).toBe(true)
    expect(first.attention.map((item) => item.task.id)).toEqual(['c1'])
    expect(first.runningChildren).toBe(1)
    expect(first.totalChildren).toBe(2)
    expect(sessionChildNeedsYou(second)).toBe(false)
  })

  test('a session reports running and waiting children, and finished ones leave it quiet', () => {
    const factoryRun = { id: 'f', revision: '1', name: 'Factory', stage: 'plan' }
    const running = makeTask('run', { parentTaskId: 's1', status: 'running', deliveryStatus: 'working', startedAt: 900 })
    const waiting = makeTask('gate', {
      parentTaskId: 's1', status: 'pending', deliveryStatus: 'unavailable',
      factoryRun: { ...factoryRun, waitingFor: 'Approve?', gateKind: 'approval' }
    })
    const done = makeTask('done', { parentTaskId: 's1', deliveryStatus: 'approved' })
    const group = (...tasks: Task[]) => tree([session('s1'), ...tasks]).sessions[0]
    const current = (...tasks: Task[]) => group(...tasks).current.map((item) => item.task.id)

    expect(sidebarSessionStatus(group(running, done))).toEqual({ status: 'running', text: '1 running' })
    expect(sidebarSessionStatus(group(running, waiting, done))).toEqual({ status: 'needs-input', text: '1 waiting' })
    expect(current(running, done, waiting)).toEqual(['gate', 'run'])
    expect(sidebarSessionStatus(group(done))).toEqual({ status: 'idle' })
    expect(sidebarSessionStatus(group({ ...running, status: 'failed' }))).toEqual({ status: 'idle' })
    expect(current(done, { ...running, status: 'failed' }, { ...waiting, triage: { snoozedUntil: Date.now() + 60_000 } })).toEqual([])
    expect(sidebarSessionStatus({ ...group(running), status: 'needs-input' })).toEqual({ status: 'needs-input' })
  })

  test('filters by tab and keeps sessions with matching children', () => {
    const tasks = [
      session('s1'),
      makeTask('c-run', { parentTaskId: 's1', status: 'running' }),
      makeTask('c-done', { parentTaskId: 's1' }),
      session('s2', { lastMessage: 'Proceed?' }),
      makeTask('t-fail', { status: 'failed' }),
      makeTask('t-done')
    ]
    expect(shape(tree(tasks, { filter: 'active' }))).toEqual({ sessions: [['s2', []], ['s1', ['c-run']]], standalone: [] })
    expect(shape(tree(tasks, { filter: 'needs-you' }))).toEqual({ sessions: [['s2', []]], standalone: ['t-fail'] })
    expect(shape(tree(tasks, { filter: 'done' }))).toEqual({ sessions: [['s1', ['c-done']]], standalone: ['t-done'] })
    expect(tree(tasks).counts).toEqual({ all: 6, active: 2, 'needs-you': 2, done: 2, snoozed: 0 })
  })

  test('search matches a session by itself or by a child', () => {
    const tasks = [
      session('s1', { title: 'UI refresh' }),
      makeTask('c1', { parentTaskId: 's1', title: 'Fix token counter' }),
      makeTask('c2', { parentTaskId: 's1', title: 'Audit events' }),
      session('s2', { title: 'Backups' }),
      makeTask('t1', { title: 'Bump eslint', branchName: 'anvil/token-fix' })
    ]
    expect(shape(tree(tasks, { query: ' TOKEN ' }))).toEqual({ sessions: [['s1', ['c1']]], standalone: ['t1'] })
    expect(shape(tree(tasks, { query: 'refresh' }))).toEqual({ sessions: [['s1', []]], standalone: [] })
    expect(shape(tree(tasks, { query: 'anvil' })).sessions).toHaveLength(2)
  })

  test('search also matches issue titles from task snapshots', () => {
    const tasks = [session('s1'), makeTask('c1', { parentTaskId: 's1' }), makeTask('t1')]
    const snapshots = new Map([['t1', { children: [{ title: 'Wire quiet search' }] } as unknown as TaskIssueSnapshot]])
    const result = sidebarTree({ workspaceId: 'ws-1', projects: [project], tasks, taskSeenAt: seen(tasks), query: 'quiet', snapshots })
    expect(shape(result)).toEqual({ sessions: [], standalone: ['t1'] })
  })
})

describe('predicates and row helpers', () => {
  test('filter predicate', () => {
    expect(matchesSidebarFilter('idle', 'all')).toBe(true)
    expect(matchesSidebarFilter('needs-input', 'active')).toBe(true)
    expect(matchesSidebarFilter('review', 'active')).toBe(false)
    expect(['needs-input', 'review', 'failed'].every((s) => matchesSidebarFilter(s as never, 'needs-you'))).toBe(true)
    expect(matchesSidebarFilter('done', 'needs-you')).toBe(false)
    expect(matchesSidebarFilter('done', 'done')).toBe(true)
  })

  test('search predicate uses title, first prompt line, branch and project', () => {
    const task = makeTask('a', { title: 'Alpha', prompt: 'first line\nhidden second', branchName: 'feat/beta' })
    expect(matchesSidebarSearch(task, project, '')).toBe(true)
    expect(matchesSidebarSearch(task, project, 'alp')).toBe(true)
    expect(matchesSidebarSearch(task, project, 'first')).toBe(true)
    expect(matchesSidebarSearch(task, project, 'hidden')).toBe(false)
    expect(matchesSidebarSearch(task, project, 'beta')).toBe(true)
    expect(matchesSidebarSearch(task, project, 'anvil')).toBe(true)
  })

  test('diff stat, step count and relative time', () => {
    expect(formatDiffStat({ additions: 47, deletions: 7 })).toBe('+47 −7')
    expect(formatDiffStat({ additions: 0, deletions: 0 })).toBeUndefined()
    expect(taskRowMeta({ additions: 3, deletions: 0 }, 9)).toMatchObject({ kind: 'diff', label: '+3 −0' })
    expect(taskRowMeta({ additions: 0, deletions: 0 }, 15)).toEqual({ kind: 'steps', steps: 15, label: '15 steps' })
    expect(taskRowMeta({ additions: 0, deletions: 0 }, 1)?.label).toBe('1 step')
    expect(taskRowMeta({ additions: 0, deletions: 0 })).toBeUndefined()
    expect(relativeAge(0, 30_000)).toBe('now')
    expect(relativeAge(0, 38 * 60_000)).toBe('38m')
    expect(relativeAge(0, 5 * 3_600_000)).toBe('5h')
    expect(relativeAge(0, 49 * 3_600_000)).toBe('2d')
  })
})
