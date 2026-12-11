import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Task } from '@anvil/protocol/types'
import type { CrewSnapshot, CrewStartInput } from '@anvil/protocol/crews'
import { Store } from '../apps/server/src/store'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { registerTaskHandlers } from '../apps/server/src/handlers/tasks'
import { registerSteeringHandlers } from '../apps/server/src/handlers/steering'
import { registerCrewHandlers } from '../apps/server/src/handlers/crews'
import { createTaskCompletion } from '../apps/server/src/tasks/completion'
import { registerTaskEvents } from '../apps/server/src/tasks/events'
import { registerTaskExecution } from '../apps/server/src/tasks/task-execution'
import { registerCrewEngine } from '../apps/server/src/orchestration/engine'
import { CrewToolServer } from '../apps/server/src/orchestration/tools'
import type { TaskContext } from '../apps/server/src/tasks/context'
import { AgentProcessManager, GitDeliveryManager } from './issue-tracker-doubles'
import { onTestCleanup } from './test-cleanup'

const migrationsFolder = join(process.cwd(), 'apps/server/src/db/migrations')

const SINGLE: CrewStartInput = { pattern: 'single', workflow: { roles: { builder: [{ agentId: 'codex', model: 'gpt-5.6-sol' }] }, maxRounds: 1 } }

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-crews-')))
  const configFile = join(root, 'config.json')
  const store = new Store(configFile, { migrationsFolder })
  store.addProject({ id: 'project', name: 'Test', path: root, createdAt: 0, monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  const registry = createHandlerRegistry()
  const agentProcesses = new AgentProcessManager(configFile)
  const gitDelivery = new GitDeliveryManager()
  const sent: [string, unknown][] = []
  const context: TaskContext = { store, agentProcesses: agentProcesses as never, gitDelivery: gitDelivery as never, send: (channel, payload) => { sent.push([channel, payload]) } }
  const events = registerTaskEvents(context)
  const completion = createTaskCompletion(context, events.recordSystemEvent, { rememberCompletedTask: vi.fn(async () => {}) })
  const execution = registerTaskExecution({ ...context, recordSystemEvent: events.recordSystemEvent }, completion)
  const crews = registerCrewEngine({ ...context, recordSystemEvent: events.recordSystemEvent, finishTask: completion })
  registerCrewHandlers(registry, crews)
  registerTaskHandlers(registry, { ...context, ...events, ...execution, crews, promptWithProjectMemory: async (_id: string, prompt: string) => prompt })
  registerSteeringHandlers(registry, { ...context, ...events, ...execution, crews })
  onTestCleanup(async () => {
    agentProcesses.emit('closing')
    await agentProcesses.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const tick = async (): Promise<void> => {
    for (let index = 0; index < 12; index++) await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const start = async (prompt: string, crew: CrewStartInput = SINGLE): Promise<Task> => {
    const task = await registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt, crew }) as Task
    await tick()
    return store.getTask(task.id)!
  }
  const snapshot = (taskId: string) => registry.invoke('crews:get', taskId) as Promise<CrewSnapshot>
  return { store, registry, agentProcesses, crews, sent, tick, start, snapshot }
}

test('runs a single-builder crew as a worker session and delivers the task', async () => {
  const f = fixture()
  const request = 'Add a toggle.\r\nKeep "Système" untranslated.'
  const task = await f.start(request)
  expect(task.crewPattern).toBe('single')
  expect(task.deliveryStatus).toBe('working')

  const { crew, workers } = await f.snapshot(task.id)
  expect(crew).toMatchObject({ pattern: 'single', status: 'running', stage: 'Build', userRequest: request })
  expect(workers).toHaveLength(1)
  expect(workers[0]).toMatchObject({ role: 'builder', agentId: 'codex', model: 'gpt-5.6-sol', status: 'running' })
  const [turn] = f.agentProcesses.starts
  expect(turn).toMatchObject({ taskId: task.id, workerId: workers[0].id, issueTracker: false, model: 'gpt-5.6-sol' })
  expect(turn.prompt).toContain(`\n${request}\n`)
  expect(turn.prompt).toContain('# Role: builder')
  expect(f.agentProcesses.isRunning(task.id)).toBe(false)

  f.agentProcesses.emit('worker-usage', { taskId: task.id, workerId: workers[0].id, inputTokens: 10, outputTokens: 5, cachedTokens: 0, totalTokens: 15, costUsd: 0.5 })
  expect(f.store.getTask(task.id)).toMatchObject({ totalTokens: 15, costUsd: 0.5 })

  f.agentProcesses.finishWorker(task.id, workers[0].id, { sessionId: 'builder-session' })
  await f.tick()
  const finished = await f.snapshot(task.id)
  expect(finished.crew.status).toBe('complete')
  expect(finished.workers[0]).toMatchObject({ status: 'succeeded', sessionId: 'builder-session', totalTokens: 15 })
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable' })
  const events = f.store.readEvents(task.id)
  expect(events.some((event) => event.workerId === workers[0].id && event.text === 'Done.')).toBe(true)
})

test('routes follow-ups verbatim to the worker session and reopens the crew', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.snapshot(task.id)).workers
  f.agentProcesses.finishWorker(task.id, worker.id, { sessionId: 'builder-session' })
  await f.tick()

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Now  rename\r\nthe button' })
  await f.tick()
  const resumed = f.agentProcesses.starts.at(-1)
  expect(resumed).toMatchObject({ workerId: worker.id, resumeSessionId: 'builder-session' })
  expect(resumed.prompt).toContain('\nNow  rename\r\nthe button\n')
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('running')
  expect(snapshot.messages).toMatchObject([{ text: 'Now  rename\r\nthe button', targets: [] }])
  expect(f.store.getTask(task.id)?.status).toBe('running')
})

test('puts worker questions on the checklist and sends the answer back to that worker', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.snapshot(task.id)).workers
  f.crews.callTool({ taskId: task.id, workerId: worker.id, role: 'builder' }, 'anvil_ask_user', { question: 'Which color?' })
  f.crews.callTool({ taskId: task.id, workerId: worker.id, role: 'builder' }, 'anvil_report', { status: 'in_progress', summary: 'Layout done' })
  let snapshot = await f.snapshot(task.id)
  expect(snapshot.items.map((item) => [item.kind, item.title])).toStrictEqual([['question', 'Which color?'], ['in_progress', 'Builder: Layout done']])

  f.agentProcesses.finishWorker(task.id, worker.id, { sessionId: 'builder-session' })
  await f.tick()
  const question = snapshot.items[0]
  await f.registry.invoke('crews:answer', { taskId: task.id, itemId: question.id, reply: 'Ember orange' })
  await f.tick()
  snapshot = await f.snapshot(task.id)
  expect(snapshot.items[0]).toMatchObject({ kind: 'answer', reply: 'Ember orange' })
  expect(snapshot.messages).toMatchObject([{ text: 'Ember orange', targets: [worker.id] }])
  expect(f.agentProcesses.starts.at(-1).prompt).toContain('\nEmber orange\n')
})

test('cancels every worker and stops at the budget', async () => {
  const f = fixture()
  const task = await f.start('Build the page', { ...SINGLE, workflow: { ...SINGLE.workflow, budgetUsd: 1 } })
  const [worker] = (await f.snapshot(task.id)).workers
  f.agentProcesses.emit('worker-usage', { taskId: task.id, workerId: worker.id, inputTokens: 1, outputTokens: 1, cachedTokens: 0, totalTokens: 2, costUsd: 1.5 })
  await f.tick()
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('waiting')
  expect(snapshot.items.at(-1)).toMatchObject({ kind: 'question', title: 'The crew reached its $1.00 budget' })
  expect(f.agentProcesses.isTaskActive(task.id)).toBe(false)

  const other = await f.start('Another page')
  await f.registry.invoke('tasks:cancel', other.id)
  await f.tick()
  expect((await f.snapshot(other.id)).crew.status).toBe('cancelled')
  expect(f.store.getTask(other.id)?.status).toBe('cancelled')
})

test('rejects crews that cannot run yet', async () => {
  const f = fixture()
  await expect(f.registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt: 'x', crew: { ...SINGLE, pattern: 'council' } }))
    .rejects.toThrow('The council pattern is not available yet')
  await expect(f.registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt: 'x', crew: { pattern: 'single', workflow: { roles: {}, maxRounds: 1 } } }))
    .rejects.toThrow('Choose a builder for the crew')
  await expect(f.registry.invoke('tasks:start', { agentId: 'codex', prompt: 'x', crew: SINGLE })).rejects.toThrow('Crews need a project')
})

test('serves crew tools only to the worker whose turn is running', async () => {
  const calls: unknown[] = []
  const server = new CrewToolServer((owner, name, args) => {
    calls.push([owner, name, args])
    return { ok: true }
  })
  onTestCleanup(() => server.close())
  const connection = await server.open({ taskId: 'task', workerId: 'w1', role: 'builder' })
  const client = new Client({ name: 'crew-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  const tools = await client.listTools()
  expect(tools.tools.map((tool) => tool.name)).toStrictEqual(['anvil_ask_user', 'anvil_report'])
  await client.callTool({ name: 'anvil_report', arguments: { status: 'done', summary: 'ok' } })
  expect(calls).toStrictEqual([[{ taskId: 'task', workerId: 'w1', role: 'builder' }, 'anvil_report', { status: 'done', summary: 'ok' }]])
  connection.close()
  const late = await client.callTool({ name: 'anvil_report', arguments: { status: 'done', summary: 'late' } }).catch((error) => ({ isError: true, error }))
  expect(late.isError).toBe(true)
  await client.close()
})
