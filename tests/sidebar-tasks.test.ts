import { expect, test } from 'vitest'
import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { sidebarTasks } from '../apps/web/src/components/sidebar-tasks'

const makeProject = (id: string, name: string): Project => ({
  id,
  name,
  path: `/tmp/${id}`,
  createdAt: 1,
  monthlyTokenLimit: null,
  monthlyCostLimitUsd: null,
  finishOnPush: false,
  shipPushes: false,
  gitPlatform: 'github'
})

const makeTask = (id: string, patch: Partial<Task> = {}): Task => ({
  workspaceId: 'ws-1',
  id,
  projectId: 'proj-a',
  title: `Task ${id}`,
  prompt: `Prompt for ${id}\nsecond line ignored`,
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

const makeSnapshot = (taskId: string, childTitles: string[]): TaskIssueSnapshot => ({
  parent: {
    id: `parent-${taskId}`,
    anvilTaskId: taskId,
    title: `Parent ${taskId}`,
    description: ''
  },
  children: childTitles.map((title, index) => ({
    id: `${taskId}-child-${index}`,
    parentId: `parent-${taskId}`,
    title,
    description: '',
    checklist: [],
    validation: '',
    labels: [],
    priority: 'medium',
    status: 'queued',
    dependencies: []
  }))
})

const ids = (items: { task: Task }[]): string[] => items.map((entry) => entry.task.id)

const active = (result: ReturnType<typeof sidebarTasks>): string[] =>
  [...ids(result.needsYou), ...ids(result.working), ...ids(result.done)]

test('groups active tasks by state across projects and excludes other workspaces', () => {
  const projectA = makeProject('proj-a', 'Alpha')
  const projectB = makeProject('proj-b', 'Beta')
  const tasks = [
    makeTask('a-idle', { projectId: 'proj-a', endedAt: 200 }),
    makeTask('b-working', { projectId: 'proj-b', status: 'running', deliveryStatus: 'working', startedAt: 250, endedAt: undefined }),
    makeTask('no-project', { projectId: undefined, endedAt: 300 }),
    makeTask('unknown-project', { projectId: 'missing', endedAt: 150 }),
    makeTask('other-workspace', { workspaceId: 'ws-2', endedAt: 999 }),
  ]

  const result = sidebarTasks({
    workspaceId: 'ws-1',
    projects: [projectA, projectB],
    tasks,
    query: '',
    snapshots: new Map(),
    taskSeenAt: { 'a-idle': 300, 'unknown-project': 300 }
  })

  const named = (items: typeof result.needsYou) => items.map((entry) => ({ id: entry.task.id, project: entry.project?.name }))
  expect(result.sessions).toEqual([])
  expect(result.archived).toEqual([])
  expect(named(result.needsYou)).toEqual([{ id: 'no-project', project: undefined }])
  expect(named(result.working)).toEqual([{ id: 'b-working', project: 'Beta' }])
  expect(named(result.done)).toEqual([
    { id: 'a-idle', project: 'Alpha' },
    { id: 'unknown-project', project: undefined }
  ])

  const emptyWorkspace = sidebarTasks({
    workspaceId: null,
    projects: [projectA, projectB],
    tasks,
    query: '',
    snapshots: new Map(),
    taskSeenAt: {}
  })
  expect(emptyWorkspace).toEqual({ sessions: [], needsYou: [], working: [], done: [], archived: [] })
})

test('opening a task keeps ready-to-ship and failed work in needs you and moves finished work to done', () => {
  const projectA = makeProject('proj-a', 'Alpha')
  const projectB = makeProject('proj-b', 'Beta')
  const tasks = [
    makeTask('reviewable', { projectId: 'proj-a', deliveryStatus: 'reviewable', endedAt: 500 }),
    makeTask('failed', { projectId: 'proj-b', status: 'failed', deliveryStatus: 'agent_failed', endedAt: 400 }),
    makeTask('running', { projectId: 'proj-a', status: 'running', deliveryStatus: 'working', startedAt: 350, endedAt: undefined }),
    makeTask('conflict', { projectId: 'proj-b', deliveryStatus: 'merge_conflict', endedAt: 450 }),
    makeTask('queued', { projectId: 'proj-a', status: 'pending', deliveryStatus: 'preparing', startedAt: 600, endedAt: undefined }),
    makeTask('no-changes', { projectId: 'proj-a', deliveryStatus: 'no_changes', endedAt: 550 }),
    makeTask('opened-older', { projectId: 'proj-b', deliveryStatus: 'approved', endedAt: 300 })
  ]
  const grouped = (taskSeenAt: Record<string, number>) => {
    const result = sidebarTasks({ workspaceId: 'ws-1', projects: [projectA, projectB], tasks, query: '', snapshots: new Map(), taskSeenAt })
    return { needsYou: ids(result.needsYou), working: ids(result.working), done: ids(result.done) }
  }

  expect(grouped({ 'opened-older': 350 })).toEqual({
    needsYou: ['no-changes', 'reviewable', 'failed'],
    working: ['conflict', 'running', 'queued'],
    done: ['opened-older']
  })
  expect(grouped({ 'opened-older': 350, reviewable: 550, failed: 450, 'no-changes': 600 })).toEqual({
    needsYou: ['reviewable', 'failed'],
    working: ['conflict', 'running', 'queued'],
    done: ['no-changes', 'opened-older']
  })
})

test('groups all archived tasks across projects into a single newest-settled list', () => {
  const projectA = makeProject('proj-a', 'Alpha')
  const projectB = makeProject('proj-b', 'Beta')
  const tasks = [
    makeTask('active-a', { projectId: 'proj-a', endedAt: 100 }),
    makeTask('archived-a-old', { projectId: 'proj-a', settledAt: 500, endedAt: 200 }),
    makeTask('archived-b-new', { projectId: 'proj-b', settledAt: 900, endedAt: 400 }),
    makeTask('archived-none-mid', { projectId: undefined, settledAt: 700, endedAt: 300 }),
    makeTask('archived-a-tie-newer', { projectId: 'proj-a', settledAt: 700, endedAt: 350 })
  ]

  const result = sidebarTasks({
    workspaceId: 'ws-1',
    projects: [projectA, projectB],
    tasks,
    query: '',
    snapshots: new Map(),
    taskSeenAt: {}
  })

  expect(active(result)).toEqual(['active-a'])
  expect(result.archived.map((entry) => ({ id: entry.task.id, project: entry.project?.name }))).toEqual([
    { id: 'archived-b-new', project: 'Beta' },
    { id: 'archived-a-tie-newer', project: 'Alpha' },
    { id: 'archived-none-mid', project: undefined },
    { id: 'archived-a-old', project: 'Alpha' }
  ])
})

test('filters active and archived tasks by title, prompt first line, branch, project, and subtask titles', () => {
  const projectA = makeProject('proj-a', 'Anvil Core')
  const projectB = makeProject('proj-b', 'Design Studio')
  const tasks = [
    makeTask('by-title', { projectId: 'proj-a', title: 'Redesign sidebar cards', prompt: 'irrelevant\nsecret-second-line' }),
    makeTask('by-prompt', { projectId: 'proj-a', title: 'Other', prompt: '  Implement Bayer dither\nsecond line token' }),
    makeTask('by-branch', { projectId: 'proj-a', title: 'Other', branchName: 'feat/inbox-ranking' }),
    makeTask('by-project', { projectId: 'proj-b', title: 'Other', settledAt: 800 }),
    makeTask('by-subtask', { projectId: 'proj-a', title: 'Other', settledAt: 600 })
  ]
  const snapshots = new Map<string, TaskIssueSnapshot | null>([
    ['by-subtask', makeSnapshot('by-subtask', ['Add sticky footer archive'])]
  ])

  const queryFor = (query: string) => {
    const result = sidebarTasks({
      workspaceId: 'ws-1',
      projects: [projectA, projectB],
      tasks,
      query,
      snapshots,
      taskSeenAt: {}
    })
    return { active: active(result), archived: ids(result.archived) }
  }

  expect(queryFor('  SIDEBAR CARDS  ')).toEqual({ active: ['by-title'], archived: [] })
  expect(queryFor('bayer dither')).toEqual({ active: ['by-prompt'], archived: [] })
  expect(queryFor('secret-second-line')).toEqual({ active: [], archived: [] })
  expect(queryFor('inbox-ranking')).toEqual({ active: ['by-branch'], archived: [] })
  expect(queryFor('design studio')).toEqual({ active: [], archived: ['by-project'] })
  expect(queryFor('sticky footer')).toEqual({ active: [], archived: ['by-subtask'] })
})

test('sessions sit apart from tasks, newest first, and count the unfinished tasks they started', () => {
  const project = makeProject('proj-a', 'Alpha')
  const tasks = [
    makeTask('roadmap', { kind: 'session', title: 'Roadmap', startedAt: 100, endedAt: 900 }),
    makeTask('notes', { kind: 'session', title: 'Release notes', startedAt: 300, endedAt: 400 }),
    makeTask('retired', { kind: 'session', title: 'Retired session', startedAt: 50, settledAt: 700 }),
    makeTask('child-running', { parentTaskId: 'roadmap', status: 'running', deliveryStatus: 'working', startedAt: 500, endedAt: undefined }),
    makeTask('child-queued', { parentTaskId: 'roadmap', status: 'pending', deliveryStatus: 'preparing', startedAt: 510, endedAt: undefined }),
    makeTask('child-review', { parentTaskId: 'roadmap', deliveryStatus: 'reviewable', endedAt: 600 }),
    makeTask('child-shipped', { parentTaskId: 'roadmap', deliveryStatus: 'approved', endedAt: 520 }),
    makeTask('child-archived', { parentTaskId: 'roadmap', deliveryStatus: 'approved', settledAt: 800 }),
    makeTask('orphan', { parentTaskId: 'deleted-parent', deliveryStatus: 'reviewable', endedAt: 610 }),
    makeTask('standalone', { status: 'running', deliveryStatus: 'working', startedAt: 530, endedAt: undefined })
  ]
  const input = { workspaceId: 'ws-1', projects: [project], tasks, query: '', snapshots: new Map(), taskSeenAt: { 'child-shipped': 999 } }

  const result = sidebarTasks(input)
  expect(result.sessions.map((entry) => ({ id: entry.task.id, working: entry.working, needsYou: entry.needsYou }))).toEqual([
    { id: 'notes', working: 0, needsYou: 0 },
    { id: 'roadmap', working: 2, needsYou: 1 }
  ])
  expect(ids(result.needsYou)).toEqual(['orphan', 'child-review'])
  expect(ids(result.working)).toEqual(['standalone', 'child-running', 'child-queued'])
  expect(ids(result.done)).toEqual(['child-shipped'])
  expect(ids(result.archived)).toEqual(['child-archived', 'retired'])
  expect(result.needsYou.map((entry) => entry.origin?.title)).toEqual([undefined, 'Roadmap'])
  expect(result.archived[0].origin?.id).toBe('roadmap')

  const scoped = sidebarTasks({ ...input, scope: 'roadmap' })
  expect(scoped.sessions.map((entry) => entry.task.id)).toEqual(['notes', 'roadmap'])
  expect(ids(scoped.needsYou)).toEqual(['child-review'])
  expect(ids(scoped.working)).toEqual(['child-running', 'child-queued'])
  expect(ids(scoped.done)).toEqual(['child-shipped'])
  expect(ids(scoped.archived)).toEqual(['child-archived'])

  const searched = sidebarTasks({ ...input, query: 'roadmap' })
  expect(searched.sessions.map((entry) => ({ id: entry.task.id, working: entry.working }))).toEqual([{ id: 'roadmap', working: 2 }])
  expect(active(searched)).toEqual(['child-review', 'child-running', 'child-queued', 'child-shipped'])
})
