import { expect, test, vi } from 'vitest'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CONTEXT_COMPACTED } from '@anvil/protocol/task-context'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentAccountTarget } from '@anvil/protocol/types'
import type { TaskEvent, TaskInput } from '../apps/server/src/agents/agent-executor'
import { listOpenRouterModels, openRouterDirectory } from '../apps/server/src/agents/openrouter'
import { OpenRouterClient, missingOpenRouterSession } from '../apps/server/src/agents/openrouter-client'
import { WorkspaceAccounts } from '../apps/server/src/agents/workspace-accounts'
import { validateIpcRequest } from '../apps/server/src/handlers/validation'
import { onTestCleanup } from './test-cleanup'
import { testWorkspace } from './workspace-fixture'

const KEY = 'sk-or-v1-fixture-secret'

function accountsFixture(id: string) {
  const target: AgentAccountTarget = { workspaceId: id, agentId: 'openrouter' }
  const changed = vi.fn()
  const release = vi.fn()
  const accounts = new WorkspaceAccounts({
    getWorkspaceDirectory: (workspaceId) => testWorkspace(workspaceId).directory,
    getWorkspaces: () => [{ id, name: id, createdAt: 0 }]
  }, {
    acquire: () => release, busy: () => false, invalidate: async () => {}, openBrowser: async () => {}, changed,
    terminals: { createCodexAuth: vi.fn(), createClaudeAuth: vi.fn(), createAntigravityAuth: vi.fn(), dispose: vi.fn() }
  })
  onTestCleanup(() => accounts.close())
  return { accounts, target, changed, release, keyFile: join(testWorkspace(id).directory, 'openrouter', 'api-key') }
}

const MODELS = [
  { id: 'vendor/coder', name: 'Vendor: Coder 2', context_length: 100_000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools', 'reasoning'],
    endpoints: ['/api/v1/chat/completions'], reasoning: { mandatory: true, supported_efforts: ['high', 'low', 'none'], default_effort: 'high' } },
  { id: 'vendor/plain', name: 'Plain', context_length: 100_000, architecture: { input_modalities: ['text'] }, supported_parameters: ['tools'] },
  { id: 'vendor/coder:batch', name: 'Batch', supported_parameters: ['tools'], endpoints: ['/api/v1/batches'] },
  { id: 'vendor/chat', name: 'Chat', supported_parameters: ['temperature'] }
]

type Reply = Record<string, any>[] | Response | ((body: Record<string, any>, signal: AbortSignal) => Response | Promise<Response>)

const usage = (prompt: number, completion: number) => ({ choices: [], usage: {
  prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, cost: 0.01, prompt_tokens_details: { cached_tokens: 5 }
} })
const say = (text: string, tokens = 100) => [{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }, usage(tokens, 10)]
const call = (name: string, args: unknown, id = 'call-1') => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }] } }] },
  ...(JSON.stringify(args).match(/.{1,7}/gs) ?? []).map((part) => ({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: part } }] } }] })),
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }, usage(100, 10)
]
const stream = (events: unknown[], done = true) => new Response(
  `: OPENROUTER PROCESSING\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}${done ? 'data: [DONE]\n\n' : ''}`)

function clientFixture(id: string, replies: Reply[], connected = true) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-openrouter-')))
  onTestCleanup(() => rmSync(directory, { recursive: true, force: true }))
  const workspace = testWorkspace(id)
  if (connected) writeFileSync(join(openRouterDirectory(workspace), 'api-key'), KEY)
  const bodies: Record<string, any>[] = []
  const realFetch = globalThis.fetch
  const request = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const address = String(url)
    if (!address.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    if (address.includes('/models')) return Response.json({ data: MODELS })
    const body = JSON.parse(String(init!.body))
    bodies.push(body)
    expect(new Headers(init!.headers).get('authorization')).toBe(`Bearer ${KEY}`)
    const reply = replies.shift()
    if (!reply) throw new Error('Unexpected OpenRouter request')
    return typeof reply === 'function' ? reply(body, init!.signal!) : reply instanceof Response ? reply : stream(reply)
  })
  vi.stubGlobal('fetch', request)
  const client = new OpenRouterClient({ workspace })
  onTestCleanup(() => client.close())
  const events: TaskEvent[] = []
  const run = (input: Partial<TaskInput> = {}) =>
    client.execute({ workspace, taskId: 'task', cwd: directory, prompt: 'Work', model: 'vendor/coder', ...input }, (event) => { events.push(event) })
  const output = (category: string) => [...new Map(events.flatMap((event) =>
    event.type === 'output' && event.event.category === category ? [[event.event.id, event.event] as const] : [])).values()]
  return { client, workspace, directory, bodies, request, events, run, output, replies }
}

test('an OpenRouter key is checked before it is saved, and disconnecting deletes it', async () => {
  const { accounts, target, changed, release, keyFile } = accountsFixture('openrouter-account')
  const request = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 401 }))
  vi.stubGlobal('fetch', request)
  expect(await accounts.status(target)).toMatchObject({ status: 'signed-out', accounts: [] })

  expect(await accounts.connect({ ...target, method: 'apiKey', apiKey: KEY })).toMatchObject({
    status: 'error', message: 'OpenRouter rejected this API key. Check the key and retry.'
  })
  expect(existsSync(keyFile)).toBe(false)

  request.mockRejectedValueOnce(new Error(`network failed for ${KEY}`))
  expect(await accounts.connect({ ...target, method: 'apiKey', apiKey: KEY })).toMatchObject({
    status: 'error', message: 'Could not reach OpenRouter to check the API key. Retry when ready.'
  })

  request.mockResolvedValueOnce(new Response('{}', { status: 200 }))
  expect(await accounts.connect({ ...target, method: 'apiKey', apiKey: KEY })).toMatchObject({ status: 'connected', accounts: ['API key'] })
  expect(request.mock.lastCall?.[0]).toBe('https://openrouter.ai/api/v1/key')
  expect(request.mock.lastCall?.[1]?.headers).toEqual({ Authorization: `Bearer ${KEY}` })
  expect(readFileSync(keyFile, 'utf8')).toBe(KEY)
  if (process.platform !== 'win32') expect(statSync(keyFile).mode & 0o777).toBe(0o600)
  expect(JSON.stringify(changed.mock.calls)).not.toContain(KEY)

  expect(await accounts.disconnect(target)).toMatchObject({ status: 'signed-out', accounts: [] })
  expect(existsSync(keyFile)).toBe(false)
  expect(release).toHaveBeenCalledTimes(4)
})

test('OpenRouter account IPC accepts only an API key', () => {
  const target = { workspaceId: 'default', agentId: 'openrouter' }
  expect(() => validateIpcRequest('accounts:status', [target])).not.toThrow()
  expect(() => validateIpcRequest('accounts:disconnect', [target])).not.toThrow()
  expect(() => validateIpcRequest('accounts:connect', [{ ...target, method: 'apiKey', apiKey: KEY }])).not.toThrow()
  expect(() => validateIpcRequest('accounts:connect', [{ ...target, method: 'apiKey' }])).toThrow('requires a key only')
  for (const method of ['chatgpt', 'deviceAuth', 'native', 'console']) {
    expect(() => validateIpcRequest('accounts:connect', [{ ...target, method }])).toThrow('unsupported agent login method')
  }
  expect(() => validateIpcRequest('accounts:rate-limits', [target])).toThrow()
})

test('OpenRouter without a key reports a signed-out workspace and sends nothing', async () => {
  const { workspace, run, request } = clientFixture('openrouter-signed-out', [], false)
  await expect(listOpenRouterModels(workspace)).rejects.toThrow('not signed in')
  expect(await run()).toMatchObject({ status: 'failed', error: expect.stringContaining('not signed in') })
  expect(request).not.toHaveBeenCalled()
})

test('the model list keeps chat models with tool support and their thinking levels', async () => {
  const { workspace } = clientFixture('openrouter-models', [])
  expect(await listOpenRouterModels(workspace)).toEqual({
    models: ['vendor/coder', 'vendor/plain'],
    displayByModel: { 'vendor/coder': { name: 'Coder 2', resolvedModel: 'vendor/coder' }, 'vendor/plain': { name: 'Plain', resolvedModel: 'vendor/plain' } },
    reasoningByModel: { 'vendor/coder': { options: [{ id: 'low', level: 'low' }, { id: 'high', level: 'high' }], default: 'high' }, 'vendor/plain': { options: [] } },
    capabilitiesByModel: { 'vendor/coder': { imageInput: true }, 'vendor/plain': { imageInput: false } }
  })
})

test('a turn edits files, runs commands, returns reasoning and reports usage', async () => {
  const f = clientFixture('openrouter-turn', [
    [{ choices: [{ delta: { reasoning: 'Think', reasoning_details: [{ type: 'reasoning.text', text: 'Th', index: 0 }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', text: 'ink', signature: 'signed', index: 0 }] } }] },
      ...call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'two' })],
    call('run_command', { command: 'cat a.txt; echo "${OPENROUTER_API_KEY:-unset}"; exit 3' }),
    say('Changed a.txt.')
  ])
  writeFileSync(join(f.directory, 'a.txt'), 'one\n')
  writeFileSync(join(f.directory, 'AGENTS.md'), 'Use tabs.')
  const onStarted = vi.fn()
  const result = await f.run({ reasoningEffort: 'low', onStarted })
  expect(result).toMatchObject({ status: 'succeeded', output: 'Changed a.txt.', changedFiles: [join(f.directory, 'a.txt')],
    usage: { inputTokens: 300, outputTokens: 30, cachedTokens: 15, totalTokens: 330, costUsd: expect.closeTo(0.03) } })
  expect(readFileSync(join(f.directory, 'a.txt'), 'utf8')).toBe('two\n')
  expect(onStarted).toHaveBeenCalledTimes(1)
  expect(f.bodies[0]).toMatchObject({ model: 'vendor/coder', stream: true, reasoning: { effort: 'low' } })
  expect(f.bodies[0].messages[0].content).toContain('Use tabs.')
  expect(f.bodies[1].messages[2].reasoning_details).toEqual([{ type: 'reasoning.text', text: 'Think', signature: 'signed', index: 0 }])
  expect(f.bodies[1].messages[3]).toEqual({ role: 'tool', tool_call_id: 'call-1', content: 'Edited a.txt.' })
  expect(f.bodies[2].messages.at(-1).content).toBe('two\nunset\nExit code 3.')
  expect(f.output('tool_use').map((event) => event.text.split('\n')[0])).toEqual(['Edit', 'Shell'])
  expect(f.output('tool_use')[0].edits).toMatchObject([{ additions: 1, deletions: 1 }])
  expect(f.output('thinking').map((event) => event.text)).toEqual(['Think'])
  expect(JSON.stringify(f.events)).not.toContain(KEY)
})

test('tool mistakes return to the model instead of ending the turn', async () => {
  const f = clientFixture('openrouter-mistakes', [
    call('missing_tool', {}), call('edit_file', { path: 'a.txt', old_text: 'x', new_text: 'y' }),
    [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'broken', function: { name: 'read_file', arguments: '{"path":' } }] }, finish_reason: 'length' }] }],
    say('Stopped.')
  ])
  writeFileSync(join(f.directory, 'a.txt'), 'x x')
  expect((await f.run()).status).toBe('succeeded')
  const results = f.bodies.at(-1)!.messages.filter((message: any) => message.role === 'tool').map((message: any) => message.content)
  expect(results).toEqual(['Unknown tool: missing_tool', expect.stringContaining('matches 2 places'), expect.stringContaining('not a valid JSON object')])
  expect(f.bodies.at(-1)!.messages.at(-2).tool_calls[0].function.arguments).toBe('{}')
  expect(readFileSync(join(f.directory, 'a.txt'), 'utf8')).toBe('x x')
})

test('codemode filters parallel reads inside the read-only tool set', async () => {
  const f = clientFixture('openrouter-code', [
    call('codemode', { code: `
      const files = await Promise.all(['a', 'b'].map(path => tools.read_file({path})))
      text(files.map(file => file.text.length))
      return [typeof process, typeof fetch, typeof tools.write_file, describeTool('read_file').parameters.required]
    ` }),
    call('codemode', { code: 'await tools.read_file({path:"missing"})' }),
    say('Done.')
  ])
  for (const path of ['a', 'b']) writeFileSync(join(f.directory, path), 'private payload')
  expect((await f.run({ readOnly: true })).status).toBe('succeeded')
  const messages = f.bodies[2].messages
  expect(JSON.stringify(messages)).not.toContain('private payload')
  expect(messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content))
    .toEqual(['[17,17]\n["undefined","undefined","undefined",["path"]]', expect.stringContaining('missing')])
})

test('read-only turns only get tools that inspect files', async () => {
  const f = clientFixture('openrouter-read-only', [
    call('write_file', { path: 'new.txt', content: 'x' }), call('search_files', { pattern: 'need.e' }), call('list_files', {}), call('read_file', { path: 'a.txt', offset: 2 }), say('Found.')
  ])
  writeFileSync(join(f.directory, 'a.txt'), 'first\nneedle\n')
  expect((await f.run({ readOnly: true })).status).toBe('succeeded')
  expect(f.bodies[0].tools.map((tool: any) => tool.function.name)).toEqual(['read_file', 'list_files', 'search_files', 'codemode'])
  expect(f.bodies.at(-1)!.messages.filter((message: any) => message.role === 'tool').map((message: any) => message.content.trim()))
    .toEqual(['Unknown tool: write_file', 'a.txt:2:needle', 'a.txt', '2\tneedle'])
  expect(existsSync(join(f.directory, 'new.txt'))).toBe(false)
})

test('a saved session resumes in a new client, and a missing one uses the recovery prompt', async () => {
  const f = clientFixture('openrouter-resume', [say('First reply.')])
  const { sessionId } = await f.run()
  const again = clientFixture('openrouter-resume', [say('Second reply.'), say('Recovered.')])
  expect(await again.run({ prompt: 'More', resumeSessionId: sessionId, model: 'vendor/plain' })).toMatchObject({ status: 'succeeded', sessionId })
  expect(again.bodies[0].messages.slice(1)).toEqual([
    { role: 'user', content: 'Work' }, { role: 'assistant', content: 'First reply.' }, { role: 'user', content: 'More' }
  ])
  expect(await again.run({ resumeSessionId: 'gone' })).toMatchObject({ status: 'failed', error: missingOpenRouterSession('gone') })
  const recovered = await again.run({ resumeSessionId: 'gone', resumeFallbackPrompt: 'Saved plan' })
  expect(recovered.status).toBe('succeeded')
  expect(recovered.sessionId).not.toBe('gone')
  expect(again.bodies[1].messages.at(-1).content).toBe('Saved plan')
  expect(await again.run({ resumeSessionId: '../../api-key' })).toMatchObject({ status: 'failed', error: 'Invalid OpenRouter session identifier' })
})

test('steering reaches the active turn and is refused after it ends', async () => {
  const f = clientFixture('openrouter-steer', [])
  f.replies.push(async () => {
    const session = f.events.find((event) => event.type === 'session')!
    await expect(f.client.steer({ taskId: 'task', sessionId: 'other', message: 'No' })).rejects.toThrow('session changed')
    await f.client.steer({ taskId: 'task', sessionId: session.sessionId, message: 'Also add tests' })
    return stream(say('Done.'))
  }, say('Added tests.'))
  const result = await f.run()
  expect(result.output).toBe('Done.\nAdded tests.')
  expect(f.bodies[1].messages.at(-1)).toEqual({ role: 'user', content: 'Also add tests' })
  await expect(f.client.steer({ taskId: 'task', sessionId: result.sessionId!, message: 'Late' })).rejects.toThrow('no active')
})

test('long sessions compact during a turn, and compaction can run on its own', async () => {
  const f = clientFixture('openrouter-compact', [
    [...call('list_files', {}).slice(0, -1), usage(85_000, 10)], say('The summary.'), say('Finished.'), say('Second summary.')
  ])
  const result = await f.run({ prompt: 'Original request' })
  expect(result).toMatchObject({ status: 'succeeded', output: 'Finished.' })
  expect(f.bodies[1].tool_choice).toBe('none')
  expect(f.bodies[2].messages).toHaveLength(2)
  expect(f.bodies[2].messages[1].content).toMatch(/The summary\.[\s\S]*Original request/)
  expect(f.output('system').map((event) => event.text)).toContain(CONTEXT_COMPACTED)
  const compacted = await f.client.compact({ workspace: f.workspace, taskId: 'task', cwd: f.directory, prompt: '', model: 'vendor/coder', resumeSessionId: result.sessionId }, () => {})
  expect(compacted).toMatchObject({ status: 'succeeded', sessionId: result.sessionId, output: '' })
})

test('cancelling stops a running command and leaves a session that can resume', async () => {
  const f = clientFixture('openrouter-cancel', [call('run_command', { command: 'echo ready > started; sleep 30' }), say('Resumed.')])
  const controller = new AbortController()
  const turn = f.run({ signal: controller.signal })
  await vi.waitFor(() => expect(existsSync(join(f.directory, 'started'))).toBe(true))
  const startedAt = Date.now()
  controller.abort()
  const result = await turn
  expect(result).toMatchObject({ status: 'cancelled', error: undefined })
  expect(Date.now() - startedAt).toBeLessThan(5_000)
  expect((await f.run({ resumeSessionId: result.sessionId })).status).toBe('succeeded')
  expect(f.bodies[1].messages.slice(-2)).toEqual([{ role: 'tool', tool_call_id: 'call-1', content: 'Cancelled.' }, { role: 'user', content: 'Work' }])
})

test('provider failures are reported, and only transient ones are retried', async () => {
  const f = clientFixture('openrouter-errors', [
    Response.json({ error: { code: 401, message: 'User not found.' } }, { status: 401 }),
    Response.json({ error: { code: 402, message: 'Insufficient credits' } }, { status: 402 }),
    Response.json({ error: { code: 429, message: 'Slow down' } }, { status: 429, headers: { 'retry-after': '7' } }),
    [{ error: { code: 502, message: 'Provider returned error' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] }],
    stream([{ choices: [{ delta: { content: 'Partial' } }] }], false),
    [{ choices: [{ delta: { content: 'Partial' }, finish_reason: 'length' }] }]
  ])
  expect(await f.run()).toMatchObject({ status: 'failed', error: 'OpenRouter: User not found. (401)', retry: undefined })
  expect(await f.run()).toMatchObject({ status: 'failed', error: 'OpenRouter: Insufficient credits (402)', retry: undefined })
  expect(await f.run()).toMatchObject({ status: 'failed', retry: { source: 'provider', afterMs: 7_000 } })
  expect(await f.run()).toMatchObject({ status: 'failed', retry: { source: 'provider' } })
  expect(await f.run()).toMatchObject({ status: 'failed', error: 'OpenRouter stream disconnected before completion.', retry: { source: 'provider' } })
  expect(await f.run()).toMatchObject({ status: 'failed', error: expect.stringContaining('output limit') })
  expect(await f.run({ model: 'vendor/chat' })).toMatchObject({ status: 'failed', error: expect.stringContaining('tool support') })
  expect(await f.run({ model: 'vendor/plain', images: [{ filename: 'a.png', mimeType: 'image/png', bytes: new Uint8Array([1]) }] }))
    .toMatchObject({ status: 'failed', error: expect.stringContaining('does not accept images') })
})

test('Anvil tools are available over MCP and their images reach the model', async () => {
  const transports: StreamableHTTPServerTransport[] = []
  const server = createServer(async (request, response) => {
    expect(request.headers.authorization).toBe('Bearer tools')
    const mcp = new McpServer({ name: 'fixture', version: '1' })
    mcp.registerTool('snap', { description: 'Take a picture' }, async () => ({ content: [{ type: 'text', text: 'Snapped' }, { type: 'image', data: 'AQID', mimeType: 'image/png' }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    transports.push(transport)
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestCleanup(async () => {
    await Promise.all(transports.map((transport) => transport.close()))
    server.closeAllConnections()
    server.close()
  })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  const f = clientFixture('openrouter-mcp', [call('codemode', { code: 'return (await tools.anvil_browser__snap()).text' }), say('Seen.')])
  const servers = [{ name: 'anvil_browser', url, headers: { authorization: 'Bearer tools' }, required: true }]
  expect((await f.run({ mcpServers: servers })).status).toBe('succeeded')
  expect(JSON.stringify(f.bodies[0].tools)).not.toContain('Take a picture')
  expect(f.output('tool_use')[1].text).toContain('anvil_browser/snap')
  expect(f.bodies[1].messages.slice(-2)).toEqual([
    { role: 'tool', tool_call_id: 'call-1', content: 'Snapped' },
    { role: 'user', content: [{ type: 'text', text: 'Images returned by the tools above:' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }] }
  ])
  expect(await f.run({ mcpServers: [{ ...servers[0], url: 'http://127.0.0.1:1/mcp' }] })).toMatchObject({ status: 'failed', error: expect.stringContaining('anvil_browser') })
})
