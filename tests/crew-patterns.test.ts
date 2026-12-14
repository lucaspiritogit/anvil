import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import { crewIssues, type CrewRole, type CrewSnapshot, type CrewStartInput, type CrewWorker } from '@anvil/protocol/crews'
import { Store } from '../apps/server/src/store'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { registerTaskHandlers } from '../apps/server/src/handlers/tasks'
import { registerSteeringHandlers } from '../apps/server/src/handlers/steering'
import { registerCrewHandlers } from '../apps/server/src/handlers/crews'
import { createTaskCompletion } from '../apps/server/src/tasks/completion'
import { registerTaskEvents } from '../apps/server/src/tasks/events'
import { registerTaskExecution } from '../apps/server/src/tasks/task-execution'
import { registerCrewEngine } from '../apps/server/src/orchestration/engine'
import type { SetupResult } from '../apps/server/src/tasks/setup'
import type { TaskContext } from '../apps/server/src/tasks/context'
import { AgentProcessManager, GitDeliveryManager } from './issue-tracker-doubles'
import { onTestCleanup } from './test-cleanup'

const migrationsFolder = join(process.cwd(), 'apps/server/src/db/migrations')
const codex = { agentId: 'codex', model: 'gpt-5.6-sol' }
const claude = { agentId: 'claude', model: 'sonnet' }

function fixture(options: { checkCommand?: string; passing?: (cwd: string, command: string) => boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-crew-patterns-')))
  const configFile = join(root, 'config.json')
  const store = new Store(configFile, { migrationsFolder })
  store.addProject({ id: 'project', name: 'Test', path: root, createdAt: 0, monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  if (options.checkCommand) store.updateProject('project', { checkCommand: options.checkCommand })
  const registry = createHandlerRegistry()
  const agentProcesses = new AgentProcessManager(configFile)
  const gitDelivery = new GitDeliveryManager()
  const commands: [string, string][] = []
  const runCommand = async (command: string, cwd: string): Promise<SetupResult> => {
    commands.push([command, cwd])
    const ok = options.passing ? options.passing(cwd, command) : true
    return { ok, command, output: ok ? 'ok' : 'failed', exitCode: ok ? 0 : 1, durationMs: 1, timedOut: false }
  }
  const sent: [string, unknown][] = []
  const context: TaskContext = { store, agentProcesses: agentProcesses as never, gitDelivery: gitDelivery as never, send: (channel, payload) => { sent.push([channel, payload]) } }
  const events = registerTaskEvents(context)
  const completion = createTaskCompletion(context, events.recordSystemEvent, { rememberCompletedTask: vi.fn(async () => {}) })
  const execution = registerTaskExecution({ ...context, recordSystemEvent: events.recordSystemEvent }, completion)
  const crews = registerCrewEngine({ ...context, recordSystemEvent: events.recordSystemEvent, finishTask: completion, runCommand })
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
  /** Starts a crew; for a hand-picked pattern the orchestrator hands the request to the crew straight away. */
  const start = async (prompt: string, crew: CrewStartInput, checkoutMode?: 'worktree' | 'local', route: Record<string, unknown> | null = {}): Promise<Task> => {
    const task = await registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt, crew, ...(checkoutMode ? { checkoutMode } : {}) }) as Task
    await tick()
    const router = (await snapshot(task.id)).workers.find((worker) => worker.assignment.duty === 'route')
    if (router && route) {
      await crews.callTool({ taskId: task.id, workerId: router.id, role: 'orchestrator' }, 'anvil_route', { action: 'start_crew', reason: 'A change request.', ...route })
      agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
      await tick()
    }
    return store.getTask(task.id)!
  }
  /** The agents doing the work; the routing orchestrator is left out. */
  const workers = async (taskId: string, role?: CrewRole): Promise<CrewWorker[]> =>
    (await snapshot(taskId)).workers.filter((worker) => worker.assignment.duty !== 'route' && (!role || worker.role === role))
  const running = async (taskId: string, role: CrewRole) => (await workers(taskId, role)).filter((worker) => worker.status === 'running')
  const tool = (worker: CrewWorker, name: string, args: Record<string, unknown>) =>
    crews.callTool({ taskId: worker.taskId, workerId: worker.id, role: worker.role }, name, args)
  const finish = async (worker: CrewWorker, sessionId?: string) => {
    agentProcesses.finishWorker(worker.taskId, worker.id, sessionId ? { sessionId } : {})
    await tick()
  }
  const promptOf = (worker: CrewWorker) => [...agentProcesses.starts].reverse().find((start: { workerId: string }) => start.workerId === worker.id)?.prompt as string
  return { root, store, registry, agentProcesses, gitDelivery, crews, commands, tick, start, snapshot, workers, running, tool, finish, promptOf }
}

test('triage: the orchestrator picks the pattern while starting the crew, with validated quotes, and code switches to it', async () => {
  const f = fixture()
  mkdirSync(join(f.root, 'web'))
  mkdirSync(join(f.root, 'server'))
  f.gitDelivery.prepareBranch = async () => ({ cwd: f.root, baseCommit: 'base', branchName: 'task', baseBranch: 'main' })
  const task = await f.start('Fix the typo in the web header', { pattern: 'auto', workflow: { roles: { builder: [codex], verifier: [claude] }, maxRounds: 1 } }, undefined, null)
  const router = (await f.snapshot(task.id)).workers.find((worker) => worker.assignment.duty === 'route')!
  const prompt = f.promptOf(router)
  expect(prompt).toContain('## Triage with start_crew')
  expect(prompt).toContain('## Choosing the pattern')
  expect(prompt).toContain('best of N is not possible')
  expect(prompt).toContain('Signal: parts the request names: web.')
  const route = (args: Record<string, unknown>) => f.crews.callTool({ taskId: task.id, workerId: router.id, role: 'orchestrator' }, 'anvil_route', { action: 'start_crew', reason: 'A change.', ...args })

  await expect(Promise.resolve().then(() => route({}))).rejects.toThrow(/chose Auto/)
  await expect(Promise.resolve().then(() => route({ complexity: 'simple', pattern: 'single', reviewers: false, reasons: ['tiny'], quotes: ['fix the typo'] }))).rejects.toThrow(/Not an exact quote/)
  await expect(Promise.resolve().then(() => route({ complexity: 'simple', pattern: 'super-team', reviewers: false, reasons: ['x'], quotes: [] }))).rejects.toThrow(/pattern must be/)
  await route({ complexity: 'medium', pattern: 'best-of-n', reviewers: false, reasons: ['Several fixes are possible'], quotes: ['typo in the web header'] })
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()

  const snapshot = await f.snapshot(task.id)
  expect(await f.workers(task.id, 'orchestrator')).toHaveLength(0)
  expect(snapshot.crew).toMatchObject({ pattern: 'council', stage: 'Proposals', round: 2, workflow: { auto: false } })
  expect(snapshot.results.find((result) => result.kind === 'triage')).toMatchObject({ workerId: router.id, payload: { pattern: 'council', adjusted: expect.stringContaining('needs a check command') } })
  expect(snapshot.items.find((item) => item.title === 'Pattern: Council of models')?.body).toContain('Triage: medium → Council of models')
  expect(f.store.getTask(task.id)?.crewPattern).toBe('council')
  expect(await f.workers(task.id, 'seat')).toHaveLength(2)
})

test('triage: confirm mode waits for the user, and an explicit pattern skips triage', async () => {
  const f = fixture()
  const task = await f.start('Add a toggle', { pattern: 'auto', workflow: { roles: { builder: [codex] }, maxRounds: 1, confirmTriage: true } }, undefined,
    { complexity: 'simple', pattern: 'single', reviewers: false, reasons: ['One small change'], quotes: ['Add a toggle'] })
  let snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ status: 'waiting', stage: 'Confirm' })
  expect(snapshot.items.at(-1)).toMatchObject({ kind: 'question', title: expect.stringContaining('Triage: simple → Single') })
  await expect(f.registry.invoke('crews:message', { taskId: task.id, text: 'go' })).rejects.toThrow()
  await f.registry.invoke('crews:choose', { taskId: task.id, pattern: 'builder-verifier' })
  await f.tick()
  snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ pattern: 'builder-verifier', stage: 'Build', status: 'running' })
  expect(snapshot.crew.workflow.roles.verifier).toHaveLength(1)

  const direct = await f.start('Add a toggle', { pattern: 'single', workflow: { roles: { builder: [codex] }, maxRounds: 1 } })
  expect((await f.workers(direct.id, 'orchestrator'))).toHaveLength(0)
})

test('triage: a single-agent pick stands even when the user chose a verifier', async () => {
  const f = fixture()
  const task = await f.start('Add a toggle', { pattern: 'auto', workflow: { roles: { builder: [codex], verifier: [claude] }, maxRounds: 1 } }, undefined,
    { complexity: 'simple', pattern: 'single', reviewers: false, reasons: ['Small'], quotes: [] })
  expect((await f.snapshot(task.id)).crew).toMatchObject({ pattern: 'single', stage: 'Build' })
  expect(await f.workers(task.id, 'orchestrator')).toHaveLength(0)
  expect(await f.workers(task.id, 'verifier')).toHaveLength(0)
})

test('auto: a question gets an answer without starting the crew, and a later message starts the crew with triage', async () => {
  const f = fixture()
  f.gitDelivery.prepareBranch = async () => ({ cwd: f.root, baseCommit: 'base', branchName: 'task', baseBranch: 'main' })
  const task = await f.registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt: 'How should I set up Postgres here?', crew: { pattern: 'auto', workflow: { roles: { builder: [codex], verifier: [claude] }, maxRounds: 1 } } }) as Task
  await f.tick()
  let snapshot = await f.snapshot(task.id)
  const router = snapshot.workers.find((worker) => worker.assignment.duty === 'route')!
  expect(snapshot.workers).toHaveLength(1)
  expect(f.promptOf(router)).toContain('The user chose Auto')
  await f.crews.callTool({ taskId: task.id, workerId: router.id, role: 'orchestrator' }, 'anvil_route', { action: 'answer', reply: 'Use docker compose with DATABASE_URL.', reason: 'A question.' })
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('complete')
  expect(snapshot.workers).toHaveLength(1)

  await f.registry.invoke('crews:message', { taskId: task.id, text: 'Go ahead and set it up, pick the mode that fits.' })
  await f.tick()
  const routePrompt = f.promptOf(router)
  expect(routePrompt).toContain('The crew has not started')
  expect(routePrompt).toContain('Signal: check command')
  const route = (args: Record<string, unknown>) => f.crews.callTool({ taskId: task.id, workerId: router.id, role: 'orchestrator' }, 'anvil_route', args)
  await expect(Promise.resolve().then(() => route({ action: 'start_builder', pipeline: true, reason: 'Build it.' }))).rejects.toThrow('has not started')
  await expect(Promise.resolve().then(() => route({ action: 'start_crew', reason: 'The user wants it built now.' }))).rejects.toThrow(/chose Auto/)
  await route({ action: 'start_crew', reason: 'The user wants it built now.', complexity: 'medium', pattern: 'builder-verifier', reviewers: false, reasons: ['A real setup'], quotes: ['set it up'] })
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ status: 'running', pattern: 'builder-verifier', stage: 'Build' })
  expect(snapshot.messages[0].route).toMatchObject({ action: 'start' })
  expect(await f.workers(task.id, 'orchestrator')).toHaveLength(0)
  const [builder] = await f.workers(task.id, 'builder')
  const prompt = f.promptOf(builder)
  expect(prompt).toContain('Go ahead and set it up')
  expect(prompt).toContain('Use docker compose with DATABASE_URL.')
})

test('triage: a silent orchestrator falls back to a triage session, then to a safe pattern', async () => {
  const f = fixture()
  const task = await f.start('Add a toggle', { pattern: 'auto', workflow: { roles: { builder: [codex], verifier: [claude] }, maxRounds: 1 } }, undefined, null)
  const router = (await f.snapshot(task.id)).workers.find((worker) => worker.assignment.duty === 'route')!
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  f.agentProcesses.finishWorker(task.id, router.id, { sessionId: 'router-session' })
  await f.tick()
  const [orchestrator] = await f.workers(task.id, 'orchestrator')
  expect(orchestrator).toMatchObject({ label: 'Triage · round 1' })
  expect(f.promptOf(orchestrator)).toContain('# Role: triage')
  await f.finish(orchestrator, 'triage-session')
  expect(f.promptOf(orchestrator)).toContain('without calling anvil_choose_pattern')
  await f.finish(orchestrator)
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ pattern: 'builder-verifier', stage: 'Build' })
  expect(snapshot.items.some((item) => item.body?.includes('Triage did not decide'))).toBe(true)
})

test('reviewers: each lens reviews the final commit, findings stay out of the message box, and blocking ones go back once', async () => {
  const f = fixture()
  const reviewers = [{ ...claude, lens: 'security' }, { ...claude, lens: 'edge-cases' }]
  const task = await f.start('Add a login form', { pattern: 'single', workflow: { roles: { builder: [codex], reviewer: reviewers }, maxRounds: 1 } })
  const [builder] = await f.workers(task.id, 'builder')
  await f.finish(builder, 'builder-session')
  const lenses = await f.workers(task.id, 'reviewer')
  expect(lenses.map((worker) => worker.label)).toStrictEqual(['Security reviewer · round 1', 'Edge cases reviewer · round 1'])
  expect((await f.snapshot(task.id)).crew.stage).toBe('Review')
  expect(f.promptOf(lenses[0])).toContain('## Lens: security')
  expect(f.promptOf(lenses[1])).toContain('## Lens: edge cases')
  expect(f.promptOf(lenses[0])).toContain(`Change under review: ${f.store.getTask(task.id)!.headCommit}`)

  f.tool(lenses[0], 'anvil_submit_findings', { summary: 'One hole', findings: [{ severity: 'high', file: 'src/login.ts', line: 4, body: 'Password is logged' }] })
  f.tool(lenses[1], 'anvil_submit_findings', { summary: 'Same spot', findings: [{ severity: 'medium', file: 'src/login.ts', line: 4, body: 'Logging leaks the password' }, { severity: 'low', body: 'Consider trimming the email' }] })
  for (const lens of lenses) await f.finish(lens)

  expect(f.store.getComments(task.id)).toHaveLength(0)
  expect((await f.snapshot(task.id)).items.find((item) => item.title.startsWith('Reviewed by'))?.body).toContain('[high] (Security, Edge cases) src/login.ts:4')
  const fix = f.agentProcesses.starts.at(-1)
  expect(fix).toMatchObject({ workerId: builder.id, resumeSessionId: 'builder-session' })
  expect(fix.prompt).toContain('Password is logged')
  expect(fix.prompt).not.toContain('Consider trimming the email')
  expect((await f.snapshot(task.id)).crew.stage).toBe('Review fix')
  await f.finish(builder)
  const done = await f.snapshot(task.id)
  expect(done.crew.status).toBe('complete')
  expect(await f.workers(task.id, 'reviewer')).toHaveLength(2)
  expect(f.gitDelivery.inspections.size).toBe(0)

  let issues = crewIssues(done.results)
  expect(issues.map((issue) => [issue.severity, issue.state, issue.sources])).toStrictEqual([['high', 'sent', ['Security', 'Edge cases']], ['low', 'open', ['Edge cases']]])
  const minor = issues[1]
  await f.registry.invoke('crews:resolve', { taskId: task.id, keys: [minor.key], state: 'dismissed' })
  expect(crewIssues((await f.snapshot(task.id)).results)[1].state).toBe('dismissed')
  await expect(f.registry.invoke('crews:fix', { taskId: task.id, keys: [minor.key] })).rejects.toThrow(/at least one open issue/)
  await f.registry.invoke('crews:resolve', { taskId: task.id, keys: [minor.key], state: 'open' })
  await f.registry.invoke('crews:fix', { taskId: task.id, keys: [minor.key] })
  await f.tick()
  const sent = f.agentProcesses.starts.at(-1)
  expect(sent).toMatchObject({ workerId: builder.id, resumeSessionId: 'builder-session' })
  expect(sent.prompt).toContain('- [low] (Edge cases) Consider trimming the email')
  expect(sent.prompt).not.toContain('Password is logged')
  expect((await f.snapshot(task.id)).crew).toMatchObject({ stage: 'Review fix', status: 'running' })
  await expect(f.registry.invoke('crews:fix', { taskId: task.id, keys: [minor.key] })).rejects.toThrow(/Wait for the crew/)
  await f.finish(builder)
  const fixed = await f.snapshot(task.id)
  expect(fixed.crew.status).toBe('complete')
  issues = crewIssues(fixed.results)
  expect(issues.map((issue) => issue.state)).toStrictEqual(['sent', 'sent'])
})

test('reviewers: a large change adds no reviewers when none were chosen', async () => {
  const f = fixture()
  f.gitDelivery.finalizeBranch = async () => ({ headCommit: 'big', hasChanges: true, filesChanged: 9, additions: 380, deletions: 40 })
  const task = await f.start('Rewrite the parser', { pattern: 'single', workflow: { roles: { builder: [codex] }, maxRounds: 1 } })
  await f.finish((await f.workers(task.id, 'builder'))[0])
  expect(await f.workers(task.id, 'reviewer')).toHaveLength(0)
  expect((await f.snapshot(task.id)).crew.status).toBe('complete')
})

test('reviewers: the diff goes into the reviewer prompt, and a large change after triage adds none', async () => {
  const f = fixture()
  f.gitDelivery.finalizeBranch = async () => ({ headCommit: 'big', hasChanges: true, filesChanged: 9, additions: 380, deletions: 40 })
  ;(f.gitDelivery as any).changeDiff = async () => ({ stat: ' src/parse.ts | 420 +++---', patch: 'diff --git a/src/parse.ts b/src/parse.ts\n+parse()' })
  const chosen = await f.start('Rewrite the parser', { pattern: 'single', workflow: { roles: { builder: [codex], reviewer: [{ ...claude, lens: 'security' }] }, maxRounds: 1 } })
  await f.finish((await f.workers(chosen.id, 'builder'))[0])
  const [reviewer] = await f.workers(chosen.id, 'reviewer')
  const prompt = f.promptOf(reviewer)
  expect(prompt).toContain(' src/parse.ts | 420 +++---')
  expect(prompt).toContain('```diff\ndiff --git a/src/parse.ts b/src/parse.ts\n+parse()\n```')

  const triaged = await f.start('Rewrite the parser', { pattern: 'auto', workflow: { roles: { builder: [codex] }, maxRounds: 1 } }, undefined,
    { complexity: 'simple', pattern: 'single', reviewers: false, reasons: ['One area'], quotes: [] })
  await f.finish((await f.workers(triaged.id, 'builder'))[0])
  expect(await f.workers(triaged.id, 'reviewer')).toHaveLength(0)
  expect((await f.snapshot(triaged.id)).crew.status).toBe('complete')
})

test('best of N: candidates build in their own worktrees, a failed check loses, the smaller diff breaks ties, and the user can pick another', async () => {
  const outcome = new Map<string, boolean>()
  const f = fixture({ checkCommand: 'npm test', passing: (cwd) => outcome.get(cwd) ?? true })
  const task = await f.start('Speed up search', { pattern: 'best-of-n', workflow: { roles: { candidate: [codex, claude, codex] }, maxRounds: 1, evalCommand: 'npm run bench' } })
  const candidates = await f.workers(task.id, 'candidate')
  expect(candidates.map((worker) => worker.label)).toStrictEqual(['Candidate 1 · round 1', 'Candidate 2 · round 1', 'Candidate 3 · round 1'])
  expect(new Set(candidates.map((worker) => worker.cwd)).size).toBe(3)
  expect(candidates.every((worker) => worker.cwd !== task.cwd)).toBe(true)
  expect(f.promptOf(candidates[0])).toContain('npm test and npm run bench')
  const names = candidates.map((worker) => worker.cwd!.split('-').at(-1)!)
  f.gitDelivery.commitResults.set(names[0], { headCommit: 'big', hasChanges: true, filesChanged: 3, additions: 50, deletions: 2 })
  f.gitDelivery.commitResults.set(names[1], { headCommit: 'small', hasChanges: true, filesChanged: 1, additions: 8, deletions: 1 })
  f.gitDelivery.commitResults.set(names[2], { headCommit: 'tiny-but-broken', hasChanges: true, filesChanged: 1, additions: 2, deletions: 0 })
  outcome.set(candidates[2].cwd!, false)
  await f.finish(candidates[0])
  await f.finish(candidates[1])
  expect((await f.snapshot(task.id)).crew.stage).toBe('Build')
  await f.finish(candidates[2])
  expect(f.commands.map(([command]) => command)).toStrictEqual(['npm test', 'npm run bench', 'npm test', 'npm run bench', 'npm test', 'npm run bench'])
  let snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('complete')
  const scores = snapshot.results.filter((result) => result.kind === 'score')
  expect(scores).toHaveLength(3)
  expect(scores.find((result) => (result.payload as { winner?: boolean }).winner)?.payload).toMatchObject({ headCommit: 'small', checkPassed: true })
  expect(f.gitDelivery.resets.at(-1)).toBe('small')
  expect(snapshot.items.find((item) => item.title.startsWith('Best of 3'))?.title).toBe('Best of 3: Candidate 2 · round 1 won')
  expect(f.gitDelivery.workerBases.size).toBe(0)

  await f.registry.invoke('crews:pick', { taskId: task.id, workerId: candidates[0].id })
  expect(f.gitDelivery.resets.at(-1)).toBe('big')
  snapshot = await f.snapshot(task.id)
  const winners = snapshot.results.filter((result) => result.kind === 'score' && (result.payload as { winner?: boolean }).winner)
  expect(winners.map((result) => result.workerId)).toStrictEqual([candidates[0].id])
})

test('best of N: no change from any candidate fails the crew', async () => {
  const f = fixture({ checkCommand: 'npm test' })
  const task = await f.start('Speed up search', { pattern: 'best-of-n', workflow: { roles: { candidate: [codex, claude] }, maxRounds: 1 } })
  const candidates = await f.workers(task.id, 'candidate')
  for (const candidate of candidates) f.gitDelivery.commitResults.set(candidate.cwd!.split('-').at(-1)!, { headCommit: 'same', hasChanges: false, filesChanged: 0, additions: 0, deletions: 0 })
  for (const candidate of candidates) await f.finish(candidate)
  expect((await f.snapshot(task.id)).crew.status).toBe('blocked')
  expect(f.commands).toHaveLength(0)
})

test('lanes: the planner splits by path, lanes build in parallel, and Anvil merges them with repair on conflict', async () => {
  const f = fixture()
  mkdirSync(join(f.root, 'web'))
  mkdirSync(join(f.root, 'server'))
  const task = await f.start('Add a /health endpoint and show it in the web footer', { pattern: 'lanes', workflow: { roles: { orchestrator: [claude], lane: [codex, claude], builder: [codex] }, maxRounds: 1 } })
  const [planner] = await f.workers(task.id, 'orchestrator')
  expect((await f.snapshot(task.id)).crew.stage).toBe('Plan')
  expect(() => f.tool(planner, 'anvil_define_lanes', { lanes: [{ name: 'api', paths: ['server'], quotes: [] }, { name: 'ui', paths: ['server/routes'], quotes: [] }] })).toThrow(/overlap/)
  expect(() => f.tool(planner, 'anvil_define_lanes', { lanes: [{ name: 'api', paths: ['../x'], quotes: [] }] })).toThrow(/repository-relative/)
  f.tool(planner, 'anvil_define_lanes', { lanes: [
    { name: 'api', paths: ['server'], quotes: ['Add a /health endpoint'], summary: 'Return {ok:true}' },
    { name: 'ui', paths: ['web'], quotes: ['show it in the web footer'] }
  ] })
  await f.finish(planner)
  const lanes = await f.workers(task.id, 'lane')
  expect(lanes.map((worker) => worker.label)).toStrictEqual(['Lane: api', 'Lane: ui'])
  expect(lanes[0].assignment).toMatchObject({ scope: ['server'], quotes: ['Add a /health endpoint'], summary: 'Return {ok:true}' })
  expect(f.promptOf(lanes[0])).toContain('Other lanes, built at the same time by other agents: ui (web)')
  const names = lanes.map((worker) => worker.cwd!.split('-').at(-1)!)
  f.gitDelivery.commitResults.set(names[0], { headCommit: 'api-head', hasChanges: true, filesChanged: 1, additions: 4, deletions: 0 })
  f.gitDelivery.commitResults.set(names[1], { headCommit: 'ui-head', hasChanges: true, filesChanged: 2, additions: 6, deletions: 0 })
  f.gitDelivery.changed.set('ui-head', ['web/footer.tsx', 'server/cors.ts'])
  f.gitDelivery.conflicts.add(`anvil-tmp/${task.id}-${names[1]}`)
  for (const lane of lanes) await f.finish(lane)

  expect(f.gitDelivery.merges).toStrictEqual([`anvil-tmp/${task.id}-${names[0]}`, `anvil-tmp/${task.id}-${names[1]}`])
  const repair = (await f.workers(task.id, 'builder')).at(-1)!
  expect(repair.label).toBe('Merge repair: ui')
  expect(repair.cwd).toBe(task.cwd)
  expect(f.promptOf(repair)).toContain('conflicts in: shared.ts')
  expect(f.promptOf(repair)).toContain('# Role: merge repair')
  await f.finish(repair)
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('complete')
  expect(snapshot.items.find((item) => item.title.includes('changed outside their lane'))?.body).toBe('Lane: ui: server/cors.ts')
  expect(f.gitDelivery.workerBases.size).toBe(0)
})

test('lanes: one lane or no plan falls back to a single builder', async () => {
  const f = fixture()
  const task = await f.start('Rename a variable', { pattern: 'lanes', workflow: { roles: { orchestrator: [claude], lane: [codex] }, maxRounds: 1 } })
  const [planner] = await f.workers(task.id, 'orchestrator')
  f.tool(planner, 'anvil_define_lanes', { lanes: [{ name: 'all', paths: ['src'], quotes: [] }] })
  await f.finish(planner)
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew).toMatchObject({ pattern: 'single', stage: 'Build' })
  expect((await f.workers(task.id, 'builder'))).toHaveLength(1)
})

test('council: seats propose, jurors rank anonymous labelled proposals, the orchestrator synthesises and a builder implements', async () => {
  const f = fixture()
  const task = await f.start('Design the cache layer', { pattern: 'council', workflow: { roles: { orchestrator: [claude], seat: [codex, claude], juror: [claude, codex], builder: [codex] }, maxRounds: 1 } })
  const seats = await f.workers(task.id, 'seat')
  expect(seats.every((seat) => seat.cwd && seat.cwd !== task.cwd)).toBe(true)
  expect(() => f.tool(seats[0], 'anvil_cast_vote', { ranking: ['A'], rationale: 'x' })).toThrow()
  f.tool(seats[0], 'anvil_submit_proposal', { title: 'LRU in memory', body: 'As Codex (gpt-5.6-sol), I propose an LRU map.' })
  f.tool(seats[1], 'anvil_submit_proposal', { title: 'Redis', body: 'I am Claude. Use Redis with TTLs.' })
  for (const seat of seats) await f.finish(seat)

  const jurors = await f.workers(task.id, 'juror')
  expect((await f.snapshot(task.id)).crew.stage).toBe('Vote')
  const ballot = f.promptOf(jurors[0])
  expect(ballot).toMatch(/## Proposal A: /)
  expect(ballot).toMatch(/## Proposal B: /)
  expect(ballot).not.toMatch(/Codex|Claude|gpt-5\.6-sol/)
  expect(() => f.tool(jurors[0], 'anvil_cast_vote', { ranking: ['A'], rationale: 'x' })).toThrow(/missing B/)
  expect(() => f.tool(jurors[0], 'anvil_cast_vote', { ranking: ['A', 'C'], rationale: 'x' })).toThrow(/Unknown proposal C/)
  const proposals = (await f.snapshot(task.id)).results.filter((result) => result.kind === 'proposal')
  const redis = proposals.find((result) => (result.payload as { title: string }).title === 'Redis')!
  const redisLabel = (redis.payload as { label: string }).label
  const other = redisLabel === 'A' ? 'B' : 'A'
  f.tool(jurors[0], 'anvil_cast_vote', { ranking: [redisLabel, other], rationale: 'Shared across processes' })
  f.tool(jurors[1], 'anvil_cast_vote', { ranking: [redisLabel, other], rationale: 'Durable' })
  for (const juror of jurors) await f.finish(juror)

  const synthesis = (await f.workers(task.id, 'orchestrator')).at(-1)!
  expect((await f.snapshot(task.id)).crew.stage).toBe('Synthesis')
  expect(f.promptOf(synthesis)).toContain(`${redisLabel} 2`)
  f.tool(synthesis, 'anvil_submit_proposal', { title: 'Redis with an in-memory front', body: 'Use Redis; keep a small LRU in front.' })
  await f.finish(synthesis)
  const builder = (await f.workers(task.id, 'builder')).at(-1)!
  expect(builder.cwd).toBe(task.cwd)
  expect(f.promptOf(builder)).toContain('## Council plan')
  expect(f.promptOf(builder)).toContain('Use Redis; keep a small LRU in front.')
  await f.finish(builder)
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('complete')
  expect(snapshot.items.some((item) => item.title.startsWith('Council vote:') && item.body?.includes('Seat'))).toBe(true)
})

test('super team: council, then builder + verifier, then the required reviewers', async () => {
  const f = fixture()
  const task = await f.start('Build the billing page', { pattern: 'super-team', workflow: { roles: {
    orchestrator: [claude], seat: [codex, claude], juror: [claude], builder: [codex], verifier: [claude], reviewer: [{ ...claude, lens: 'security' }]
  }, maxRounds: 1 } })
  const seats = await f.workers(task.id, 'seat')
  seats.forEach((seat, index) => f.tool(seat, 'anvil_submit_proposal', { title: `Plan ${index}`, body: `Body ${index}` }))
  for (const seat of seats) await f.finish(seat)
  const [juror] = await f.workers(task.id, 'juror')
  f.tool(juror, 'anvil_cast_vote', { ranking: ['A', 'B'], rationale: 'A is simpler' })
  await f.finish(juror)
  const synthesis = (await f.workers(task.id, 'orchestrator')).at(-1)!
  await f.finish(synthesis)
  const builder = (await f.workers(task.id, 'builder')).at(-1)!
  expect(f.promptOf(builder)).toContain('## Council plan')
  await f.finish(builder, 'builder-session')
  const [verifier] = await f.workers(task.id, 'verifier')
  f.tool(verifier, 'anvil_submit_verdict', { verdict: 'pass', summary: 'Works' })
  await f.finish(verifier)
  const [reviewer] = await f.workers(task.id, 'reviewer')
  expect(reviewer.lens).toBe('security')
  f.tool(reviewer, 'anvil_submit_findings', { summary: 'Clean', findings: [] })
  await f.finish(reviewer)
  const snapshot = await f.snapshot(task.id)
  expect(snapshot.crew.status).toBe('complete')
  expect(snapshot.items.map((item) => item.title)).toEqual(expect.arrayContaining(['Verified in round 2', expect.stringMatching(/^Reviewed by Security: 0 high/)]))
})

test('local checkout: the builder works uncommitted in the project folder and verifiers inspect snapshots of it', async () => {
  const f = fixture()
  const task = await f.start('Add a toggle', { pattern: 'builder-verifier', workflow: { roles: { builder: [codex], verifier: [claude] }, maxRounds: 1 } }, 'local')
  expect(task).toMatchObject({ checkoutMode: 'local', cwd: f.root, deliveryStatus: 'unavailable', baseCommit: 'snapshot-0' })
  expect(task.branchName).toBeUndefined()
  const [builder] = await f.workers(task.id, 'builder')
  expect(builder.cwd).toBe(f.root)
  expect(f.promptOf(builder)).toContain('leave your changes uncommitted')
  expect(f.promptOf(builder)).not.toContain('commit finished work')

  f.gitDelivery.snapshots++
  await f.finish(builder, 'builder-session')
  const [first] = await f.workers(task.id, 'verifier')
  expect(first.cwd).not.toBe(f.root)
  expect(f.gitDelivery.inspections.get(first.cwd!)).toBe('snapshot-1')
  expect(f.promptOf(first)).toContain('Builder commit under review: snapshot-1')
  expect(f.promptOf(first)).toContain('git diff snapshot-0 snapshot-1')
  expect(f.store.getTask(task.id)).toMatchObject({ headCommit: 'snapshot-1', reviewPaths: ['src/local.ts'], filesChanged: 1 })
  f.tool(first, 'anvil_submit_verdict', { verdict: 'fail', summary: 'Not saved', findings: [{ severity: 'high', body: 'The toggle is never stored' }] })
  await f.finish(first)

  expect(f.promptOf(builder)).toContain('Leave your work uncommitted, then call anvil_report.')
  expect(f.promptOf(builder)).not.toContain('Commit your work')
  await f.finish(builder)
  const second = (await f.workers(task.id, 'verifier')).at(-1)!
  f.tool(second, 'anvil_submit_verdict', { verdict: 'pass', summary: 'Stored now' })
  await f.finish(second)

  expect((await f.snapshot(task.id)).crew.status).toBe('complete')
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable', reviewPaths: ['src/local.ts'], cwd: f.root })
  expect(f.gitDelivery.inspections.size).toBe(0)
  expect(f.gitDelivery.resets).toHaveLength(0)

  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Also add a label' })
  await f.tick()
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'running', deliveryStatus: 'unavailable' })
})

test('local checkout: best of N builds in worktrees from a snapshot and applies the winner to the project folder', async () => {
  const f = fixture({ checkCommand: 'npm test' })
  const task = await f.start('Speed up search', { pattern: 'best-of-n', workflow: { roles: { candidate: [codex, claude] }, maxRounds: 1 } }, 'local')
  const candidates = await f.workers(task.id, 'candidate')
  expect(candidates.every((worker) => worker.cwd !== f.root)).toBe(true)
  const names = candidates.map((worker) => worker.cwd!.split('-').at(-1)!)
  expect(names.map((name) => f.gitDelivery.workerBases.get(name))).toStrictEqual(['snapshot-0', 'snapshot-0'])
  f.gitDelivery.commitResults.set(names[0], { headCommit: 'big', hasChanges: true, filesChanged: 3, additions: 50, deletions: 2 })
  f.gitDelivery.commitResults.set(names[1], { headCommit: 'small', hasChanges: true, filesChanged: 1, additions: 8, deletions: 1 })
  for (const candidate of candidates) await f.finish(candidate)

  expect((await f.snapshot(task.id)).crew.status).toBe('complete')
  expect(f.gitDelivery.applied).toStrictEqual([['snapshot-0', 'small']])
  expect(f.gitDelivery.resets).toHaveLength(0)
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable', reviewPaths: ['src/local.ts'] })

  await f.registry.invoke('crews:pick', { taskId: task.id, workerId: candidates[0].id })
  expect(f.gitDelivery.applied.at(-1)).toStrictEqual(['small', 'big'])

  f.gitDelivery.localChanges = ['src/fixed.ts']
  await f.registry.invoke('tasks:steer', { taskId: task.id, message: 'Rename the helper' })
  await f.tick()
  const router = (await f.snapshot(task.id)).workers.find((worker) => worker.assignment.duty === 'route')!
  await f.crews.callTool({ taskId: task.id, workerId: router.id, role: 'orchestrator' }, 'anvil_route', { action: 'start_builder', pipeline: true, reason: 'A change.' })
  await f.finish(router)
  const followup = (await f.workers(task.id, 'builder')).at(-1)!
  f.gitDelivery.snapshots = 7
  await f.finish(followup)
  expect(f.store.getTask(task.id)).toMatchObject({ headCommit: 'snapshot-7', reviewPaths: ['src/fixed.ts'] })
  await f.registry.invoke('crews:pick', { taskId: task.id, workerId: candidates[1].id })
  expect(f.gitDelivery.applied.at(-1)).toStrictEqual(['snapshot-7', 'small'])
})

test('local checkout: lanes merge in a separate checkout, repair runs there, and the result lands uncommitted', async () => {
  const f = fixture()
  mkdirSync(join(f.root, 'web'))
  mkdirSync(join(f.root, 'server'))
  const task = await f.start('Add a /health endpoint and show it in the web footer', { pattern: 'lanes', workflow: { roles: { orchestrator: [claude], lane: [codex, claude], builder: [codex] }, maxRounds: 1 } }, 'local')
  const [planner] = await f.workers(task.id, 'orchestrator')
  f.tool(planner, 'anvil_define_lanes', { lanes: [{ name: 'api', paths: ['server'], quotes: [] }, { name: 'ui', paths: ['web'], quotes: [] }] })
  await f.finish(planner)
  const lanes = await f.workers(task.id, 'lane')
  const names = lanes.map((worker) => worker.cwd!.split('-').at(-1)!)
  f.gitDelivery.conflicts.add(`anvil-tmp/${task.id}-${names[1]}`)
  for (const lane of lanes) await f.finish(lane)

  expect(f.gitDelivery.mergeCheckouts).toStrictEqual(['merge', 'merge'])
  expect(f.gitDelivery.workerBases.get('merge')).toBe('snapshot-0')
  const repair = (await f.workers(task.id, 'builder')).at(-1)!
  expect(repair.label).toBe('Merge repair: ui')
  expect(repair.cwd).not.toBe(f.root)
  expect(repair.cwd).toContain(`${task.id}-merge`)
  expect(f.promptOf(repair)).toContain('# Role: merge repair')
  expect(f.gitDelivery.applied).toHaveLength(0)
  mkdirSync(repair.cwd!, { recursive: true })
  mkdirSync(join(f.root, 'node_modules'))
  const link = join(repair.cwd!, 'node_modules')
  symlinkSync(join(f.root, 'node_modules'), link, 'dir')
  const linked: boolean[] = []
  const conclude = f.gitDelivery.concludeTaskMerge.bind(f.gitDelivery)
  f.gitDelivery.concludeTaskMerge = async (...args) => {
    linked.push(lstatSync(link, { throwIfNoEntry: false }) !== undefined)
    return conclude(...args)
  }
  onTestCleanup(() => rmSync(repair.cwd!, { recursive: true, force: true }))
  await f.finish(repair)
  expect(linked).toStrictEqual([false])

  expect((await f.snapshot(task.id)).crew.status).toBe('complete')
  expect(f.gitDelivery.applied).toStrictEqual([['snapshot-0', 'head-merge']])
  expect(f.gitDelivery.workerBases.size).toBe(0)
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable', reviewPaths: ['src/local.ts'] })
})

test('local checkout: a crew needs a Git repository', async () => {
  const f = fixture()
  GitDeliveryManager.repository = false
  const task = await f.registry.invoke('tasks:start', { projectId: 'project', agentId: 'codex', prompt: 'x', checkoutMode: 'local', crew: { pattern: 'single', workflow: { roles: { builder: [codex] }, maxRounds: 1 } } }) as Task
  await f.tick()
  expect(f.store.getTask(task.id)).toMatchObject({ status: 'pending', deliveryStatus: 'failed', deliveryError: 'Crews need a Git repository' })
})


const CREW_BRIEF = '## Where the code is\n- `server/routes.ts`: `registerRoutes`'
const LANE_BRIEF = '## Lane map\n- `server/health.ts` is new; wire it in `registerRoutes`.'

test('briefs: a per-lane brief reaches only its lane, and lanes without one get the crew brief', async () => {
  const f = fixture()
  mkdirSync(join(f.root, 'web'))
  mkdirSync(join(f.root, 'server'))
  const task = await f.start('Add a /health endpoint and show it in the web footer', { pattern: 'lanes', workflow: { roles: { orchestrator: [claude], lane: [codex, claude], builder: [codex] }, maxRounds: 1 } }, undefined, { brief: CREW_BRIEF })
  const [planner] = await f.workers(task.id, 'orchestrator')
  expect(f.promptOf(planner)).toContain(CREW_BRIEF)
  f.tool(planner, 'anvil_define_lanes', { lanes: [
    { name: 'api', paths: ['server'], quotes: ['Add a /health endpoint'], summary: 'Return {ok:true}', brief: LANE_BRIEF },
    { name: 'ui', paths: ['web'], quotes: ['show it in the web footer'], summary: '' }
  ] })
  await f.finish(planner)
  const [api, ui] = await f.workers(task.id, 'lane')
  expect(api.assignment.brief).toBe(LANE_BRIEF)
  expect(ui.assignment.brief).toBe(CREW_BRIEF)
  expect(f.promptOf(api)).toContain(LANE_BRIEF)
  expect(f.promptOf(api)).not.toContain(CREW_BRIEF)
  expect(f.promptOf(ui)).toContain(CREW_BRIEF)
  expect(f.promptOf(ui)).not.toContain(LANE_BRIEF)
  const plan = (await f.snapshot(task.id)).results.find((result) => result.kind === 'lane_plan')
  expect(plan?.payload).toMatchObject({ lanes: [{ name: 'api', brief: LANE_BRIEF }, { name: 'ui' }] })
})

test('briefs: reviewers never see the crew brief that reached the builder', async () => {
  const f = fixture()
  const task = await f.start('Add a login form', { pattern: 'single', workflow: { roles: { builder: [codex], reviewer: [{ ...claude, lens: 'security' }] }, maxRounds: 1 } }, undefined, { brief: CREW_BRIEF })
  const [builder] = await f.workers(task.id, 'builder')
  expect(f.promptOf(builder)).toContain(CREW_BRIEF)
  await f.finish(builder, 'builder-session')
  const [reviewer] = await f.workers(task.id, 'reviewer')
  expect(reviewer.assignment.brief).toBeUndefined()
  expect(f.promptOf(reviewer)).not.toContain(CREW_BRIEF)
  expect(f.promptOf(reviewer)).not.toContain('Orchestrator brief')
})

test('briefs: council seats get the crew brief and jurors do not', async () => {
  const f = fixture()
  const task = await f.start('Design the cache layer', { pattern: 'council', workflow: { roles: { orchestrator: [claude], seat: [codex, claude], juror: [claude], builder: [codex] }, maxRounds: 1 } }, undefined, { brief: CREW_BRIEF })
  const seats = await f.workers(task.id, 'seat')
  for (const seat of seats) expect(f.promptOf(seat)).toContain(CREW_BRIEF)
  seats.forEach((seat, index) => f.tool(seat, 'anvil_submit_proposal', { title: `Plan ${index}`, body: 'Use an LRU.' }))
  for (const seat of seats) await f.finish(seat)
  const [juror] = await f.workers(task.id, 'juror')
  expect(juror.assignment.brief).toBeUndefined()
  expect(f.promptOf(juror)).not.toContain(CREW_BRIEF)
})
