import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { Task, TaskEventCategory } from '@anvil/protocol/types'
import { Store } from '../apps/server/src/store'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { registerTaskHandlers } from '../apps/server/src/handlers/tasks'
import { registerSteeringHandlers } from '../apps/server/src/handlers/steering'
import { createTaskMemory } from '../apps/server/src/memory/task-memory'
import { EmbeddingProjectMemory, type IndexedProjectMemory } from '../apps/server/src/memory/embedding-project-memory'
import { createTaskCompletion } from '../apps/server/src/tasks/completion'
import { registerTaskEvents } from '../apps/server/src/tasks/events'
import { registerTaskExecution } from '../apps/server/src/tasks/task-execution'
import { clipMiddle, formatTaskReport, MAX_TASK_REPORT_CHARACTERS } from '../apps/server/src/tasks/task-report'
import type { TaskContext } from '../apps/server/src/tasks/context'
import { AgentProcessManager, GitDeliveryManager } from './issue-tracker-doubles'
import { migrationsFolder } from './migration-fixture'
import { onTestCleanup } from './test-cleanup'

class Memory extends EmbeddingProjectMemory {
  constructor() { super({}) }
  connect = async (): Promise<void> => {}
  close = async (): Promise<void> => {}
  forgetProject = async (): Promise<void> => {}
  upsert = vi.fn<(memory: IndexedProjectMemory) => Promise<void>>(async () => {})
  findSimilar = async () => this.upsert.mock.calls.map(([memory]) => ({ content: memory.content, similarity: 1 }))
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-task-report-')))
  const configFile = join(root, 'config.json')
  let store = new Store(configFile, { migrationsFolder })
  store.addProject({ id: 'project', name: 'Project', path: root, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  store.setSettings({ memoryEnabled: true })
  vi.stubGlobal('fetch', async () => Response.json({ data: [{ embedding: Array<number>(1024).fill(0) }] }))
  const agents = new AgentProcessManager(configFile)
  const context: TaskContext = {
    store, agentProcesses: agents as never, gitDelivery: new GitDeliveryManager() as never, send: () => {}
  }
  const memory = new Memory()
  const taskMemory = createTaskMemory(context, memory)
  const events = registerTaskEvents(context)
  const completion = createTaskCompletion(context, events.recordSystemEvent, taskMemory)
  const execution = registerTaskExecution({ ...context, recordSystemEvent: events.recordSystemEvent }, completion)
  const registry = createHandlerRegistry()
  registerTaskHandlers(registry, { ...context, ...events, ...execution, ...taskMemory })
  registerSteeringHandlers(registry, { ...context, ...events, ...execution })
  onTestCleanup(async () => {
    agents.emit('closing')
    await agents.close()
    store.close()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })
  const tick = async (): Promise<void> => {
    for (let index = 0; index < 12; index++) await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const start = async (checkoutMode: 'local' | 'worktree' = 'local', projectId: string | undefined = 'project'): Promise<string> => {
    const task = await registry.invoke('tasks:start', { ...(projectId ? { projectId, checkoutMode } : {}), agentId: 'codex', prompt: 'Fix the parser' }) as Task
    await vi.waitFor(() => expect(agents.isRunning(task.id)).toBe(true))
    store.updateTask(task.id, { sessionId: `session-${task.id}` })
    return task.id
  }
  const say = (taskId: string, text: string, category: TaskEventCategory = 'message'): void => {
    store.appendEvent({ id: randomUUID(), taskId, ts: Date.now(), stream: 'stdout', kind: 'output', category, text })
  }
  const finish = async (taskId: string, text: string, code = 0): Promise<void> => {
    agents.finishTurn(taskId, text, code)
    await tick()
  }
  return {
    agents, memory, taskMemory, registry, start, say, finish, tick,
    get store() { return store },
    reopen() {
      store.close()
      store = new Store(configFile, { migrationsFolder })
      return store
    }
  }
}

test('reports the final message of a finished task without its narration', async () => {
  const f = fixture()
  const id = await f.start()
  f.say(id, 'I will inspect the parser.')
  f.say(id, 'npm test output', 'tool_result')
  expect(f.store.getTaskReport(id)).toBeUndefined()
  await f.finish(id, 'Fixed the parser. Tests pass.')
  const report = f.store.getTaskReport(id)
  expect(report).toContain('Status: succeeded; delivery no_changes')
  expect(report).toMatch(/Last agent message:\nFixed the parser\. Tests pass\.$/)
  expect(report).not.toContain('I will inspect')
  expect(report).not.toContain('npm test output')
})

test('joins a final message that was stored as several events', async () => {
  const f = fixture()
  const id = await f.start()
  f.say(id, 'I will run the tests.')
  f.say(id, 'npm test output', 'tool_result')
  f.say(id, 'Implemented the tools. Tests could not run because')
  await f.finish(id, 'the environment uses Node 20.')
  expect(f.store.getTaskReport(id)).toMatch(/Last agent message:\nImplemented the tools\. Tests could not run because\nthe environment uses Node 20\.$/)
})

test('reports failed, cancelled and projectless tasks', async () => {
  const f = fixture()
  const failed = await f.start()
  await f.finish(failed, 'The registry is unreachable.', 1)
  expect(f.store.getTaskReport(failed)).toMatch(/Status: paused.*\nError: Agent failed\.[\s\S]*The registry is unreachable\.$/)

  const cancelled = await f.start()
  f.say(cancelled, 'Halfway through the parser.')
  f.registry.invoke('tasks:cancel', cancelled)
  await f.tick()
  expect(f.store.getTaskReport(cancelled)).toMatch(/Status: cancelled[\s\S]*Halfway through the parser\.$/)

  const projectless = await f.start('local', '')
  await f.finish(projectless, 'Here is the explanation.')
  expect(f.store.getTaskReport(projectless)).toMatch(/Status: succeeded[\s\S]*Here is the explanation\.$/)
  expect(f.memory.upsert).not.toHaveBeenCalled()
})

test('reports a blocked issue with the explanation and plan progress', async () => {
  const f = fixture()
  const id = await f.start('worktree')
  f.agents.plan(id, [{ key: 'api', title: 'Change the API', description: 'One change', labels: [], priority: 'medium',
    dependencies: [], checklist: ['Change it'], validation: 'Run tests' }])
  await vi.waitFor(() => expect(f.agents.isRunning(id)).toBe(true))
  f.store.issueTracker('project').block(f.store.getTaskExecution(id)!.currentIssueId!)
  await f.finish(id, 'I need the API credentials.')
  const report = f.store.getTaskReport(id)
  expect(report).toContain('Status: paused')
  expect(report).toContain('Issues: 0/1 complete\n- blocked: Change the API')
  expect(report).toMatch(/I need the API credentials\.$/)
})

test('a follow-up that ends silently does not repeat the previous result', async () => {
  const f = fixture()
  const id = await f.start()
  await f.finish(id, 'First result.')
  await f.registry.invoke('tasks:steer', { taskId: id, message: 'Also fix the lexer' })
  expect(f.store.getTaskReport(id)).toBeUndefined()
  f.agents.cancel(id)
  await f.tick()
  expect(f.store.getTaskReport(id)).toMatch(/None in this run\.$/)
})

test('a follow-up that cannot start keeps the previous report', async () => {
  const f = fixture()
  const id = await f.start()
  await f.finish(id, 'First result.')
  const report = f.store.getTaskReport(id)
  vi.spyOn(f.agents, 'startResumed').mockRejectedValueOnce(new Error('spawn failed'))
  await expect(f.registry.invoke('tasks:steer', { taskId: id, message: 'Continue' })).rejects.toThrow('spawn failed')
  expect(f.store.getTaskReport(id)).toBe(report)
})

test('later session turns such as shipping do not replace the saved report', async () => {
  const f = fixture()
  const id = await f.start()
  await f.finish(id, 'Fixed the parser.')
  f.say(id, 'fix: handle empty input')
  f.store.updateTask(id, { deliveryStatus: 'approved', reviewedAt: Date.now() })
  expect(f.store.getTaskReport(id)).toMatch(/delivery approved[\s\S]*Fixed the parser\.$/)
})

test('a session carries a preview of its last message once a turn ends, and ordinary tasks never do', async () => {
  const f = fixture()
  const session = await f.registry.invoke('tasks:start', { kind: 'session', projectId: 'project', agentId: 'codex', prompt: 'Plan the week' }) as Task
  await vi.waitFor(() => expect(f.agents.isRunning(session.id)).toBe(true))
  f.store.updateTask(session.id, { sessionId: 'planning-session' })
  expect(f.store.getTask(session.id)).not.toHaveProperty('lastMessage')
  f.say(session.id, 'I will read the roadmap.')
  f.say(session.id, 'roadmap contents', 'tool_result')
  await f.finish(session.id, '**Drafted** the plan.\n\nShould I start the first task?')
  const preview = 'Should I start the first task?'
  expect(f.store.getTask(session.id)).toMatchObject({ kind: 'session', status: 'succeeded', lastMessage: preview })
  expect(f.store.getTasks().find((task) => task.id === session.id)?.lastMessage).toBe(preview)
  expect(f.store.updateTask(session.id, { title: 'Weekly plan', lastMessage: 'ignored' })?.lastMessage).toBe(preview)
  expect(f.reopen().getTask(session.id)?.lastMessage).toBe(preview)

  await f.registry.invoke('tasks:steer', { taskId: session.id, message: 'Yes, start it' })
  expect(f.store.getTask(session.id)).toMatchObject({ status: 'running', lastMessage: preview })
  await f.finish(session.id, 'Started the parser task.')
  expect(f.store.getTask(session.id)?.lastMessage).toBe('Started the parser task.')

  const id = await f.start()
  await f.finish(id, 'Fixed the parser. Tests pass.')
  expect(f.store.getTask(id)).not.toHaveProperty('lastMessage')
  expect(f.store.getTasks().find((task) => task.id === id)).not.toHaveProperty('lastMessage')
})

test('an app restart saves the report of the interrupted run', async () => {
  const f = fixture()
  const id = await f.start()
  f.say(id, 'Parser fixed, starting tests.')
  expect(f.reopen().getTaskReport(id)).toMatch(/Error: Interrupted by app restart[\s\S]*Parser fixed, starting tests\.$/)
})

test('tasks finished before reports existed use the last message before they ended', () => {
  const f = fixture()
  f.store.addTask({ id: 'old', projectId: 'project', checkoutMode: 'local', agentId: 'codex', agentLabel: 'Codex',
    prompt: 'Old', title: 'Old', cwd: '/old', status: 'succeeded', deliveryStatus: 'approved', startedAt: 1, endedAt: 10,
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null, filesChanged: 0, additions: 0, deletions: 0 })
  for (const [ts, text] of [[9, 'Old result.'], [11, 'fix: shipped later']] as const) {
    f.store.appendEvent({ id: `old-${ts}`, taskId: 'old', ts, stream: 'stdout', kind: 'output', category: 'message', text })
  }
  expect(f.store.getTaskReport('old')).toMatch(/Old result\.$/)
})

test('memory recall delivers the complete report', async () => {
  const f = fixture()
  const id = await f.start()
  f.store.updateTask(id, { prompt: `Fix the parser ${'context '.repeat(800)}` })
  f.say(id, 'Narration that memory should omit.')
  f.say(id, 'npm test output', 'tool_result')
  await f.finish(id, `RESULT START ${'detail '.repeat(700)}RESULT END`)
  expect(f.memory.upsert).toHaveBeenCalledOnce()
  const recalled = await f.taskMemory.promptWithProjectMemory('project', 'Next task', 'default')
  expect(recalled).toContain(f.store.getTaskReport(id))
  expect(recalled).toContain('RESULT START')
  expect(recalled).toContain('RESULT END')
  expect(recalled).not.toContain('Narration that memory should omit.')
})

test('the size limit holds when every field is oversized', () => {
  const long = 'word '.repeat(2000)
  const task = {
    id: randomUUID(), title: long, status: 'pending', deliveryStatus: 'did_not_commit', error: long, deliveryError: `${long}!`,
    filesChanged: 99999, additions: 999999, deletions: 999999, branchName: long, headCommit: 'a'.repeat(40),
    checks: { status: 'failed', command: long }
  } as Task
  const issues = Array.from({ length: 1000 }, () => ({ status: 'blocked', title: long })) as Parameters<typeof formatTaskReport>[2]
  const report = formatTaskReport(task, `START ${long} END`, issues)
  expect(report.length).toBeLessThanOrEqual(MAX_TASK_REPORT_CHARACTERS)
  expect(report).toContain('START')
  expect(report).toMatch(/END$/)
})

test.each(['x'.repeat(500), '😀'.repeat(250), `a${'😀'.repeat(250)}`, 'two words '.repeat(50)])('clipping stays bounded and valid Unicode', (value) => {
  for (let limit = 40; limit < 60; limit++) {
    const clipped = clipMiddle(value, limit)
    expect(clipped.length).toBeLessThanOrEqual(limit)
    expect(clipped).not.toMatch(/\p{Surrogate}/u)
  }
})
