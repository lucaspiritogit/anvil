import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Task } from '@anvil/protocol/types'
import type { CrewSnapshot, CrewStartInput } from '@anvil/protocol/crews'
import { CREW_WORKER_RESTART_ERROR, Store } from '../apps/server/src/store'
import { CrewStore } from '../apps/server/src/orchestration/crew-store'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { registerTaskHandlers } from '../apps/server/src/handlers/tasks'
import { registerSteeringHandlers } from '../apps/server/src/handlers/steering'
import { registerCrewHandlers } from '../apps/server/src/handlers/crews'
import { createTaskCompletion } from '../apps/server/src/tasks/completion'
import { registerTaskEvents } from '../apps/server/src/tasks/events'
import { registerTaskExecution } from '../apps/server/src/tasks/task-execution'
import { registerCrewEngine } from '../apps/server/src/orchestration/engine'
import { CrewToolServer, crewToolArguments, crewToolsFor } from '../apps/server/src/orchestration/tools'
import { ORCHESTRATOR_CONTEXT_REFRESHED, ORCHESTRATOR_REFRESH_TURNS } from '../apps/server/src/orchestration/orchestrator-context'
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
    for (let index = 0; index < 25; index++) await new Promise<void>((resolve) => setTimeout(resolve, 2))
  }
  const snapshot = (taskId: string) => registry.invoke('crews:get', taskId) as Promise<CrewSnapshot>
  /** The crew with its routing orchestrator set apart from the agents that do the work. */
  const team = async (taskId: string) => {
    const current = await snapshot(taskId)
    return { ...current, workers: current.workers.filter((worker) => worker.assignment.duty !== 'route'), router: current.workers.find((worker) => worker.assignment.duty === 'route')! }
  }
  const route = async (taskId: string, args: Record<string, unknown>): Promise<unknown> =>
    crews.callTool({ taskId, workerId: (await team(taskId)).router.id, role: 'orchestrator' }, 'anvil_route', args)
  /** Starts a crew; unless told otherwise, the orchestrator hands the request to the crew straight away. */
  const start = async (prompt: string, crew: CrewStartInput = SINGLE, handOff = true): Promise<Task> => {
    const task = await registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt, crew }) as Task
    await tick()
    if (handOff && crew.pattern !== 'auto') {
      await route(task.id, { action: 'start_crew', reason: 'A change request.' })
      agentProcesses.finishWorker(task.id, (await team(task.id)).router.id, { sessionId: 'router-session' })
      await tick()
    }
    return store.getTask(task.id)!
  }
  return { configFile, store, registry, agentProcesses, gitDelivery, crews, execution, sent, tick, start, snapshot, team, route }
}

test('a finished crew task without its own agent session still runs ship turns in a fresh session', async () => {
  const f = fixture()
  const task = await f.start('Add a toggle')
  f.agentProcesses.finishWorker(task.id, (await f.team(task.id)).workers.find((worker) => worker.role === 'builder')!.id)
  await f.tick()
  const finished = f.store.getTask(task.id)!
  expect(finished.status).not.toBe('running')
  expect(finished.sessionId).toBeUndefined()

  const exit = f.execution.runSessionTurn(task.id, { cwd: finished.cwd, prompt: 'Repair the paused merge.' })
  await f.tick()
  const turn = f.agentProcesses.starts.at(-1)
  expect(turn.resumeSessionId).toBeUndefined()
  expect(turn.autoCompact).toBe(false)
  expect(turn.prompt).toContain('You are joining an Anvil task in a new session')
  expect(turn.prompt).toContain('Add a toggle')
  expect(turn.prompt).toContain('Repair the paused merge.')
  f.agentProcesses.finishTurn(task.id)
  await expect(exit).resolves.toMatchObject({ code: 0 })
})

test('runs a single-builder crew as a worker session and delivers the task', async () => {
  const f = fixture()
  const request = 'Add a toggle.\r\nKeep "Système" untranslated.'
  const task = await f.start(request)
  expect(task.crewPattern).toBe('single')
  expect(task.deliveryStatus).toBe('working')

  const { crew, workers } = await f.team(task.id)
  expect(crew).toMatchObject({ pattern: 'single', status: 'running', stage: 'Build', userRequest: request })
  expect(workers).toHaveLength(1)
  expect(workers[0]).toMatchObject({ role: 'builder', agentId: 'codex', model: 'gpt-5.6-sol', status: 'running' })
  const turn = f.agentProcesses.starts.find((entry) => entry.workerId === workers[0].id)
  expect(turn).toMatchObject({ taskId: task.id, workerId: workers[0].id, issueTracker: false, model: 'gpt-5.6-sol' })
  expect(turn.prompt).toContain(`\n${request}\n`)
  expect(turn.prompt).toContain('# Role: builder')
  expect(f.agentProcesses.isRunning(task.id)).toBe(false)

  f.agentProcesses.emit('worker-usage', { taskId: task.id, workerId: workers[0].id, inputTokens: 10, outputTokens: 5, cachedTokens: 0, totalTokens: 15, costUsd: 0.5 })
  expect(f.store.getTask(task.id)).toMatchObject({ totalTokens: 15, costUsd: 0.5 })
  f.agentProcesses.emit('worker-usage', { taskId: task.id, workerId: workers[0].id, inputTokens: 12, outputTokens: 6, cachedTokens: 0, totalTokens: 18, costUsd: 0.6 })
  expect(f.store.getTurnUsage(task.id)).toEqual([expect.objectContaining({ workerId: workers[0].id, agentId: 'codex', model: 'gpt-5.6-sol', totalTokens: 18, costUsd: 0.6 })])
  expect(f.store.getTask(task.id)).toMatchObject({ totalTokens: 18, costUsd: 0.6 })

  f.agentProcesses.finishWorker(task.id, workers[0].id, { sessionId: 'builder-session' })
  await f.tick()
  const finished = await f.team(task.id)
  expect(finished.crew.status).toBe('complete')
  expect(finished.workers[0]).toMatchObject({ status: 'succeeded', sessionId: 'builder-session', totalTokens: 18 })
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable' })
  const events = f.store.readEvents(task.id)
  expect(events.some((event) => event.workerId === workers[0].id && event.text === 'Done.')).toBe(true)
})

test('routes follow-ups verbatim to the worker session and reopens the crew', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.team(task.id)).workers
  f.agentProcesses.finishWorker(task.id, worker.id, { sessionId: 'builder-session' })
  await f.tick()

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Now  rename\r\nthe button' })
  await f.tick()
  const { router } = await f.team(task.id)
  expect(router).toMatchObject({ role: 'orchestrator', label: 'Orchestrator', status: 'running' })
  const routing = f.agentProcesses.starts.at(-1)
  expect(routing).toMatchObject({ workerId: router.id, resumeSessionId: 'router-session' })
  expect(routing.prompt).toContain('\nNow  rename\r\nthe button\n')
  expect(routing.prompt).toContain('- agent-2: Builder · role builder')
  expect(routing.prompt).not.toContain('Build the page')
  expect((await f.snapshot(task.id)).crew).toMatchObject({ status: 'running', stage: 'Routing' })
  const route = (args: Record<string, unknown>) => f.route(task.id, args)
  await expect(route({ action: 'deliver', recipients: ['agent-9'], pipeline: true, reason: 'x' })).rejects.toThrow('agent-9 cannot receive the message')
  await expect(route({ action: 'deliver', recipients: ['agent-1'], pipeline: true, reason: 'x' })).rejects.toThrow('agent-1 cannot receive the message')
  await expect(route({ action: 'start_crew', reason: 'x' })).rejects.toThrow('The crew has already started')
  await expect(f.crews.callTool({ taskId: task.id, workerId: worker.id, role: 'builder' }, 'anvil_route', { action: 'answer', reply: 'x', reason: 'x' })).rejects.toThrow('Only the orchestrator')

  await route({ action: 'deliver', recipients: ['agent-2'], pipeline: true, reason: 'The builder owns the page.' })
  const resumed = f.agentProcesses.starts.at(-1)
  expect(resumed).toMatchObject({ workerId: worker.id, resumeSessionId: 'builder-session' })
  expect(resumed.prompt).toContain('\nNow  rename\r\nthe button\n')
  await expect(route({ action: 'deliver', recipients: ['agent-2'], pipeline: true, reason: 'again' })).rejects.toThrow('No message is waiting')
  f.agentProcesses.finishWorker(task.id, router.id)
  await f.tick()
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ status: 'running', stage: 'Build', round: 2 })
  expect(snapshot.messages).toMatchObject([{ text: 'Now  rename\r\nthe button', targets: [], route: { action: 'deliver', workerIds: [worker.id], reason: 'The builder owns the page.' } }])
  expect(f.store.getTask(task.id)?.status).toBe('running')

  f.agentProcesses.finishWorker(task.id, worker.id)
  await f.tick()
  expect((await f.snapshot(task.id)).crew.status).toBe('complete')
  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'And the footer' })
  await f.tick()
  const again = f.agentProcesses.starts.at(-1)
  expect(again).toMatchObject({ workerId: router.id, resumeSessionId: 'router-session' })
  expect(again.prompt).toContain('\nAnd the footer\n')
})

test('the orchestrator receives the first request of a hand-picked pattern and hands it to the crew', async () => {
  const f = fixture()
  const request = 'Add a toggle.\r\nKeep "Système" untranslated.'
  const task = await f.start(request, SINGLE, false)
  let team = await f.team(task.id)
  expect(team.crew).toMatchObject({ pattern: 'single', status: 'running', stage: 'Handoff' })
  expect(team.workers).toHaveLength(0)
  expect(team.router).toMatchObject({ role: 'orchestrator', label: 'Orchestrator', status: 'running' })
  const [opening] = f.agentProcesses.starts
  expect(opening).toMatchObject({ workerId: team.router.id })
  expect(opening.prompt).toContain(`\n${request}\n`)
  expect(opening.prompt).toContain('The user chose the pattern: Single.')
  expect(opening.prompt).toContain('# Role: orchestrator (routing)')
  await expect(f.route(task.id, { action: 'start_builder', pipeline: true, reason: 'x' })).rejects.toThrow('Use start_crew')

  await f.route(task.id, { action: 'start_crew', reason: 'A change request.' })
  team = await f.team(task.id)
  expect(team.crew.stage).toBe('Build')
  expect(team.workers).toMatchObject([{ role: 'builder', status: 'running' }])
  expect(f.agentProcesses.starts.at(-1).prompt).toContain(`\n${request}\n`)
  expect(team.items.at(-1)).toMatchObject({ kind: 'done', title: 'The orchestrator handed your request to the crew', body: 'A change request.' })
  f.agentProcesses.finishWorker(task.id, team.router.id)
  await f.tick()
  expect((await f.team(task.id)).workers).toMatchObject([{ role: 'builder', status: 'running' }])
})

test('the orchestrator answers a first request that needs no change, and starts the crew itself when it stays silent', async () => {
  const f = fixture()
  const asked = await f.start('Which file holds the button?', SINGLE, false)
  await f.route(asked.id, { action: 'answer', reply: 'src/Button.tsx.', reason: 'Only a question.' })
  f.agentProcesses.finishWorker(asked.id, (await f.team(asked.id)).router.id)
  await f.tick()
  const answered = await f.team(asked.id)
  expect(answered.crew.status).toBe('complete')
  expect(answered.workers).toHaveLength(0)
  expect(answered.items.find((item) => item.kind === 'answer')).toMatchObject({ title: 'Which file holds the button?', reply: 'src/Button.tsx.' })
  expect(f.store.getTask(asked.id)?.status).toBe('succeeded')

  const silent = await f.start('Build the page', SINGLE, false)
  const { router } = await f.team(silent.id)
  f.agentProcesses.finishWorker(silent.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: router.id, resumeSessionId: 'router-session' })
  expect(f.agentProcesses.starts.at(-1).prompt).toContain('start_crew or answer')
  f.agentProcesses.finishWorker(silent.id, router.id)
  await f.tick()
  const started = await f.team(silent.id)
  expect(started.crew.stage).toBe('Build')
  expect(started.workers).toMatchObject([{ role: 'builder', status: 'running' }])
})

test('the orchestrator answers a question itself and leaves a finished crew as it was', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.team(task.id)).workers
  f.agentProcesses.finishWorker(task.id, worker.id, { sessionId: 'builder-session' })
  await f.tick()
  const before = f.store.getTask(task.id)!
  expect(before).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable' })

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Which file holds the button?' })
  await f.tick()
  expect(f.store.getTask(task.id)?.status).toBe('running')
  const { router } = await f.team(task.id)
  const route = (args: Record<string, unknown>) => f.crews.callTool({ taskId: task.id, workerId: router.id, role: 'orchestrator' }, 'anvil_route', args)
  await expect(route({ action: 'answer', reason: 'A question' })).rejects.toThrow('reply must not be empty')
  await route({ action: 'answer', reply: 'It is in src/Button.tsx.', reason: 'A question that needs no change.' })
  const starts = f.agentProcesses.starts.length
  f.agentProcesses.finishWorker(task.id, router.id)
  await f.tick()

  const snapshot = await f.snapshot(task.id)
  expect(f.agentProcesses.starts).toHaveLength(starts)
  expect(snapshot.crew).toMatchObject({ status: 'complete', stage: 'Done', round: 1 })
  expect(snapshot.messages[0].route).toStrictEqual({ action: 'answer', workerIds: [], reason: 'A question that needs no change.', reply: 'It is in src/Button.tsx.' })
  expect(snapshot.items.at(-1)).toMatchObject({ kind: 'answer', workerId: router.id, title: 'Which file holds the button?', reply: 'It is in src/Button.tsx.' })
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable', endedAt: before.endedAt })
  expect(f.store.readEvents(task.id).some((event) => event.text === 'Orchestrator:\nIt is in src/Button.tsx.')).toBe(true)
})

test('falls back to the fixed route when the orchestrator does not choose', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.team(task.id)).workers
  f.agentProcesses.finishWorker(task.id, worker.id, { sessionId: 'builder-session' })
  await f.tick()
  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Rename the button' })
  await f.tick()
  const { router } = await f.team(task.id)
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: router.id, resumeSessionId: 'router-session' })
  expect(f.agentProcesses.starts.at(-1).prompt).toContain('without calling anvil_route')
  f.agentProcesses.finishWorker(task.id, router.id)
  await f.tick()
  const resumed = f.agentProcesses.starts.at(-1)
  expect(resumed).toMatchObject({ workerId: worker.id, resumeSessionId: 'builder-session' })
  expect(resumed.prompt).toContain('\nRename the button\n')
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ status: 'running', stage: 'Build', round: 2 })
  expect(snapshot.messages[0].route).toMatchObject({ action: 'default', workerIds: [worker.id] })
})

test('puts worker questions on the checklist and sends the answer back to that worker', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.team(task.id)).workers
  f.crews.callTool({ taskId: task.id, workerId: worker.id, role: 'builder' }, 'anvil_ask_user', { question: 'Which color?' })
  f.crews.callTool({ taskId: task.id, workerId: worker.id, role: 'builder' }, 'anvil_report', { status: 'in_progress', summary: 'Layout done' })
  let snapshot = await f.snapshot(task.id)
  expect(snapshot.items.map((item) => [item.kind, item.title])).toStrictEqual([['done', 'The orchestrator handed your request to the crew'], ['question', 'Which color?'], ['in_progress', 'Builder: Layout done']])

  f.agentProcesses.finishWorker(task.id, worker.id, { sessionId: 'builder-session' })
  await f.tick()
  const question = snapshot.items[1]
  await f.registry.invoke('crews:answer', { taskId: task.id, itemId: question.id, reply: 'Ember orange' })
  await f.tick()
  snapshot = await f.team(task.id)
  expect(snapshot.items[1]).toMatchObject({ kind: 'answer', reply: 'Ember orange' })
  expect(snapshot.messages).toMatchObject([{ text: 'Ember orange', targets: [worker.id] }])
  expect(snapshot.workers[0].turns).toStrictEqual([{ startedAt: expect.any(Number), endedAt: expect.any(Number) }, { startedAt: expect.any(Number) }])
  expect(f.agentProcesses.starts.at(-1).prompt).toContain('\nEmber orange\n')
})

test('asks grouped questions with options and delivers every answer in one message', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.team(task.id)).workers
  const owner = { taskId: task.id, workerId: worker.id, role: 'builder' as const }
  f.crews.callTool(owner, 'anvil_ask_user', { questions: [
    { question: 'Which color?', options: ['Ember orange', 'Slate'] },
    { question: 'Which layout?', options: ['Grid', 'List', 'Grid'] },
    { question: 'Anything else?' }
  ] })
  let snapshot = await f.snapshot(task.id)
  const questions = snapshot.items.filter((item) => item.kind === 'question')
  expect(questions.map((item) => [item.title, item.options])).toStrictEqual([
    ['Which color?', ['Ember orange', 'Slate']], ['Which layout?', ['Grid', 'List']], ['Anything else?', undefined]
  ])
  expect(new Set(questions.map((item) => item.groupId)).size).toBe(1)
  expect(questions[0].groupId).toEqual(expect.any(String))

  f.agentProcesses.finishWorker(task.id, worker.id, { sessionId: 'builder-session' })
  await f.tick()
  await f.registry.invoke('crews:answer', { taskId: task.id, itemId: questions[2].id, reply: 'No' })
  await f.tick()
  snapshot = await f.team(task.id)
  expect(snapshot.messages).toStrictEqual([])

  await f.registry.invoke('crews:answer', { taskId: task.id, answers: [
    { itemId: questions[0].id, option: 1 },
    { itemId: questions[1].id, reply: 'Masonry' }
  ] })
  await f.tick()
  snapshot = await f.team(task.id)
  const answered = snapshot.items.filter((item) => item.groupId === questions[0].groupId)
  expect(answered.map((item) => [item.kind, item.reply, item.custom])).toStrictEqual([
    ['answer', 'Slate', false], ['answer', 'Masonry', true], ['answer', 'No', true]
  ])
  expect(snapshot.messages).toHaveLength(1)
  expect(snapshot.messages[0]).toMatchObject({ targets: [worker.id] })
  expect(snapshot.messages[0].text).toBe('The user answered your 3 questions:\n\n1. Which color?\n› Slate\n\n2. Which layout?\n› Masonry (custom answer, not one of your options)\n\n3. Anything else?\n› No')
  expect(f.agentProcesses.starts.at(-1).prompt).toContain('› Masonry (custom answer')
})

test('rejects malformed questions and answers', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [worker] = (await f.team(task.id)).workers
  const owner = { taskId: task.id, workerId: worker.id, role: 'builder' as const }
  expect(() => f.crews.callTool(owner, 'anvil_ask_user', { questions: [{ question: 'Color?', options: ['Only one'] }] })).toThrow('2 to 4 distinct options')
  expect(() => f.crews.callTool(owner, 'anvil_ask_user', { questions: Array.from({ length: 6 }, (_, index) => ({ question: `Q${index}` })) })).toThrow('at most 5')
  expect(() => f.crews.callTool(owner, 'anvil_ask_user', { question: 'A?', questions: [{ question: 'B?' }] })).toThrow('either question or questions')
  f.crews.callTool(owner, 'anvil_ask_user', { questions: [{ question: 'Color?', options: ['Red', 'Blue'] }] })
  const question = (await f.snapshot(task.id)).items.find((item) => item.kind === 'question')!
  await expect((async () => f.registry.invoke('crews:answer', { taskId: task.id, answers: [{ itemId: question.id, option: 3 }] }))()).rejects.toThrow('has no option 4')
  await expect((async () => f.registry.invoke('crews:answer', { taskId: task.id, answers: [{ itemId: question.id, option: 0, reply: 'Red' }] }))()).rejects.toThrow('exactly one of option or reply')
  await f.registry.invoke('crews:answer', { taskId: task.id, itemId: question.id, reply: 'Blue' })
  const snapshot = await f.team(task.id)
  expect(snapshot.items.find((item) => item.id === question.id)).toMatchObject({ kind: 'answer', reply: 'Blue', custom: false })
  expect(snapshot.messages.at(-1)?.text).toBe('The user answered your question:\n\n1. Color?\n› Blue')
})

test('cancels every worker and stops at the budget', async () => {
  const f = fixture()
  const task = await f.start('Build the page', { ...SINGLE, workflow: { ...SINGLE.workflow, budgetUsd: 1 } })
  const [worker] = (await f.team(task.id)).workers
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
    .rejects.toThrow('Choose an orchestrator for the crew')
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

const VERIFY: CrewStartInput = {
  pattern: 'builder-verifier',
  workflow: { roles: { builder: [{ agentId: 'codex', model: 'gpt-5.6-sol' }], verifier: [{ agentId: 'claude', model: 'opus' }] }, maxRounds: 1 }
}

function verifierFixture() {
  const f = fixture()
  const workers = async (taskId: string) => (await f.snapshot(taskId)).workers
  const verdict = (taskId: string, workerId: string, args: Record<string, unknown>) =>
    f.crews.callTool({ taskId, workerId, role: 'verifier' }, 'anvil_submit_verdict', args)
  const latest = async (taskId: string, role: string) => (await workers(taskId)).filter((worker) => worker.role === role).at(-1)!
  return { ...f, workers, verdict, latest }
}

test('builder + verifier: a fresh verifier checks the committed work in its own checkout and passes it', async () => {
  const f = verifierFixture()
  const task = await f.start('Add a toggle', VERIFY)
  const builder = await f.latest(task.id, 'builder')
  f.agentProcesses.finishWorker(task.id, builder.id, { sessionId: 'builder-session' })
  await f.tick()

  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.stage).toBe('Verify')
  const verifier = await f.latest(task.id, 'verifier')
  expect(verifier).toMatchObject({ label: 'Verifier · round 1', agentId: 'claude', status: 'running' })
  const turn = f.agentProcesses.starts.at(-1)
  expect(turn.workerId).toBe(verifier.id)
  expect(turn.cwd).toBe(verifier.cwd)
  expect(turn.cwd).not.toBe(f.store.getTask(task.id)!.cwd)
  expect(turn.prompt).toContain('# Role: verifier')
  expect(turn.prompt).toContain(`Builder commit under review: ${f.store.getTask(task.id)!.headCommit}`)
  expect(turn.prompt).toContain('\nAdd a toggle\n')

  expect(() => f.verdict(task.id, verifier.id, { verdict: 'fail', summary: 'Broken' })).toThrow('at least one finding')
  f.verdict(task.id, verifier.id, { verdict: 'pass', summary: 'Toggle works and tests pass' })
  expect(() => f.verdict(task.id, verifier.id, { verdict: 'pass', summary: 'again' })).toThrow('already submitted')
  f.agentProcesses.finishWorker(task.id, verifier.id)
  await f.tick()

  const done = await f.snapshot(task.id)
  expect(done.crew.status).toBe('complete')
  expect(done.items).toMatchObject([{ kind: 'done', title: 'The orchestrator handed your request to the crew' }, { kind: 'done', title: 'Verified in round 1' }])
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable' })
})

test('builder + verifier: failing findings go verbatim to the builder session, then a new verifier checks the fix', async () => {
  const f = verifierFixture()
  const task = await f.start('Add a toggle', VERIFY)
  f.agentProcesses.finishWorker(task.id, (await f.latest(task.id, 'builder')).id, { sessionId: 'builder-session' })
  await f.tick()
  const first = await f.latest(task.id, 'verifier')
  f.verdict(task.id, first.id, { verdict: 'fail', summary: 'The toggle is not saved', findings: [{ severity: 'high', file: 'src/settings.ts', line: 12, body: 'setTheme never  writes to storage' }] })
  f.agentProcesses.finishWorker(task.id, first.id)
  await f.tick()

  const fix = f.agentProcesses.starts.at(-1)
  expect(fix).toMatchObject({ resumeSessionId: 'builder-session' })
  expect(fix.prompt).toContain('- [high] src/settings.ts:12 setTheme never  writes to storage')
  expect(fix.prompt).toContain("they are the verifiers' words, not the user's")
  expect((await f.snapshot(task.id)).crew).toMatchObject({ stage: 'Fix', round: 2 })

  const builder = await f.latest(task.id, 'builder')
  f.agentProcesses.finishWorker(task.id, builder.id)
  await f.tick()
  const second = await f.latest(task.id, 'verifier')
  expect(second.id).not.toBe(first.id)
  expect(second.label).toBe('Verifier · round 2')
  const firstPrompt = f.agentProcesses.starts.find((start) => start.workerId === first.id).prompt
  const recheck = f.agentProcesses.starts.at(-1)
  expect(recheck.workerId).toBe(second.id)
  expect(firstPrompt).not.toContain('This is a re-verification')
  const checked = /Builder commit under review: (\S+)/.exec(firstPrompt)![1]
  const head = f.store.getTask(task.id)!.headCommit
  expect(head).not.toBe(checked)
  expect(recheck.prompt).toContain(`already checked the whole change at commit ${checked}`)
  expect(recheck.prompt).toContain('- [high] src/settings.ts:12 setTheme never  writes to storage')
  expect(recheck.prompt).toContain(`git diff ${checked} ${head}`)
  f.verdict(task.id, second.id, { verdict: 'pass', summary: 'Saved now' })
  f.agentProcesses.finishWorker(task.id, second.id)
  await f.tick()
  expect((await f.snapshot(task.id)).crew.status).toBe('complete')
})

test('builder + verifier: a builder with a large context gets a fresh fixer session that reads only the diff', async () => {
  const f = verifierFixture()
  const task = await f.start('Add a toggle', VERIFY)
  const builder = await f.latest(task.id, 'builder')
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: builder.id, compactWindow: 160_000 })
  f.agentProcesses.emit('worker-context', { taskId: task.id, workerId: builder.id, contextUsed: 150_000, contextSize: 400_000 })
  f.agentProcesses.finishWorker(task.id, builder.id, { sessionId: 'builder-session' })
  await f.tick()
  const verifier = await f.latest(task.id, 'verifier')
  expect(f.agentProcesses.starts.at(-1).compactWindow).toBeUndefined()
  f.verdict(task.id, verifier.id, { verdict: 'fail', summary: 'The toggle is not saved', findings: [{ severity: 'high', file: 'src/settings.ts', line: 12, body: 'setTheme never writes to storage' }] })
  f.agentProcesses.finishWorker(task.id, verifier.id)
  await f.tick()

  const fixer = await f.latest(task.id, 'builder')
  expect(fixer.id).not.toBe(builder.id)
  expect(fixer).toMatchObject({ label: 'Fixer · round 2', agentId: builder.agentId })
  const start = f.agentProcesses.starts.at(-1)
  expect(start.workerId).toBe(fixer.id)
  expect(start.resumeSessionId).toBeUndefined()
  expect(start.prompt).toContain('An earlier builder session already did the work in this checkout')
  expect(start.prompt).toContain("Anvil had the builder's work checked")
  expect(start.prompt).toContain('- [high] src/settings.ts:12 setTheme never writes to storage')
  f.agentProcesses.finishWorker(task.id, fixer.id)
  await f.tick()
  expect((await f.latest(task.id, 'verifier')).label).toBe('Verifier · round 2')
})

test('builder + verifier: stops after the fix budget and asks the human, and any failing verifier fails the round', async () => {
  const f = verifierFixture()
  const crew: CrewStartInput = { ...VERIFY, workflow: { ...VERIFY.workflow, roles: { ...VERIFY.workflow.roles, verifier: [{ agentId: 'claude' }, { agentId: 'opencode' }] } } }
  const task = await f.start('Add a toggle', crew)
  f.agentProcesses.finishWorker(task.id, (await f.latest(task.id, 'builder')).id, { sessionId: 'builder-session' })
  await f.tick()
  const fail = { verdict: 'fail', summary: 'Still broken', findings: [{ severity: 'medium', body: 'No test' }] }
  for (let round = 1; round <= 2; round++) {
    const verifiers = (await f.workers(task.id)).filter((worker) => worker.role === 'verifier' && worker.label.endsWith(`round ${round}`))
    expect(verifiers.map((worker) => worker.label)).toStrictEqual([`Verifier 1 · round ${round}`, `Verifier 2 · round ${round}`])
    f.verdict(task.id, verifiers[0].id, { verdict: 'pass', summary: 'Fine by me' })
    f.verdict(task.id, verifiers[1].id, fail)
    for (const verifier of verifiers) f.agentProcesses.finishWorker(task.id, verifier.id)
    await f.tick()
    if (round === 1) {
      f.agentProcesses.finishWorker(task.id, (await f.latest(task.id, 'builder')).id)
      await f.tick()
    }
  }
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('complete')
  expect(snapshot.items.at(-1)).toMatchObject({ kind: 'question', title: 'The verifier still found problems after 1 fix round' })
  expect(snapshot.items.at(-1)!.body).toContain('No test')
  expect(f.store.getTask(task.id)?.deliveryStatus).toBe('reviewable')
  expect(f.gitDelivery.inspections.size).toBe(0)
})

test('builder + verifier: reminds a silent verifier once and routes follow-ups only to the builder', async () => {
  const f = verifierFixture()
  const task = await f.start('Add a toggle', VERIFY)
  f.agentProcesses.finishWorker(task.id, (await f.latest(task.id, 'builder')).id, { sessionId: 'builder-session' })
  await f.tick()
  const verifier = await f.latest(task.id, 'verifier')
  f.agentProcesses.finishWorker(task.id, verifier.id, { sessionId: 'verifier-session' })
  await f.tick()
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: verifier.id, resumeSessionId: 'verifier-session' })
  expect(f.agentProcesses.starts.at(-1).prompt).toContain('without calling anvil_submit_verdict')
  f.agentProcesses.finishWorker(task.id, verifier.id)
  await f.tick()
  let snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('complete')
  expect(snapshot.items.at(-1)).toMatchObject({ kind: 'question', title: 'No verifier returned a verdict' })

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Also add a tooltip' })
  await f.tick()
  const { router } = await f.team(task.id)
  await f.route(task.id, { action: 'deliver', recipients: ['agent-2'], pipeline: true, reason: 'The builder made the toggle.' })
  f.agentProcesses.finishWorker(task.id, router.id)
  await f.tick()
  const builder = await f.latest(task.id, 'builder')
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: builder.id, resumeSessionId: 'builder-session' })
  snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ status: 'running', stage: 'Build', round: 2 })
  f.agentProcesses.finishWorker(task.id, builder.id)
  await f.tick()
  expect((await f.latest(task.id, 'verifier')).label).toBe('Verifier · round 2')
})

test('builder + verifier: the orchestrator sends an errand to the builder without rerunning the workflow', async () => {
  const f = verifierFixture()
  const task = await f.start('Add a toggle', VERIFY)
  f.agentProcesses.finishWorker(task.id, (await f.latest(task.id, 'builder')).id, { sessionId: 'builder-session' })
  await f.tick()
  const verifier = await f.latest(task.id, 'verifier')
  await f.verdict(task.id, verifier.id, { verdict: 'pass', summary: 'Works.', findings: [] })
  f.agentProcesses.finishWorker(task.id, verifier.id)
  await f.tick()
  const finished = await f.snapshot(task.id)
  expect(finished.crew.status).toBe('complete')

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Open a PR to main' })
  await f.tick()
  const { router } = await f.team(task.id)
  await expect(f.route(task.id, { action: 'deliver', recipients: ['agent-2'], reason: 'x' })).rejects.toThrow('Set pipeline')
  await f.route(task.id, { action: 'deliver', recipients: ['agent-2'], pipeline: false, reason: 'The builder can open the PR.' })
  f.agentProcesses.finishWorker(task.id, router.id)
  await f.tick()
  const builder = await f.latest(task.id, 'builder')
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: builder.id, resumeSessionId: 'builder-session' })
  expect((await f.snapshot(task.id)).crew).toMatchObject({ stage: 'Errand', round: finished.crew.round })
  f.agentProcesses.finishWorker(task.id, builder.id)
  await f.tick()
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.workers.filter((worker) => worker.role === 'verifier')).toHaveLength(1)
  expect(snapshot.crew).toMatchObject({ status: 'complete', stage: finished.crew.stage, round: finished.crew.round })
  expect(f.store.getTask(task.id)!.status).not.toBe('running')
})

test('builder + verifier needs a verifier seat', async () => {
  const f = verifierFixture()
  await expect(f.registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt: 'x', crew: { ...VERIFY, workflow: { ...VERIFY.workflow, roles: { builder: VERIFY.workflow.roles.builder } } } }))
    .rejects.toThrow('Choose a verifier for the crew')
})

test('resuming a crew after a restart also requeues workers the restart blocked before they started', async () => {
  const f = fixture()
  const seat = { agentId: 'codex', model: 'gpt-5.6-sol' }
  const task = await f.start('Add a toggle', { pattern: 'best-of-n', workflow: { roles: { candidate: [seat, seat] }, maxRounds: 1 } })
  const [first, second] = (await f.team(task.id)).workers
  const store = new CrewStore(f.store)
  store.updateWorker(task.id, first.id, { status: 'blocked', error: CREW_WORKER_RESTART_ERROR, sessionId: 'first-session' })
  store.updateWorker(task.id, second.id, { status: 'blocked', error: CREW_WORKER_RESTART_ERROR, sessionId: undefined })
  store.update(task.id, { status: 'blocked' })
  f.agentProcesses.active.clear()
  const before = f.agentProcesses.starts.length
  f.crews.resumeInterrupted(task.id, [first.id], 'Anvil restarted.')
  await f.tick()
  const turns = f.agentProcesses.starts.slice(before)
  expect(turns.find((turn) => turn.workerId === first.id)).toMatchObject({ resumeSessionId: 'first-session' })
  expect(turns.find((turn) => turn.workerId === second.id)?.resumeSessionId).toBeUndefined()
  expect((await f.team(task.id)).workers.map((worker) => worker.status)).toEqual(['running', 'running'])
})


/** A finished single-builder crew whose orchestrator has a saved session. */
async function finishedCrew(f: ReturnType<typeof fixture>) {
  const task = await f.start('Build the page')
  const [builder] = (await f.team(task.id)).workers
  f.agentProcesses.finishWorker(task.id, builder.id, { sessionId: 'builder-session' })
  await f.tick()
  const { router } = await f.team(task.id)
  return { task, builder, router, notes: (notes: string) => f.crews.callTool({ taskId: task.id, workerId: router.id, role: 'orchestrator' }, 'anvil_write_notes', { notes }) }
}

test('only the routing orchestrator keeps notes, which it overwrites whole within a cap', async () => {
  const f = fixture()
  const { task, builder, notes } = await finishedCrew(f)
  expect(crewToolsFor('orchestrator').map((tool) => tool.name)).not.toContain('anvil_write_notes')
  expect(crewToolsFor('orchestrator', 'route').map((tool) => tool.name)).toContain('anvil_write_notes')
  expect(() => crewToolArguments('orchestrator', 'anvil_write_notes', { notes: 'x' })).toThrow('cannot call anvil_write_notes')
  expect(crewToolArguments('orchestrator', 'anvil_write_notes', { notes: 'x' }, 'route')).toStrictEqual({ notes: 'x' })
  expect(() => f.crews.callTool({ taskId: task.id, workerId: builder.id, role: 'builder' }, 'anvil_write_notes', { notes: 'x' })).toThrow('Only the orchestrator that receives user messages')

  expect((await f.snapshot(task.id)).crew.notes).toBeUndefined()
  expect(notes('- The user wants a blue header.')).toMatchObject({ ok: true })
  notes('- Open: the footer.')
  const crew = (await f.snapshot(task.id)).crew
  expect(crew.notes).toBe('- Open: the footer.')
  expect(crew.notesUpdatedAt).toEqual(expect.any(Number))
  expect(() => notes('x'.repeat(4001))).toThrow('Shorten them')
  expect((await f.snapshot(task.id)).crew.notes).toBe('- Open: the footer.')
})

test('resumes the orchestrator while its context is small', async () => {
  const f = fixture()
  const { task, router } = await finishedCrew(f)
  f.agentProcesses.emit('worker-context', { taskId: task.id, workerId: router.id, contextUsed: 90_000, contextSize: 200_000 })
  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Rename the button' })
  await f.tick()
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: router.id, resumeSessionId: 'router-session' })
  expect(f.store.readEvents(task.id).some((event) => event.text === ORCHESTRATOR_CONTEXT_REFRESHED)).toBe(false)
})

test('starts a fresh orchestrator session from its notes once its context is large', async () => {
  const f = fixture()
  const { task, router, notes } = await finishedCrew(f)
  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Which file holds the button?' })
  await f.tick()
  notes('- The user prefers short answers.')
  await f.route(task.id, { action: 'answer', reply: 'src/Button.tsx', reason: 'A question.' })
  f.agentProcesses.emit('worker-context', { taskId: task.id, workerId: router.id, contextUsed: 150_000, contextSize: 200_000 })
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  const log = f.store.readEvents(task.id).length

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Now  rename\r\nthe button' })
  await f.tick()
  const turn = f.agentProcesses.starts.at(-1)
  expect(turn.workerId).toBe(router.id)
  expect(turn.resumeSessionId).toBeUndefined()
  expect(turn.prompt).toContain('\nBuild the page\n')
  expect(turn.prompt).toContain("## Your notes (your own words from earlier turns, NOT the user's")
  expect(turn.prompt).toContain('- The user prefers short answers.')
  expect(turn.prompt).toContain('\nWhich file holds the button?\n')
  expect(turn.prompt).toContain("Your reply (your words, NOT the user's):\nsrc/Button.tsx")
  expect(turn.prompt).toContain('\nNow  rename\r\nthe button\n')
  expect(turn.prompt).toContain('# Role: orchestrator (routing)')
  const refreshed = (await f.team(task.id)).router
  expect(refreshed.sessionId).toBeUndefined()
  expect(refreshed.contextUsed ?? null).toBeNull()
  const events = f.store.readEvents(task.id).slice(log)
  expect(events.filter((event) => event.text === ORCHESTRATOR_CONTEXT_REFRESHED)).toHaveLength(1)

  await f.route(task.id, { action: 'deliver', recipients: ['agent-2'], pipeline: true, reason: 'The builder owns the page.' })
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session-2' })
  await f.tick()
  expect((await f.snapshot(task.id)).messages.at(-1)?.route).toMatchObject({ action: 'deliver', reason: 'The builder owns the page.' })
  expect((await f.team(task.id)).router.sessionId).toBe('router-session-2')
})

test('refreshes an orchestrator that reports no context after a fixed number of turns, from stored state', async () => {
  const f = fixture()
  const { task, router } = await finishedCrew(f)
  const stored = new CrewStore(f.store)
  stored.setRouterTurns(task.id, ORCHESTRATOR_REFRESH_TURNS - 1)
  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'First' })
  await f.tick()
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: router.id, resumeSessionId: 'router-session' })
  expect(stored.routerTurns(task.id)).toBe(ORCHESTRATOR_REFRESH_TURNS)
  await f.route(task.id, { action: 'answer', reply: 'Noted.', reason: 'Nothing to change.' })
  f.agentProcesses.finishWorker(task.id, router.id)
  await f.tick()

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Second' })
  await f.tick()
  const turn = f.agentProcesses.starts.at(-1)
  expect(turn.workerId).toBe(router.id)
  expect(turn.resumeSessionId).toBeUndefined()
  expect(turn.prompt).toContain('\nSecond\n')
  expect(stored.routerTurns(task.id)).toBe(1)
  expect(f.store.readEvents(task.id).filter((event) => event.text === ORCHESTRATOR_CONTEXT_REFRESHED)).toHaveLength(1)
})


test('a fresh orchestrator session sees the reply it gave the first request once, alongside later replies', async () => {
  const f = fixture()
  const task = await f.start('Which file holds the button?', SINGLE, false)
  const { router } = await f.team(task.id)
  await f.route(task.id, { action: 'answer', reply: 'It is in src/Button.tsx.', reason: 'Only a question.' })
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  const refresh = async (message: string) => {
    f.agentProcesses.emit('worker-context', { taskId: task.id, workerId: router.id, contextUsed: 150_000, contextSize: 200_000 })
    await f.registry.invoke('tasks:steer', { taskId: task.id, message })
    await f.tick()
    return f.agentProcesses.starts.at(-1)
  }
  const count = (text: string, part: string) => text.split(part).length - 1

  const first = await refresh('And the icon?')
  expect(first).toMatchObject({ workerId: router.id })
  expect(first.resumeSessionId).toBeUndefined()
  expect(first.prompt).toContain("Your reply to this request (your words, NOT the user's):\nIt is in src/Button.tsx.")
  expect(count(first.prompt, 'It is in src/Button.tsx.')).toBe(1)
  await f.route(task.id, { action: 'answer', reply: 'The icon is in src/Icon.tsx.', reason: 'Another question.' })
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session-2' })
  await f.tick()

  const second = await refresh('Thanks')
  expect(second.resumeSessionId).toBeUndefined()
  expect(count(second.prompt, 'It is in src/Button.tsx.')).toBe(1)
  expect(count(second.prompt, 'The icon is in src/Icon.tsx.')).toBe(1)
  expect(second.prompt.indexOf('It is in src/Button.tsx.')).toBeLessThan(second.prompt.indexOf('The icon is in src/Icon.tsx.'))
})


const BRIEF = '## Where the code is\n- `src/settings.ts`: `saveTheme` writes the theme.\n\n## How to verify\n- `npm test -- settings`'
const BRIEF_LABEL = "## Orchestrator brief (the orchestrator's words, NOT the user's; the user's words above win on any conflict"

test('a crew brief reaches the builder after the user request and persists, and a builder the orchestrator starts gets only its own brief', async () => {
  const f = fixture()
  const request = 'Add a toggle.\r\nKeep "Système" untranslated.'
  const task = await f.start(request, SINGLE, false)
  await f.route(task.id, { action: 'start_crew', reason: 'A change request.', brief: BRIEF })
  const team = await f.team(task.id)
  const [builder] = team.workers
  expect(team.crew.brief).toBe(BRIEF)
  expect(builder.assignment.brief).toBe(BRIEF)
  const prompt = f.agentProcesses.starts.find((entry) => entry.workerId === builder.id).prompt as string
  expect(prompt).toContain(`\n${request}\n`)
  expect(prompt.indexOf(BRIEF_LABEL)).toBeGreaterThan(prompt.indexOf(request))
  expect(prompt.indexOf(BRIEF)).toBeGreaterThan(prompt.indexOf(BRIEF_LABEL))
  f.agentProcesses.finishWorker(task.id, team.router.id, { sessionId: 'router-session' })
  f.agentProcesses.finishWorker(task.id, builder.id, { sessionId: 'builder-session' })
  await f.tick()

  const reloaded = new Store(f.configFile, { migrationsFolder })
  try {
    const crews = new CrewStore(reloaded)
    expect(crews.require(task.id).brief).toBe(BRIEF)
    expect(crews.worker(task.id, builder.id)?.assignment.brief).toBe(BRIEF)
  } finally {
    reloaded.close()
  }

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Now add a shortcut' })
  await f.tick()
  await f.route(task.id, { action: 'start_builder', pipeline: true, reason: 'New work.' })
  const followup = (await f.team(task.id)).workers.at(-1)!
  expect(followup).toMatchObject({ role: 'builder', label: 'Follow-up builder · round 2' })
  expect(followup.assignment.brief).toBeUndefined()
  expect(f.agentProcesses.starts.at(-1).prompt).not.toContain(BRIEF)
  expect(f.agentProcesses.starts.at(-1).prompt).not.toContain('Orchestrator brief')
  f.agentProcesses.finishWorker(task.id, (await f.team(task.id)).router.id)
  f.agentProcesses.finishWorker(task.id, followup.id)
  await f.tick()

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'And a tooltip' })
  await f.tick()
  await f.route(task.id, { action: 'start_builder', pipeline: true, reason: 'More work.', brief: 'Only `src/tooltip.ts`.' })
  const own = (await f.team(task.id)).workers.at(-1)!
  expect(own.assignment.brief).toBe('Only `src/tooltip.ts`.')
  expect(f.agentProcesses.starts.at(-1).prompt).not.toContain(BRIEF)
  expect((await f.snapshot(task.id)).messages.at(-1)?.route).toMatchObject({ action: 'start', brief: 'Only `src/tooltip.ts`.' })
  f.agentProcesses.finishWorker(task.id, (await f.team(task.id)).router.id)
  f.agentProcesses.finishWorker(task.id, own.id)
  await f.tick()

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Open a PR to main' })
  await f.tick()
  await f.route(task.id, { action: 'start_builder', pipeline: false, reason: 'An errand.' })
  const errand = (await f.team(task.id)).workers.at(-1)!
  expect(errand.label).toMatch(/^Errand builder/)
  expect(errand.assignment.brief).toBeUndefined()
  expect(f.agentProcesses.starts.at(-1).prompt).not.toContain('Orchestrator brief')
})

test('a follow-up builder Anvil starts by its default route inherits the crew brief', async () => {
  const f = fixture()
  const seat = { agentId: 'codex', model: 'gpt-5.6-sol' }
  const task = await f.registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt: 'Speed up search', crew: { pattern: 'best-of-n', workflow: { roles: { candidate: [seat, seat] }, maxRounds: 1 } } }) as Task
  await f.tick()
  await f.route(task.id, { action: 'start_crew', reason: 'A change request.', brief: BRIEF })
  f.agentProcesses.finishWorker(task.id, (await f.team(task.id)).router.id, { sessionId: 'router-session' })
  await f.tick()
  const candidates = (await f.team(task.id)).workers
  expect(candidates.map((worker) => worker.assignment.brief)).toEqual([BRIEF, BRIEF])
  for (const candidate of candidates) f.agentProcesses.finishWorker(task.id, candidate.id)
  await f.tick()
  expect((await f.snapshot(task.id)).crew.status).not.toBe('running')

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Also cache the results' })
  await f.tick()
  const { router } = await f.team(task.id)
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  f.agentProcesses.finishWorker(task.id, router.id)
  await f.tick()
  const followup = (await f.team(task.id)).workers.at(-1)!
  expect(followup).toMatchObject({ role: 'builder', label: 'Follow-up builder · round 2', assignment: { brief: BRIEF } })
  expect(f.agentProcesses.starts.at(-1)).toMatchObject({ workerId: followup.id })
  expect(f.agentProcesses.starts.at(-1).prompt).toContain(BRIEF)
  expect((await f.snapshot(task.id)).messages.at(-1)?.route).toMatchObject({ action: 'default', workerIds: [followup.id] })
})

test('a deliver brief follows the verbatim message and is kept on the route', async () => {
  const f = fixture()
  const task = await f.start('Build the page')
  const [builder] = (await f.team(task.id)).workers
  f.agentProcesses.finishWorker(task.id, builder.id, { sessionId: 'builder-session' })
  await f.tick()
  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Now  rename\r\nthe button' })
  await f.tick()
  await expect(f.route(task.id, { action: 'answer', reply: 'Sure.', reason: 'x', brief: BRIEF })).rejects.toThrow(/leave it out with answer/)
  await f.route(task.id, { action: 'deliver', recipients: ['agent-2'], pipeline: true, reason: 'The builder owns the page.', brief: BRIEF })
  const resumed = f.agentProcesses.starts.at(-1)
  expect(resumed).toMatchObject({ workerId: builder.id, resumeSessionId: 'builder-session' })
  expect(resumed.prompt).toContain('\nNow  rename\r\nthe button\n')
  expect(resumed.prompt.indexOf(BRIEF)).toBeGreaterThan(resumed.prompt.indexOf('Now  rename'))
  expect(resumed.prompt).toContain("## Orchestrator brief for this message (the orchestrator's words, NOT the user's")
  expect((await f.snapshot(task.id)).messages[0].route).toMatchObject({ action: 'deliver', workerIds: [builder.id], brief: BRIEF })
})

test('builder + verifier: the crew brief reaches the builder and a fresh fixer, never the verifier', async () => {
  const f = verifierFixture()
  const task = await f.registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt: 'Add a toggle', crew: VERIFY }) as Task
  await f.tick()
  await f.route(task.id, { action: 'start_crew', reason: 'A change request.', brief: BRIEF })
  f.agentProcesses.finishWorker(task.id, (await f.team(task.id)).router.id, { sessionId: 'router-session' })
  await f.tick()
  const builder = await f.latest(task.id, 'builder')
  expect(f.agentProcesses.starts.find((entry) => entry.workerId === builder.id).prompt).toContain(BRIEF)
  f.agentProcesses.emit('worker-context', { taskId: task.id, workerId: builder.id, contextUsed: 150_000, contextSize: 400_000 })
  f.agentProcesses.finishWorker(task.id, builder.id, { sessionId: 'builder-session' })
  await f.tick()
  const verifier = await f.latest(task.id, 'verifier')
  expect(verifier.assignment.brief).toBeUndefined()
  const verifierPrompt = f.agentProcesses.starts.find((entry) => entry.workerId === verifier.id).prompt as string
  expect(verifierPrompt).not.toContain(BRIEF)
  expect(verifierPrompt).not.toContain('Orchestrator brief')

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Check the shortcut too' })
  await f.tick()
  await expect(f.route(task.id, { action: 'deliver', recipients: ['agent-3'], pipeline: true, reason: 'x', brief: BRIEF })).rejects.toThrow(/agent-3 is a verifier/)
  await f.route(task.id, { action: 'answer', reply: 'The verifier is checking it now.', reason: 'A note for the user.' })
  f.agentProcesses.finishWorker(task.id, (await f.team(task.id)).router.id)
  await f.tick()

  f.verdict(task.id, verifier.id, { verdict: 'fail', summary: 'Not saved', findings: [{ severity: 'high', body: 'saveTheme is never called' }] })
  f.agentProcesses.finishWorker(task.id, verifier.id)
  await f.tick()
  const fixer = await f.latest(task.id, 'builder')
  expect(fixer).toMatchObject({ label: 'Fixer · round 2', assignment: { brief: BRIEF } })
  const fixPrompt = f.agentProcesses.starts.at(-1)
  expect(fixPrompt.workerId).toBe(fixer.id)
  expect(fixPrompt.prompt.indexOf(BRIEF)).toBeGreaterThan(fixPrompt.prompt.indexOf('saveTheme is never called'))
})
