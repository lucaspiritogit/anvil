import { testWorkspace } from './workspace-fixture'
import { onTestCleanup } from './test-cleanup'
import { expect, test, vi } from 'vitest'
import { once } from 'node:events'
import { AgentProcessManager, type ExitInfo } from '../apps/server/src/agents/process-manager'
import { PROJECT_TOOL_INSTRUCTION, SESSION_INSTRUCTION, planningPrompt } from '../apps/server/src/agents/task-prompts'
import type { AgentDefinition, TaskEvent } from '@anvil/protocol/types'

test('captures process output, cancels tasks and awaits shutdown', async () => {
  const agentProcesses = new AgentProcessManager()
  onTestCleanup(async () => {
    await agentProcesses.close()
    agentProcesses.removeAllListeners()
  })
  const events: TaskEvent[] = []
  agentProcesses.on('event', (event: TaskEvent) => events.push(event))
  const agent: AgentDefinition = {
    id: 'test', label: 'Test agent', description: 'Local output fixture',
    command: process.execPath,
    args: ['-e', `
      process.stdout.write('first')
      setTimeout(() => {
        process.stdout.write(' line\\n\\x1b[32msecond line\\x1b[0m\\ntrailing output')
        process.stderr.write('error line\\ntrailing error')
      }, 10)
    `]
  }
  try {
    const exited = once(agentProcesses, 'exit')
    agentProcesses.start({ workspace: testWorkspace(), taskId: 'output', agent, prompt: 'Capture output', cwd: process.cwd() })
    expect(agentProcesses.isRunning('output')).toBe(true)
    const [exit] = await exited as [ExitInfo]
    expect(exit).toStrictEqual({ taskId: 'output', code: 0, cancelled: false })
    expect(agentProcesses.isRunning('output')).toBe(false)
    expect(events.every((event) => event.taskId === 'output' && !('runId' in event))).toBeTruthy()
    expect(events.filter((event) => event.stream === 'stdout').map((event) => event.text)).toStrictEqual([
      'first line', 'second line', 'trailing output'
    ])
    expect(events.filter((event) => event.stream === 'stderr').map((event) => event.text)).toStrictEqual([
      'error line', 'trailing error'
    ])
    expect(events.filter((event) => event.stream === 'stdout').every((event) => event.category === 'message')).toBeTruthy()
    expect(events.filter((event) => event.stream === 'stderr').every((event) => event.category === 'error')).toBeTruthy()

    const cancelled = once(agentProcesses, 'exit')
    agentProcesses.start({
      workspace: testWorkspace(),
      taskId: 'cancelled', agent: { ...agent, args: ['-e', 'setInterval(() => {}, 1000)'] },
      prompt: 'Wait for cancellation', cwd: process.cwd()
    })
    expect(agentProcesses.cancel('cancelled')).toBe(true)
    const [cancelledExit] = await cancelled as [ExitInfo]
    expect(cancelledExit.taskId).toBe('cancelled')
    expect(cancelledExit.cancelled).toBe(true)
    expect(agentProcesses.isRunning('cancelled')).toBe(false)
    expect(events.some((event) => event.taskId === 'cancelled' && event.text === 'Task cancelled.')).toBeTruthy()

    for (const mode of ['unexpected', 'stop', 'shutdown'] as const) {
      const server = new AgentProcessManager({
        execute: async (input) => {
          if (mode !== 'unexpected') await new Promise<void>((resolve) => input.signal!.addEventListener('abort', () => resolve(), { once: true }))
          return { taskId: input.taskId, status: 'cancelled', output: '', changedFiles: [] }
        }
      })
      onTestCleanup(async () => {
        await server.close()
        server.removeAllListeners()
      })
      const exited = once(server, 'exit')
      server.start({ workspace: testWorkspace(), taskId: mode, agent: { ...agent, id: 'claude', executionProtocol: 'claude-code' }, prompt: 'Wait', cwd: process.cwd() })
      if (mode === 'stop') server.cancel(mode)
      if (mode === 'shutdown') await server.close()
      const [result] = await exited as [ExitInfo]
      expect(result.cancelled, 'Only an explicit Stop marks a server task cancelled').toBe(mode === 'stop')
      expect(result.code).not.toBe(0)
      await server.close()
    }

    const missing = once(agentProcesses, 'exit')
    agentProcesses.start({
      workspace: testWorkspace(),
      taskId: 'missing', agent: { ...agent, command: '/anvil-test-missing-agent' },
      prompt: 'Missing command', cwd: process.cwd()
    })
    const [missingExit] = await missing as [ExitInfo]
    expect(missingExit.taskId).toBe('missing')
    expect(missingExit.code).toBe(null)
    expect(missingExit.error!).toMatch(/not installed or not on PATH/)
    const readyToClose = new Promise<void>((resolve) => {
      agentProcesses.on('event', (event: TaskEvent) => { if (event.text === 'Ready to close') resolve() })
    })
    const shutdownExit = once(agentProcesses, 'exit')
    agentProcesses.start({
      workspace: testWorkspace(),
      taskId: 'shutdown', agent: { ...agent, args: ['-e', 'process.on("SIGTERM", () => {}); console.log("Ready to close"); setInterval(() => {}, 1000)'] },
      prompt: 'Wait for shutdown', cwd: process.cwd()
    })
    await readyToClose
    await agentProcesses.close()
    expect(((await shutdownExit) as [ExitInfo])[0].cancelled, 'App shutdown is an interruption, not a user cancellation').toBe(false)
    expect(agentProcesses.isRunning('shutdown')).toBe(false)
    expect(() => agentProcesses.start({ workspace: testWorkspace(), taskId: 'late', agent, prompt: 'Too late', cwd: process.cwd() })).toThrow(/shutting down/)

  } finally {
    await agentProcesses.close()
  }
}, 30_000)

test('captures immutable issue ownership for sequential CLI and server turns', async () => {
  const executor: import('../apps/server/src/agents/agent-executor').AgentExecutor = {
    async execute(input, emit) {
      await Promise.resolve()
      if (input.prompt === 'fail') throw new Error('transport failed')
      const output = new (await import('../apps/server/src/agents/codex-app-server-output')).CodexAppServerOutput(input, emit)
      output.item({ id: 'same-tool', type: 'commandExecution', command: 'pwd', status: 'inProgress' }, false)
      output.item({ id: 'same-tool', type: 'commandExecution', command: 'pwd', status: 'completed', aggregatedOutput: 'done', exitCode: 0 }, true)
      output.flush()
      return { taskId: input.taskId, status: 'succeeded', output: '', changedFiles: [] }
    }
  }
  const manager = new AgentProcessManager(executor)
  onTestCleanup(() => manager.close())
  const events: TaskEvent[] = []
  manager.on('event', event => events.push(event))
  for (const executionProtocol of [undefined, 'codex-app-server'] as const) {
    const agent: AgentDefinition = {
      id: 'test', label: 'Test', description: '', command: process.execPath,
      args: ['-e', 'process.stdout.write("message\\ntrailing"); process.stderr.write("error")'],
      executionProtocol
    }
    for (const issueId of ['first', 'second', undefined]) {
      const offset = events.length
      const options = { workspace: testWorkspace(), taskId: 'shared-task', issueId, agent, prompt: 'run', cwd: process.cwd() }
      const exited = once(manager, 'exit')
      manager.start(options)
      options.issueId = 'changed-after-start'
      await exited
      const turn = events.slice(offset)
      expect(turn.length).toBeGreaterThan(0)
      expect(turn.every(event => event.issueId === issueId)).toBe(true)
      if (executionProtocol) {
        const snapshots = turn.filter(event => event.category === 'tool_result')
        expect(snapshots.map(event => event.text)).toEqual(['', 'done'])
        expect(snapshots[0].id).toBe(snapshots[1].id)
        expect(events.slice(0, offset).some(event => event.id === snapshots[0].id)).toBe(false)
      }
    }
    const offset = events.length
    const exited = once(manager, 'exit')
    manager.start({ workspace: testWorkspace(), taskId: 'shared-task', issueId: 'failed-issue', agent: { ...agent, command: '/missing-anvil-agent' }, prompt: 'fail', cwd: process.cwd() })
    await exited
    expect(events.slice(offset).some(event => event.category === 'error')).toBe(true)
    expect(events.slice(offset).every(event => event.issueId === 'failed-issue')).toBe(true)
  }
})

test('passes images intact to native server adapters and rejects text-only executors', async () => {
  const images = [{ filename: 'image.png', mimeType: 'image/png' as const, bytes: new Uint8Array([0, 128, 255]) }]
  const received: import('../apps/server/src/agents/agent-executor').TaskInput[] = []
  const executor: import('../apps/server/src/agents/agent-executor').AgentExecutor = {
    execute: async (input) => {
      received.push(input)
      input.onStarted?.()
      return { taskId: input.taskId, status: 'succeeded', output: 'Done', changedFiles: [] }
    }
  }
  const manager = new AgentProcessManager(executor, () => executor)
  onTestCleanup(() => manager.close())
  const events: TaskEvent[] = []
  manager.on('event', (event) => events.push(event))
  const agent: AgentDefinition = { id: 'fixture', label: 'Fixture', description: '', command: process.execPath, args: [] }
  for (const executionProtocol of ['codex-app-server', 'claude-code'] as const) {
    const exit = once(manager, 'exit')
    manager.start({ workspace: testWorkspace(), taskId: executionProtocol, agent: { ...agent, executionProtocol }, prompt: 'Image task', images, cwd: process.cwd() })
    await exit
    expect(received.at(-1)?.images).toEqual(images)
    expect(received.at(-1)?.prompt).toBe('Image task')
    expect(manager.isRunning(executionProtocol)).toBe(false)
  }
  expect(() => manager.start({ workspace: testWorkspace(), taskId: 'unsupported', agent, prompt: 'Image task', images, cwd: process.cwd() })).toThrow(/does not support image attachments/)
  expect(() => manager.start({ workspace: testWorkspace(), taskId: 'text-only', agent: { ...agent, executionProtocol: 'antigravity-cli' }, prompt: 'Image task', images, cwd: process.cwd() })).toThrow(/image/i)
  expect(received).toHaveLength(2)
  expect(events).toHaveLength(0)
})

test('enables task tools for server turns and releases them after success, failure or cancellation', async () => {
  const active = new Set<string>()
  const received: import('../apps/server/src/agents/agent-executor').TaskInput[] = []
  const executor: import('../apps/server/src/agents/agent-executor').AgentExecutor = {
    async execute(input) {
      expect(active.has(input.taskId)).toBe(true)
      expect(input.mcpServers?.[0].headers.Authorization).toBe(input.taskId)
      expect(input.mcpServers?.[1]).toMatchObject({ name: 'anvil_browser', required: false })
      received.push(input)
      input.onStarted?.()
      if (input.prompt.startsWith('fail')) throw new Error('Transport failed')
      if (input.prompt.startsWith('cancel')) {
        await new Promise<void>((resolve) => input.signal!.addEventListener('abort', () => resolve(), { once: true }))
      }
      return { taskId: input.taskId, status: input.signal?.aborted ? 'cancelled' : 'succeeded', output: '', changedFiles: [] }
    }
  }
  const manager = new AgentProcessManager(executor, () => executor, undefined, async (taskId) => {
    active.add(taskId)
    return { mcpServers: [
      { name: 'anvil_issue_tracker', url: 'http://127.0.0.1:1234/mcp', headers: { Authorization: taskId }, required: true },
      { name: 'anvil_browser', url: 'http://127.0.0.1:2345/mcp', headers: { Authorization: taskId }, required: false }
    ], close: () => { active.delete(taskId) } }
  })
  onTestCleanup(() => manager.close())
  for (const executionProtocol of ['codex-app-server', 'claude-code'] as const) {
    for (const prompt of ['success', 'fail', 'cancel']) {
      const taskId = `${executionProtocol}-${prompt}`
      const exited = once(manager, 'exit')
      manager.start({ workspace: testWorkspace(), taskId, prompt, resumeFallbackPrompt: 'Recover', cwd: process.cwd(),
        agent: { id: 'test', label: 'Test', description: '', command: 'unused', args: [], executionProtocol },
        onStarted: () => { if (prompt === 'cancel') queueMicrotask(() => manager.cancel(taskId)) }
      })
      await exited
      expect(active.size).toBe(0)
      const input = received.pop()
      for (const message of [input?.prompt, input?.resumeFallbackPrompt]) {
        expect(message).toContain('Only when you make a user-visible UI change, attach screenshots')
        expect(message).toContain('browser_snapshot before acting')
        expect(message).toContain('browser_open')
        expect(message).toContain('browser_screenshot')
        expect(message).toContain('leave the page open with the preview running')
      }
    }
  }
})

test('omits browser guidance when the browser task tool is unavailable', async () => {
  const received: import('../apps/server/src/agents/agent-executor').TaskInput[] = []
  const executor: import('../apps/server/src/agents/agent-executor').AgentExecutor = {
    async execute(input) {
      received.push(input)
      return { taskId: input.taskId, status: 'succeeded', output: '', changedFiles: [] }
    }
  }
  const manager = new AgentProcessManager(executor, undefined, undefined, async (taskId) => ({
    mcpServers: [
      { name: 'anvil_issue_tracker', url: 'http://127.0.0.1:1234/mcp', headers: { Authorization: taskId }, required: true }
    ],
    close: () => {}
  }))
  onTestCleanup(() => manager.close())
  const exited = once(manager, 'exit')
  const prompt = planningPrompt('Headless task', { projectPath: process.cwd(), parentIssueId: 'parent' })
  manager.start({
    workspace: testWorkspace(), taskId: 'headless', prompt, cwd: process.cwd(),
    agent: { id: 'test', label: 'Test', description: '', command: 'unused', args: [], executionProtocol: 'codex-app-server' }
  })
  await exited
  expect(received[0]?.prompt).toContain(prompt)
  expect(received[0]?.prompt).toContain('Markdown images with absolute file paths')
  expect(received[0]?.prompt).toContain('Use anvil_issue_tracker tools.')
  expect(received[0]?.prompt).not.toContain('anvil_browser')
  expect(received[0]?.mcpServers?.map((server) => server.name)).toEqual(['anvil_issue_tracker'])
})

test('adds the session guidance only to session turns that have the project tools', async () => {
  const received: import('../apps/server/src/agents/agent-executor').TaskInput[] = []
  const executor: import('../apps/server/src/agents/agent-executor').AgentExecutor = {
    async execute(input) {
      received.push(input)
      return { taskId: input.taskId, status: 'succeeded', output: '', changedFiles: [] }
    }
  }
  const tool = (name: string) => ({ name, url: 'http://127.0.0.1:1234/mcp', headers: { Authorization: name }, required: false })
  const manager = new AgentProcessManager(executor, undefined, undefined, async (taskId) => ({
    mcpServers: taskId === 'session-without-projects' ? [tool('anvil_ports')] : [tool('anvil_projects')],
    ...(taskId.startsWith('session') ? { session: true } : {}),
    close: () => {}
  }))
  onTestCleanup(() => manager.close())
  for (const taskId of ['session', 'task', 'session-without-projects', 'session-resumed']) {
    const exited = once(manager, 'exit')
    manager.start({
      workspace: testWorkspace(), taskId, ...(taskId === 'session-resumed' ? { resumeSessionId: 'lead' } : {}), prompt: 'Plan the release', resumeFallbackPrompt: 'Recover the plan', cwd: process.cwd(),
      agent: { id: 'test', label: 'Test', description: '', command: 'unused', args: [], executionProtocol: 'codex-app-server' }
    })
    await exited
  }
  const [session, task, withoutProjects, resumed] = received
  expect(resumed.prompt).not.toContain(SESSION_INSTRUCTION)
  expect(resumed.prompt).toContain('Only the user can approve')
  expect(resumed.resumeFallbackPrompt).toContain(SESSION_INSTRUCTION)
  for (const message of [session?.prompt, session?.resumeFallbackPrompt]) {
    expect(message).toContain(PROJECT_TOOL_INSTRUCTION)
    expect(message).toContain(SESSION_INSTRUCTION)
  }
  expect(session?.prompt.startsWith('Plan the release\n')).toBe(true)
  expect(task?.prompt).toContain(PROJECT_TOOL_INSTRUCTION)
  expect(task?.prompt).not.toContain(SESSION_INSTRUCTION)
  expect(task?.resumeFallbackPrompt).not.toContain(SESSION_INSTRUCTION)
  expect(withoutProjects?.prompt).not.toContain(SESSION_INSTRUCTION)
})

test('routes live steering to running Claude turns and rejects it once the turn ends', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join, resolve } = await import('node:path')
  const { ClaudeCodeClient } = await import('../apps/server/src/agents/claude-code')
  const { getAgent } = await import('../apps/server/src/agents/registry')
  const directory = await mkdtemp(join(tmpdir(), 'anvil-claude-steer-'))
  onTestCleanup(() => rm(directory, { recursive: true, force: true }))
  const manager = new AgentProcessManager(undefined, (_agentId, workspace) => new ClaudeCodeClient({ workspace, command: process.execPath,
    args: [resolve('tests/fixtures/claude-code.cjs'), 'steer', join(directory, 'transcript.jsonl')], requestTimeoutMs: 1000 }))
  onTestCleanup(() => manager.close())
  const events: TaskEvent[] = []
  let sessionId = ''
  manager.on('event', (event: TaskEvent) => events.push(event))
  manager.on('session', (event: { sessionId: string }) => { sessionId = event.sessionId })
  const agent = getAgent('claude')!
  expect(agent.supportsSteering).toBe(true)
  const exited = once(manager, 'exit')
  await manager.startResumed({ workspace: testWorkspace(), taskId: 'claude-steer', agent, prompt: 'Implement it', cwd: directory })
  await manager.steer({ taskId: 'claude-steer', sessionId, message: 'Prefer small commits' })
  const [exit] = await exited as [ExitInfo]
  expect(exit.code).toBe(0)
  expect(events.some((event) => event.text.includes('Steered Prefer small commits'))).toBe(true)
  await expect(manager.steer({ taskId: 'claude-steer', sessionId, message: 'Too late' })).rejects.toThrow(/no active agent turn/)
})

test('a task waits only while every running session waits, and ending the wait finishes them', async () => {
  const finishers = new Map<string, () => void>()
  const report = new Map<string, (jobs: string[]) => void>()
  const manager = new AgentProcessManager({
    execute: async (input, onEvent) => {
      input.onStarted?.()
      report.set(input.taskId, (jobs) => onEvent({ type: 'waiting', taskId: input.taskId, jobs }))
      await new Promise<void>((resolve) => { finishers.set(input.taskId, resolve) })
      return { taskId: input.taskId, status: 'succeeded', output: '', changedFiles: [] }
    },
    finishWaiting: (key) => { finishers.get(key)?.(); return true }
  })
  onTestCleanup(async () => {
    for (const finish of finishers.values()) finish()
    await manager.close()
    manager.removeAllListeners()
  })
  const agent: AgentDefinition = { id: 'claude', label: 'Claude', description: '', command: 'claude', args: [], executionProtocol: 'claude-code', supportsSteering: true }
  const waits: string[][] = []
  manager.on('waiting', ({ jobs }: { jobs: string[] }) => { waits.push(jobs) })
  const start = (workerId: string) => manager.start({ workspace: testWorkspace(), taskId: 'crew', workerId, agent, prompt: workerId, cwd: process.cwd() })
  start('one')
  start('two')
  await vi.waitFor(() => expect(report.size).toBe(2))
  report.get('crew:one')!(['npx vite'])
  expect(waits).toEqual([])
  expect(manager.finishWaiting('crew')).toBe(false)
  report.get('crew:two')!(['./deploy.sh'])
  expect(waits).toEqual([['npx vite', './deploy.sh']])
  const exits: string[] = []
  manager.on('worker-exit', (info: ExitInfo) => { exits.push(info.workerId!) })
  expect(manager.finishWaiting('crew')).toBe(true)
  await vi.waitFor(() => expect(exits.sort()).toEqual(['one', 'two']))
  expect(waits.at(-1)).toEqual([])
  expect(manager.finishWaiting('crew')).toBe(false)
})

test('runs crew worker sessions side by side inside one task', async () => {
  const inputs: { taskId: string; prompt: string }[] = []
  const steered: { taskId: string; message: string }[] = []
  const executor = {
    execute: async (input: any, onEvent: (event: any) => void) => {
      inputs.push({ taskId: input.taskId, prompt: input.prompt })
      input.onStarted?.()
      onEvent({ type: 'session', taskId: input.taskId, sessionId: `session-${input.prompt}` })
      onEvent({ type: 'output', event: { id: `out-${input.prompt}`, taskId: input.taskId, ts: 0, stream: 'stdout', kind: 'output', category: 'message', text: input.prompt } })
      onEvent({ type: 'usage', taskId: input.taskId, usage: { inputTokens: 1, outputTokens: 2, cachedTokens: 0, totalTokens: 3, costUsd: 0.01 } })
      await new Promise<void>((resolve) => input.signal!.addEventListener('abort', () => resolve(), { once: true }))
      return { taskId: input.taskId, status: 'cancelled' as const, output: '', changedFiles: [] }
    },
    steer: async (input: any) => { steered.push({ taskId: input.taskId, message: input.message }) }
  }
  const manager = new AgentProcessManager(executor)
  onTestCleanup(async () => {
    await manager.close()
    manager.removeAllListeners()
  })
  const agent: AgentDefinition = { id: 'claude', label: 'Claude', description: '', command: 'claude', args: [], executionProtocol: 'claude-code', supportsSteering: true }
  const events: TaskEvent[] = []
  const sessions: unknown[] = []
  const usage: unknown[] = []
  const workerExits: ExitInfo[] = []
  const taskExits: ExitInfo[] = []
  manager.on('event', (event: TaskEvent) => events.push(event))
  manager.on('worker-session', (info) => sessions.push(info))
  manager.on('worker-usage', (info) => usage.push(info))
  manager.on('session', () => { throw new Error('Worker sessions must not update the task session') })
  manager.on('worker-exit', (info: ExitInfo) => workerExits.push(info))
  manager.on('exit', (info: ExitInfo) => taskExits.push(info))

  manager.start({ workspace: testWorkspace(), taskId: 'crew', workerId: 'builder', agent, prompt: 'build', cwd: process.cwd(), issueTracker: false })
  manager.start({ workspace: testWorkspace(), taskId: 'crew', workerId: 'verifier', agent, prompt: 'verify', cwd: process.cwd(), issueTracker: false })
  expect(() => manager.start({ workspace: testWorkspace(), taskId: 'crew', workerId: 'builder', agent, prompt: 'again', cwd: process.cwd() })).toThrow('This worker is already running')
  await new Promise((resolve) => setImmediate(resolve))

  expect(manager.isRunning('crew')).toBe(false)
  expect(manager.isRunning('crew', 'builder')).toBe(true)
  expect(manager.runningWorkers('crew').sort()).toStrictEqual(['builder', 'verifier'])
  expect(manager.isTaskActive('crew')).toBe(true)
  expect(inputs.map((input) => input.taskId).sort()).toStrictEqual(['crew:builder', 'crew:verifier'])
  expect(events.map((event) => [event.taskId, event.workerId, event.text]).sort()).toStrictEqual([['crew', 'builder', 'build'], ['crew', 'verifier', 'verify']])
  expect(sessions).toContainEqual({ taskId: 'crew', workerId: 'builder', sessionId: 'session-build' })
  expect(usage).toContainEqual(expect.objectContaining({ taskId: 'crew', workerId: 'verifier', totalTokens: 3 }))

  await manager.steer({ taskId: 'crew', workerId: 'verifier', sessionId: 'session-verify', message: 'look again' })
  expect(steered).toStrictEqual([{ taskId: 'crew:verifier', message: 'look again' }])

  expect(manager.cancel('crew', 'verifier')).toBe(true)
  await vi.waitFor(() => expect(workerExits).toHaveLength(1))
  expect(workerExits[0]).toMatchObject({ taskId: 'crew', workerId: 'verifier', cancelled: true })
  expect(manager.runningWorkers('crew')).toStrictEqual(['builder'])

  expect(manager.cancel('crew')).toBe(true)
  await vi.waitFor(() => expect(workerExits).toHaveLength(2))
  expect(workerExits[1]).toMatchObject({ taskId: 'crew', workerId: 'builder', cancelled: true })
  expect(taskExits).toStrictEqual([])
  expect(manager.isTaskActive('crew')).toBe(false)
})

test('reports a turn whose startup throws synchronously as a failed start', () => {
  const manager = new AgentProcessManager(undefined, () => { throw new Error('no executor') })
  onTestCleanup(() => manager.close())
  const lifecycle: [string, unknown][] = []
  manager.on('turn-start', (info) => lifecycle.push(['turn-start', info]))
  manager.on('turn-start-failed', (info) => lifecycle.push(['turn-start-failed', info]))
  const agent: AgentDefinition = { id: 'custom', label: 'Custom', description: '', command: process.execPath, args: [], executionProtocol: 'claude-code' }
  expect(() => manager.start({ workspace: testWorkspace(), taskId: 'sync-throw', agent, prompt: 'run', cwd: process.cwd() })).toThrow('no executor')
  expect(lifecycle).toEqual([
    ['turn-start', { taskId: 'sync-throw', agentId: 'custom' }],
    ['turn-start-failed', { taskId: 'sync-throw', error: 'no executor' }]
  ])
})

test('accounts once for metadata even when the executor reports both streaming and final usage', async () => {
  const usage = { inputTokens: 50, cachedTokens: 25, outputTokens: 5, totalTokens: 55, costUsd: null }
  const manager = new AgentProcessManager({
    async execute(input, emit) {
      emit({ type: 'usage', taskId: input.taskId, usage })
      return { taskId: input.taskId, status: 'succeeded', output: 'Receipt update', changedFiles: [], usage }
    }
  })
  onTestCleanup(() => manager.close())
  const recorded = vi.fn()
  manager.on('metadata-usage', recorded)
  await manager.generateText({
    usageTaskId: 'owner', workspace: testWorkspace(), prompt: 'Name this', cwd: process.cwd(), model: 'test-model',
    agent: { id: 'test', label: 'Test', description: '', command: 'unused', args: [], executionProtocol: 'codex-app-server' }
  })
  expect(recorded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId: 'owner', model: 'test-model', ...usage }))
})
