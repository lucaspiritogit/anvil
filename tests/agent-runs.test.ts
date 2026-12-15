import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { AGENT_RUN_RESTART_LIMIT } from '../packages/protocol/src/agent-runs'
import type { AgentProcessManager as RealAgentProcessManager } from '../apps/server/src/agents/process-manager'
import type { GitDeliveryManager as RealGitDeliveryManager } from '../apps/server/src/git'
import { Store } from '../apps/server/src/store'
import { AgentRunJournal } from '../apps/server/src/tasks/agent-runs'
import { createDurableResume } from '../apps/server/src/tasks/durable-resume'
import { AgentProcessManager, GitDeliveryManager, testHome } from './issue-tracker-doubles'
import { onTestCleanup } from './test-cleanup'

const migrationsFolder = join(process.cwd(), 'apps/server/src/db/migrations')

function openStore(path: string): Store {
  const store = new Store(path, { migrationsFolder })
  onTestCleanup(() => store.close())
  return store
}

function setup(path = join(testHome, randomUUID(), 'config.json')) {
  const store = openStore(path)
  store.addProject({ id: 'project', name: 'Project', path: testHome, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  const task = store.addTask({
    id: 'task', projectId: 'project', agentId: 'antigravity', agentLabel: 'Antigravity', model: 'provider/model',
    prompt: 'Make the requested change', title: 'Task', cwd: testHome, status: 'running', startedAt: Date.now(),
    deliveryStatus: 'working', branchName: 'task-branch', baseBranch: 'main', baseCommit: 'base',
    filesChanged: 0, additions: 0, deletions: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0,
    totalTokens: 0, costUsd: null
  })
  const agents = new AgentProcessManager()
  onTestCleanup(() => agents.close())
  const journal = new AgentRunJournal(store)
  journal.attach(agents as unknown as RealAgentProcessManager)
  return { path, store, task, agents, journal }
}

function durableResume(f: ReturnType<typeof setup>, store = f.store) {
  const journal = store === f.store ? f.journal : new AgentRunJournal(store)
  const events: string[] = []
  const crews = { isCrewTask: vi.fn(() => false), resumeInterrupted: vi.fn() }
  const resume = createDurableResume({
    store, agentProcesses: f.agents as unknown as RealAgentProcessManager,
    gitDelivery: new GitDeliveryManager() as unknown as RealGitDeliveryManager, send: () => {},
    journal, crews, recordSystemEvent: (_taskId, text) => { events.push(text) },
    execution: { resumeTask: vi.fn(), acceptTaskResume: vi.fn(), rollbackTaskResume: vi.fn() }
  })
  return { resume, events, journal, crews }
}

test('journals the turn lifecycle from start to exit', () => {
  const f = setup()
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity' })
  f.agents.emit('turn-accepted', { taskId: f.task.id })
  f.agents.emit('session', { taskId: f.task.id, sessionId: 'session-1' })
  expect(f.journal.latest(f.task.id)).toMatchObject({ status: 'running', accepted: true, sessionId: 'session-1', restarts: 0 })
  f.agents.emit('exit', { taskId: f.task.id, code: 0, cancelled: false })
  expect(f.journal.latest(f.task.id)).toMatchObject({ status: 'succeeded', outcome: 'completed' })
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity', resumeSessionId: 'session-1' })
  f.agents.emit('exit', { taskId: f.task.id, code: null, cancelled: true })
  expect(f.journal.list(f.task.id).map((run) => [run.status, run.outcome])).toEqual([
    ['cancelled', 'user_stopped'], ['succeeded', 'completed']
  ])
})

test('persists a scheduled retry and carries its attempt into the retried turn', () => {
  const f = setup()
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity' })
  f.agents.emit('exit', { taskId: f.task.id, code: 1, cancelled: false, error: 'Provider unavailable' })
  f.journal.scheduleRetry(f.task.id, undefined, 1, Date.now() + 2_000)
  expect(f.journal.latest(f.task.id)).toMatchObject({ status: 'retrying', attempt: 1 })
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity', resumeSessionId: 'session-1' })
  const [current, previous] = f.journal.list(f.task.id)
  expect(current).toMatchObject({ status: 'running', attempt: 1 })
  expect(previous).toMatchObject({ status: 'failed', outcome: 'retried' })
})

test('marks a close as a shutdown, not a failure', () => {
  const f = setup()
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity' })
  f.agents.emit('closing')
  f.agents.emit('exit', { taskId: f.task.id, code: null, cancelled: true })
  expect(f.journal.latest(f.task.id)).toMatchObject({ status: 'interrupted', outcome: 'shutdown' })
})

test('marks runs left active by a crash as interrupted when the store reopens', () => {
  const f = setup()
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity' })
  f.store.close()
  const reopened = openStore(f.path)
  expect(new AgentRunJournal(reopened).latest(f.task.id)).toMatchObject({ status: 'interrupted', outcome: 'crashed' })
})

test('counts consecutive restarts and resets them after a completed turn', () => {
  const f = setup()
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity' })
  f.agents.emit('closing')
  f.agents.emit('exit', { taskId: f.task.id, code: null, cancelled: true })
  const journal = new AgentRunJournal(f.store)
  const agents = new AgentProcessManager()
  onTestCleanup(() => agents.close())
  journal.attach(agents as unknown as RealAgentProcessManager)
  agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity', resumeSessionId: 'session-1' })
  expect(journal.list(f.task.id).map((run) => [run.restarts, run.outcome ?? null])).toEqual([[1, null], [0, 'resumed']])
  agents.emit('exit', { taskId: f.task.id, code: 0, cancelled: false })
  agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity', resumeSessionId: 'session-1' })
  expect(journal.latest(f.task.id)?.restarts).toBe(0)
})

test('reports a task it will not resume because it was stopped', async () => {
  const f = setup()
  f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity' })
  f.agents.emit('closing')
  f.agents.emit('exit', { taskId: f.task.id, code: null, cancelled: true })
  f.store.updateTask(f.task.id, { status: 'cancelled' })
  const d = durableResume(f)
  await d.resume.resumeInterrupted([f.task.workspaceId])
  expect(d.events).toEqual(['Not resumed after the app restart: you stopped it.'])
  expect(d.journal.latest(f.task.id)).toMatchObject({ status: 'interrupted', outcome: 'not_resumable' })
  d.events.length = 0
  await d.resume.resumeInterrupted([f.task.workspaceId])
  expect(d.events).toEqual([])
})

test('stops resuming at the restart limit and says why', async () => {
  const f = setup()
  for (let index = 0; index <= AGENT_RUN_RESTART_LIMIT; index++) {
    f.agents.emit('turn-start', { taskId: f.task.id, agentId: 'antigravity', resumeSessionId: 'session-1' })
    f.store.close()
    f.store = openStore(f.path)
    f.journal = new AgentRunJournal(f.store)
    f.agents.removeAllListeners()
    f.journal.attach(f.agents as unknown as RealAgentProcessManager)
  }
  expect(f.journal.latest(f.task.id)?.restarts).toBe(AGENT_RUN_RESTART_LIMIT)
  f.store.updateTask(f.task.id, { status: 'pending' })
  const d = durableResume(f)
  await d.resume.resumeInterrupted([f.task.workspaceId])
  expect(d.events[0]).toContain(`already resumed ${AGENT_RUN_RESTART_LIMIT} times`)
  expect(d.journal.latest(f.task.id)).toMatchObject({ status: 'interrupted', outcome: 'restart_limit' })
})

test('notifies when a workspace opens after startup', async () => {
  const path = join(testHome, randomUUID(), 'config.json')
  const first = openStore(path)
  const other = first.createWorkspace('Other')
  first.close()
  const store = openStore(path)
  expect(store.getOpenedWorkspaces().map((workspace) => workspace.id)).not.toContain(other.id)
  const opened: string[] = []
  store.onWorkspaceOpened((id) => opened.push(id))
  store.getTasks(other.id)
  store.getTasks(other.id)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(opened).toEqual([other.id])
})
