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

test('flattens active tasks across projects and excludes other workspaces and design tasks', () => {
  const projectA = makeProject('proj-a', 'Alpha')
  const projectB = makeProject('proj-b', 'Beta')
  const tasks = [
    makeTask('a-idle', { projectId: 'proj-a', endedAt: 200 }),
    makeTask('b-working', { projectId: 'proj-b', status: 'running', deliveryStatus: 'working', startedAt: 250, endedAt: undefined }),
    makeTask('no-project', { projectId: undefined, endedAt: 300 }),
    makeTask('unknown-project', { projectId: 'missing', endedAt: 150 }),
    makeTask('other-workspace', { workspaceId: 'ws-2', endedAt: 999 }),
    makeTask('design-task', { designId: 'design-1', endedAt: 999 })
  ]

  const result = sidebarTasks({
    workspaceId: 'ws-1',
    projects: [projectA, projectB],
    tasks,
    query: '',
    snapshots: new Map(),
    taskSeenAt: { 'a-idle': 300, 'unknown-project': 300 }
  })

  expect(result.archived).toEqual([])
  expect(result.active.map((entry) => ({ id: entry.task.id, project: entry.project?.name }))).toEqual([
    { id: 'no-project', project: undefined },
    { id: 'b-working', project: 'Beta' },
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
  expect(emptyWorkspace).toEqual({ active: [], archived: [] })
})

test('inbox ordering moves opened finished sessions below working and queued tasks', () => {
  const projectA = makeProject('proj-a', 'Alpha')
  const projectB = makeProject('proj-b', 'Beta')
  const tasks = [
    makeTask('reviewable', { projectId: 'proj-a', deliveryStatus: 'reviewable', endedAt: 500 }),
    makeTask('failed', { projectId: 'proj-b', status: 'failed', deliveryStatus: 'agent_failed', endedAt: 400 }),
    makeTask('running', { projectId: 'proj-a', status: 'running', deliveryStatus: 'working', startedAt: 350, endedAt: undefined }),
    makeTask('conflict', { projectId: 'proj-b', deliveryStatus: 'merge_conflict', endedAt: 450 }),
    makeTask('queued', { projectId: 'proj-a', status: 'pending', deliveryStatus: 'preparing', startedAt: 600, endedAt: undefined }),
    makeTask('opened-older', { projectId: 'proj-b', deliveryStatus: 'approved', endedAt: 300 })
  ]

  const beforeOpen = sidebarTasks({
    workspaceId: 'ws-1',
    projects: [projectA, projectB],
    tasks,
    query: '',
    snapshots: new Map(),
    taskSeenAt: { 'opened-older': 350 }
  })
  expect(beforeOpen.active.map((entry) => entry.task.id)).toEqual([
    'reviewable',
    'failed',
    'conflict',
    'running',
    'queued',
    'opened-older'
  ])

  const afterOpen = sidebarTasks({
    workspaceId: 'ws-1',
    projects: [projectA, projectB],
    tasks,
    query: '',
    snapshots: new Map(),
    taskSeenAt: { 'opened-older': 350, reviewable: 550, failed: 450 }
  })
  expect(afterOpen.active.map((entry) => entry.task.id)).toEqual([
    'conflict',
    'running',
    'queued',
    'reviewable',
    'failed',
    'opened-older'
  ])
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

  expect(result.active.map((entry) => entry.task.id)).toEqual(['active-a'])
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
    return {
      active: result.active.map((entry) => entry.task.id),
      archived: result.archived.map((entry) => entry.task.id)
    }
  }

  expect(queryFor('  SIDEBAR CARDS  ')).toEqual({ active: ['by-title'], archived: [] })
  expect(queryFor('bayer dither')).toEqual({ active: ['by-prompt'], archived: [] })
  expect(queryFor('secret-second-line')).toEqual({ active: [], archived: [] })
  expect(queryFor('inbox-ranking')).toEqual({ active: ['by-branch'], archived: [] })
  expect(queryFor('design studio')).toEqual({ active: [], archived: ['by-project'] })
  expect(queryFor('sticky footer')).toEqual({ active: [], archived: ['by-subtask'] })
})
