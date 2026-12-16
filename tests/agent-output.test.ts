import { testWorkspace } from './workspace-fixture'
import { onTestCleanup } from './test-cleanup'
import { expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../apps/server/src/store'
import { EventEmitter } from 'node:events'
import { registerTaskEvents } from '../apps/server/src/tasks/events'
import type { TaskContext } from '../apps/server/src/tasks/context'
import type { TaskEvent as OutputEvent } from '@anvil/protocol/types'
import { CodexAppServerOutput } from '../apps/server/src/agents/codex-app-server-output'
import { AcpOutput } from '../apps/server/src/agents/acp-output'
import type { AgentExecutor, TaskEvent, TaskInput } from '../apps/server/src/agents/agent-executor'
import { ClaudeCodeOutput } from '../apps/server/src/agents/claude-code-output'
import { AgentProcessManager } from '../apps/server/src/agents/process-manager'
import { TaskMediaStorage } from '../apps/server/src/task-media-storage'
import { imageFixture } from './image-fixtures'

test('reconciles tool and text snapshots and persists row identity', () => {
  const input: TaskInput = { workspace: testWorkspace(), taskId: 'output-test', issueId: 'first-issue', prompt: 'hello', cwd: '/tmp' }
  const events: TaskEvent[] = []
  const record = (event: TaskEvent): void => { events.push(event) }
  const rows = () => [...new Map(events.flatMap((event) => event.type === 'output' ? [[event.event.id, event.event] as const] : [])).values()]

  const codex = new CodexAppServerOutput(input, record)
  onTestCleanup(() => codex.flush())
  codex.item({ id: 'shell', type: 'commandExecution', command: 'pwd && ls', status: 'inProgress' }, false)
  codex.notification('item/commandExecution/outputDelta', { itemId: 'shell', delta: '/tmp\nfirst.ts\nsec' })
  codex.notification('item/commandExecution/outputDelta', { itemId: 'shell', delta: 'ond.ts\n' })
  codex.item({ id: 'shell', type: 'commandExecution', command: 'pwd && ls', status: 'completed', aggregatedOutput: '/tmp\nfirst.ts\nsecond.ts\n', exitCode: 0 }, true)
  expect(rows().filter((event) => event.category === 'tool_use').map((event) => event.text)).toStrictEqual(['Shell\npwd && ls'])
  expect(rows().filter((event) => event.category === 'tool_result').length, 'One result row per call, not per output line').toBe(1)
  expect(rows().find((event) => event.category === 'tool_result')?.text).toBe('/tmp\nfirst.ts\nsecond.ts\n')
  expect(codex.output, 'Tool output never becomes assistant output').toBe('')

  // ACP patches replace prior fields, including explicit nulls, and completed content is a snapshot.
  events.length = 0
  const acp = new AcpOutput(input, record)
  onTestCleanup(() => acp.flush())
  acp.update({ sessionUpdate: 'tool_call', toolCallId: 'shell', title: 'Run command', kind: 'execute', status: 'pending' })
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'shell', title: 'List files', rawInput: { command: 'pwd && ls' }, status: 'in_progress', content: [{ type: 'content', content: { type: 'text', text: '/tmp\nfirst.ts' } }] })
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '/tmp\nfirst.ts\nsecond.ts\n' } }] })
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed' })
  expect(rows().filter((event) => event.category === 'tool_use').map((event) => event.text)).toStrictEqual(['List files\npwd && ls'])
  expect(rows().filter((event) => event.category === 'tool_result').length).toBe(1)
  expect(rows().find((event) => event.category === 'tool_result')?.text).toBe('/tmp\nfirst.ts\nsecond.ts\n')
  expect(acp.output).toBe('')

  // Interleaved calls stay separate; authoritative snapshots replace rather than concatenate.
  events.length = 0
  input.issueId = 'second-issue'
  const parallel = new CodexAppServerOutput(input, record)
  onTestCleanup(() => parallel.flush())
  for (const id of ['first', 'second']) parallel.item({ id, type: 'commandExecution', command: id }, false)
  parallel.notification('item/commandExecution/outputDelta', { itemId: 'first', delta: 'draft\n' })
  parallel.notification('item/commandExecution/outputDelta', { itemId: 'second', delta: 'other\n' })
  parallel.item({ id: 'first', type: 'commandExecution', command: 'first', aggregatedOutput: 'final\n', status: 'completed', exitCode: 1 }, true)
  parallel.item({ id: 'second', type: 'commandExecution', command: 'second', status: 'completed' }, true)
  parallel.notification('item/commandExecution/outputDelta', { itemId: 'first', delta: 'late duplicate' })
  expect(rows().map((event) => [event.category, event.text]), 'Results stay beside their own call even when output is interleaved').toStrictEqual([
    ['tool_use', 'Shell\nfirst'], ['error', 'final\n'],
    ['tool_use', 'Shell\nsecond'], ['tool_result', 'other\n']
  ])
  const firstIds = rows().map((event) => event.id)
  new CodexAppServerOutput(input, record).item({ id: 'first', type: 'commandExecution', command: 'another execution' }, false)
  expect(!firstIds.includes(rows().at(-1)!.id), 'Protocol IDs are scoped to an execution').toBeTruthy()

  const mcp = new CodexAppServerOutput(input, record)
  onTestCleanup(() => mcp.flush())
  mcp.item({ id: 'mcp', type: 'mcpToolCall', server: 'docs', tool: 'search', arguments: { query: 'ACP' }, result: { query: 'ACP', matches: ['tool calls'] }, status: 'completed' }, true)
  expect(rows().at(-2)?.text).toBe('docs/search\nACP')
  expect(rows().at(-1)?.text, 'Results retain every field').toBe('{"query":"ACP","matches":["tool calls"]}')

  acp.update({ sessionUpdate: 'tool_call', toolCallId: 'named', name: 'bash', title: 'Run tests', kind: 'execute', rawInput: { command: 'npm test' }, status: 'in_progress' })
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'named', name: null, status: 'failed', rawOutput: { message: 'failed', details: 'assertion' } })
  expect(rows().at(-2)?.text).toBe('bash\nnpm test')
  expect(rows().at(-1)?.category).toBe('error')
  expect(rows().at(-1)?.text).toBe('{"message":"failed","details":"assertion"}')
  expect(rows().slice(-2).every(event => event.issueId === 'first-issue'), 'Late tool updates retain their producing turn despite input mutation').toBe(true)
  expect(rows().slice(0, 4).every(event => event.issueId === 'second-issue')).toBe(true)
  const rowCount = rows().length
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'named', status: 'failed', rawOutput: { message: 'failed', details: 'assertion' } })
  expect(rows().length).toBe(rowCount)

  // Partial text snapshots also persist in place rather than duplicating rows.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const message = new AcpOutput(input, record)
    onTestCleanup(() => message.flush())
    const thought = new CodexAppServerOutput(input, record)
    onTestCleanup(() => thought.flush())
    message.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial message' } })
    thought.notification('item/reasoning/textDelta', { itemId: 'thought', delta: 'Partial thinking' })
    vi.advanceTimersByTime(250)
    const partialIds = rows().slice(-2).map(row => row.id)
    message.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' completed\n' } })
    thought.item({ id: 'thought', type: 'reasoning', content: ['Partial thinking completed'] }, true)
    message.flush()
    expect(rows().slice(-2).map(row => row.id)).toStrictEqual(partialIds)
    expect(rows().slice(-2).map(row => row.text)).toStrictEqual(['Partial message completed\n', 'Partial thinking completed'])
    thought.flush()
  } finally {
    vi.useRealTimers()
  }

  // Both protocols persist snapshots in place, including success-to-error transitions.
  const directory = mkdtempSync(join(tmpdir(), 'anvil-output-'))
  const options = { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') }
  let store: Store | undefined
  try {
    const database = join(directory, 'config.json')
    store = new Store(database, options)
    store.addProject({ id: 'project', name: 'Test', path: directory, createdAt: 0, monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
    store.addTask({
      id: input.taskId, projectId: 'project', title: 'Output', prompt: input.prompt, cwd: directory,
      agentId: 'codex', agentLabel: 'Codex', status: 'succeeded', deliveryStatus: 'no_changes', startedAt: 0,
      inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
      filesChanged: 0, additions: 0, deletions: 0
    })
    const agentProcesses = new EventEmitter() as TaskContext['agentProcesses']
    const live: OutputEvent[] = []
    registerTaskEvents({ store, agentProcesses, send: (channel, event) => {
      if (channel === 'task:event') live.push(event as OutputEvent)
    } })
    for (const event of events) if (event.type === 'output') agentProcesses.emit('event', event.event)
    expect(live.map(({ sequence: _sequence, ...event }) => event)).toStrictEqual(events.flatMap(event => event.type === 'output' ? [event.event] : []))
    for (const event of live) {
      expect(event.sequence).toBeGreaterThan(0)
      expect(event.sequence).toBe(live.find((row) => row.id === event.id)!.sequence)
    }
    expect(store.readEvents(input.taskId)).toStrictEqual(rows())
    store.close()
    store = new Store(database, options)
    expect(store.readEvents(input.taskId), 'Restart preserves row order, IDs, and final content').toStrictEqual(rows())
    store.saveTaskExecution({ taskId: input.taskId, projectPath: directory, parentIssueId: 'parent', phase: 'working', issueIds: ['second-issue'], currentIssueId: 'second-issue', error: null })
    // Register against the reopened store. Task delivery never inherits the active issue.
    const reopened = registerTaskEvents({ store, agentProcesses: new EventEmitter() as TaskContext['agentProcesses'], send: () => {} })
    reopened.recordSystemEvent(input.taskId, 'Final task diff')
    expect(store.readEvents(input.taskId).at(-1)).toMatchObject({ kind: 'delivery', issueId: undefined })
  } finally {
    store?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('stores tool result images as media across Claude, ACP, Codex and crew workers', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'anvil-output-media-'))
  onTestCleanup(() => rmSync(directory, { recursive: true, force: true }))
  const storage = new TaskMediaStorage(directory)
  const png = imageFixture()
  const jpeg = imageFixture('sample.jpeg')
  const base64 = png.toString('base64')
  const corrupt = Buffer.from(png.subarray(0, 20)).toString('base64')
  const saves: string[] = []
  const input: TaskInput = {
    workspace: testWorkspace(), taskId: 'media-test', prompt: 'hello', cwd: '/tmp',
    saveMedia: (media) => {
      saves.push(media.source)
      return storage.save('media-test', media)
    }
  }
  const events: TaskEvent[] = []
  const record = (event: TaskEvent): void => { events.push(event) }
  const rows = () => [...new Map(events.flatMap((event) => event.type === 'output' ? [[event.event.id, event.event] as const] : [])).values()]
  const result = () => rows().filter((event) => event.category === 'tool_result' || event.category === 'error').at(-1)!
  const reference = { mimeType: 'image/png', bytes: png.byteLength, width: expect.any(Number), height: expect.any(Number) }

  const claude = new ClaudeCodeOutput(input, record)
  const use = { type: 'assistant', uuid: 'use', message: { id: 'message', content: [{ type: 'tool_use', id: 'shot', name: 'mcp__anvil_browser__browser_screenshot', input: {} }] } }
  const imageResult = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'shot', content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64 } }
  ] }] } }
  claude.message(use)
  claude.message(imageResult)
  expect(result().text).toBe('1 image')
  expect(result().media).toStrictEqual([{ ...reference, id: expect.stringMatching(/^[a-f0-9]{64}$/), source: 'browser_screenshot' }])
  expect(storage.read('media-test', result().media![0].id)).toMatchObject({ mimeType: 'image/png' })
  const claudeId = result().id
  const emitted = events.length
  claude.message(imageResult)
  expect(events.length, 'Repeated snapshots neither re-save nor re-publish').toBe(emitted)
  expect(saves).toStrictEqual(['browser_screenshot'])

  claude.message({ type: 'assistant', uuid: 'mixed-use', message: { id: 'mixed-message', content: [{ type: 'tool_use', id: 'mixed', name: 'Read', input: { file_path: '/tmp/a.png' } }] } })
  claude.message({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'mixed', content: [
    { type: 'text', text: 'Two captures' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64 } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: corrupt } },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } }
  ] }] } })
  expect(result().id).not.toBe(claudeId)
  expect(result().category, 'A corrupt image never fails the result').toBe('tool_result')
  expect(result().text).toBe('Two captures\nSkipped image: Invalid or truncated image header')
  expect(result().media?.map((media) => [media.mimeType, media.source])).toStrictEqual([['image/png', 'Read'], ['image/jpeg', 'Read']])

  const oversized = new ClaudeCodeOutput({ ...input, saveMedia: (media) => new TaskMediaStorage(directory, { perImageBytes: 16, count: 5, totalBytes: 1024, pixels: 1_000_000 }).save('media-test', media) }, record)
  oversized.message(use)
  oversized.message(imageResult)
  expect(result().media).toBeUndefined()
  expect(result().text).toBe('Skipped image: Task media must be nonempty and at most 16 bytes')
  const unavailable = new ClaudeCodeOutput({ ...input, saveMedia: undefined }, record)
  unavailable.message(use)
  unavailable.message(imageResult)
  expect(result().text).toBe('Skipped image: Task media storage is unavailable')

  const acp = new AcpOutput(input, record)
  onTestCleanup(() => acp.flush())
  const acpContent = [{ type: 'content' as const, content: { type: 'image' as const, mimeType: 'image/png', data: base64 } }]
  acp.update({ sessionUpdate: 'tool_call', toolCallId: 'shot', title: 'design_reference', kind: 'read', status: 'in_progress' })
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'shot', status: 'in_progress', content: acpContent })
  const acpId = result().id
  expect(result().media).toStrictEqual([{ ...reference, id: expect.any(String), source: 'design_reference' }])
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'shot', status: 'completed', content: [...acpContent, { type: 'content', content: { type: 'image', mimeType: 'image/png', data: corrupt } }] })
  acp.update({ sessionUpdate: 'tool_call_update', toolCallId: 'shot', status: 'completed' })
  expect(result().id, 'Snapshots keep one result row').toBe(acpId)
  expect(result().text).toBe('1 image\nSkipped image: Invalid or truncated image header')
  expect(result().media).toHaveLength(1)
  expect(saves.filter((source) => source === 'design_reference')).toHaveLength(2)

  const codex = new CodexAppServerOutput(input, record)
  onTestCleanup(() => codex.flush())
  const item = { id: 'mcp', type: 'mcpToolCall', server: 'anvil_browser', tool: 'browser_screenshot', arguments: {}, status: 'completed', result: { content: [
    { type: 'text', text: 'Captured' }, { type: 'image', mimeType: 'image/png', data: base64 }, { type: 'image', mimeType: 'image/png', data: corrupt }
  ], structuredContent: null } }
  codex.item({ ...item, status: 'inProgress', result: null }, false)
  const codexId = result().id
  codex.item(item, true)
  codex.item(item, true)
  expect(result().id).toBe(codexId)
  expect(result().text).toBe('Captured\nSkipped image: Invalid or truncated image header')
  expect(result().media).toStrictEqual([{ ...reference, id: expect.any(String), source: 'browser_screenshot' }])

  expect(JSON.stringify(events), 'Image bytes never reach event text').not.toContain(base64.slice(0, 64))

  const executor: AgentExecutor = {
    async execute(turn, onEvent) {
      const worker = new ClaudeCodeOutput(turn, onEvent)
      worker.message(use)
      worker.message(imageResult)
      return { taskId: turn.taskId, status: 'succeeded', output: '', changedFiles: [] }
    }
  }
  const manager = new AgentProcessManager(undefined, () => executor, undefined, undefined, (taskId, media) => storage.save(taskId, media))
  onTestCleanup(() => manager.close())
  const workerEvents: OutputEvent[] = []
  manager.on('event', (event: OutputEvent) => { workerEvents.push(event) })
  const exited = new Promise((resolve) => manager.once('worker-exit', resolve))
  manager.start({
    workspace: testWorkspace(), taskId: 'crew-media', workerId: 'builder', prompt: 'build', cwd: process.cwd(), issueTracker: false,
    agent: { id: 'claude', label: 'Claude', description: '', command: 'claude', args: [], executionProtocol: 'claude-code' }
  })
  await exited
  const workerResult = workerEvents.filter((event) => event.category === 'tool_result').at(-1)!
  expect(workerResult).toMatchObject({ taskId: 'crew-media', workerId: 'builder', text: '1 image' })
  expect(workerResult.media).toHaveLength(1)
  expect(storage.read('crew-media', workerResult.media![0].id), 'Worker media is stored under the owning task').toMatchObject({ mimeType: 'image/png' })
})

test('Claude streams live token usage per turn until the authoritative result replaces it', () => {
  const input: TaskInput = { workspace: testWorkspace(), taskId: 'live-usage', issueId: 'issue', prompt: 'hello', cwd: '/tmp' }
  const usages: Array<{ totalTokens: number; outputTokens: number; costUsd: number | null }> = []
  const claude = new ClaudeCodeOutput(input, (event) => { if (event.type === 'usage') usages.push(event.usage) })
  onTestCleanup(() => claude.flush())
  claude.setUsageBaseline({ opus: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0 } })
  claude.message({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 100 } } } })
  claude.message({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 40 } } })
  claude.message({ type: 'assistant', uuid: 'a1', message: { id: 'm1', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 10, output_tokens: 40, cache_read_input_tokens: 100 } } })
  claude.message({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm2', usage: { input_tokens: 5, output_tokens: 2 } } } })
  expect(usages.map((usage) => usage.totalTokens)).toStrictEqual([111, 150, 157])
  expect(usages.every((usage) => usage.costUsd === null)).toBe(true)
  claude.message({ type: 'result', modelUsage: { opus: { inputTokens: 20, outputTokens: 50, cacheReadInputTokens: 100, cacheCreationInputTokens: 0, costUSD: 0.25 } } })
  expect(usages.at(-1)).toMatchObject({ totalTokens: 170, costUsd: 0.25 })
  const count = usages.length
  claude.message({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm3', usage: { input_tokens: 99 } } } })
  expect(usages.length).toBe(count)
})
