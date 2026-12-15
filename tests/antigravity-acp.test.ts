import { testWorkspace } from './workspace-fixture'
import { taskImages } from './task-image-fixture'
import { onTestCleanup } from './test-cleanup'
import { expect, test } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ANTIGRAVITY_ACP_PROFILE, ANTIGRAVITY_SIGN_IN_REQUIRED, AntigravityAcpClient, antigravityWorkspaceEnvironment, discoverAntigravityModels } from '../apps/server/src/agents/antigravity-acp'
import { getAgentAdapter } from '../apps/server/src/agents/adapters'
import { listModels } from '../apps/server/src/agents/models'
import { BUILTIN_AGENTS, getAgent } from '../apps/server/src/agents/registry'
import type { TaskEvent, TaskInput } from '../apps/server/src/agents/agent-client-protocol'
import type { AgentDefinition } from '@anvil/protocol/types'

const fixture = resolve('tests/fixtures/antigravity-acp.cjs')

async function harness() {
  const directory = await mkdtemp(join(tmpdir(), 'anvil-agy-'))
  onTestCleanup(() => rm(directory, { recursive: true, force: true }))
  const transcript = join(directory, 'requests.jsonl')
  const input: TaskInput = { workspace: testWorkspace(), taskId: 'task-agy', issueId: 'issue-agy', prompt: 'Implement the issue', cwd: directory }
  const client = (scenario: string): AntigravityAcpClient => {
    const executor = new AntigravityAcpClient({ command: process.execPath, args: [fixture, scenario, transcript], startupTimeoutMs: 5_000, cancelTimeoutMs: 30 })
    onTestCleanup(() => executor.close())
    return executor
  }
  const requests = async (): Promise<any[]> => (await readFile(transcript, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  const agent = (scenario: string): AgentDefinition => ({ ...getAgent('antigravity')!, id: `antigravity-${scenario}`, command: process.execPath, args: [fixture, scenario, transcript] })
  return { input, client, requests, agent }
}

test('registers Antigravity as an ACP agent with an isolated subscription environment', () => {
  const agent = getAgent('antigravity')!
  expect(agent).toMatchObject({
    label: 'Antigravity', command: 'agy', args: ['acp', '--process-per-session'], executionProtocol: 'acp',
    supportsSteering: true, models: { kind: 'adapter', adapterId: 'antigravity' }
  })
  expect(agent.args).not.toContain('--dangerously-skip-permissions')
  expect(agent.supportsCompaction).toBeUndefined()
  expect(agent.defaultModel).toBeUndefined()
  expect(BUILTIN_AGENTS[0].id).toBe('codex')
  expect(ANTIGRAVITY_ACP_PROFILE).toMatchObject({ command: agent.command, args: agent.args, label: 'Antigravity' })
  expect(ANTIGRAVITY_ACP_PROFILE.compactionPrompt).toBeUndefined()
  expect(() => ANTIGRAVITY_ACP_PROFILE.requireWorkspaceModel('gemini-3-pro')).not.toThrow()
  expect(getAgentAdapter('antigravity').createExecutor(testWorkspace())).toBeInstanceOf(AntigravityAcpClient)

  const workspace = testWorkspace()
  const environment = antigravityWorkspaceEnvironment({ ...workspace, environment: {
    ...workspace.environment, GEMINI_API_KEY: 'key', GOOGLE_API_KEY: 'key', GOOGLE_APPLICATION_CREDENTIALS: '/adc.json',
    GOOGLE_CLOUD_PROJECT: 'project', GOOGLE_GENAI_USE_VERTEXAI: 'true', CLOUDSDK_CONFIG: '/gcloud'
  } })
  expect(environment).toStrictEqual({ ...workspace.environment })
  expect(environment.HOME).toBe(workspace.home)
})

test('runs, resumes and steers Antigravity turns with model, effort, MCP servers and images', async () => {
  const { input, client, requests } = await harness()
  const events: TaskEvent[] = []
  const projectTools = { name: 'anvil_projects', url: 'http://127.0.0.1:1234/mcp', headers: { Authorization: 'Bearer project-token' }, required: true }
  const images = await taskImages()

  const result = await client('success').execute({ ...input, model: 'gemini-3-pro', reasoningEffort: 'extra', mcpServers: [projectTools], images }, (event) => { events.push(event) })
  expect(result.status, result.error).toBe('succeeded')
  expect(result.sessionId).toBe('agy-session')
  expect(result.output).toBe(`model=gemini-3-pro level=extra mode=agent images=${images.length}\npermission:selected:once`)
  expect(events.filter((event) => event.type === 'session')).toStrictEqual([{ type: 'session', taskId: 'task-agy', sessionId: 'agy-session' }])
  const sent = await requests()
  expect(sent.filter((request) => request.method).map((request) => request.method)).toStrictEqual([
    'initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt'
  ])
  expect(sent[1].params.mcpServers).toStrictEqual([
    { type: 'http', name: 'anvil_projects', url: projectTools.url, headers: [{ name: 'Authorization', value: 'Bearer project-token' }] }
  ])
  expect(sent[2].params).toStrictEqual({ sessionId: 'agy-session', configId: 'agy_model', value: 'gemini-3-pro' })
  expect(sent[3].params).toStrictEqual({ sessionId: 'agy-session', configId: 'agy_thinking', value: 'extra' })
  expect(sent[4].params.prompt.slice(1).map((block: any) => [block.type, block.mimeType])).toStrictEqual(images.map((image) => ['image', image.mimeType]))

  const unsupportedEffort = await client('success').execute({ ...input, model: 'gemini-3-flash', reasoningEffort: 'max' }, () => {})
  expect(unsupportedEffort.status).toBe('failed')
  expect(unsupportedEffort.error).toMatch(/does not advertise reasoning effort max.*low, medium/)

  const sharedProcess = await client('shared-process').execute({ ...input, mcpServers: [projectTools] }, () => {})
  expect(sharedProcess.status).toBe('failed')
  expect(sharedProcess.error).toMatch(/HTTP MCP/)

  const before = (await requests()).length
  events.length = 0
  const resumed = await client('success').execute({ ...input, resumeSessionId: 'agy-session', mcpServers: [projectTools] }, (event) => { events.push(event) })
  expect(resumed.status, resumed.error).toBe('succeeded')
  expect(resumed.output).not.toMatch(/Replayed history/)
  const resumeRequests = (await requests()).slice(before)
  expect(resumeRequests.find((request) => request.method === 'session/load').params).toMatchObject({ sessionId: 'agy-session', mcpServers: [{ type: 'http', name: 'anvil_projects' }] })
  expect(resumeRequests.some((request) => request.method === 'session/new')).toBe(false)

  const legacy = await client('legacy').execute({ ...input, model: 'gemini-3-flash' }, () => {})
  expect(legacy.status, legacy.error).toBe('succeeded')
  expect(legacy.output).toMatch(/^model=gemini-3-flash /)
  expect((await requests()).findLast((request) => request.method === 'session/set_model').params).toStrictEqual({ sessionId: 'agy-session', modelId: 'gemini-3-flash' })
  const unknownLegacy = await client('legacy').execute({ ...input, model: 'missing' }, () => {})
  expect(unknownLegacy.error).toMatch(/does not offer model missing.*gemini-3-pro, gemini-3-flash/)

  const steeringClient = client('steer')
  let ready!: () => void
  const waiting = new Promise<void>((resolve) => { ready = resolve })
  const turn = steeringClient.execute(input, (event) => {
    if (event.type === 'output' && event.event.text === 'Waiting for steering\n') ready()
  })
  await waiting
  await steeringClient.steer({ taskId: input.taskId, sessionId: 'agy-session', message: 'Adjust validation' })
  const steered = await turn
  expect(steered.status, steered.error).toBe('succeeded')
  expect(steered.output).toBe('Waiting for steering\nSteered: Adjust validation\n')
})

test('never approves tool permissions on read-only Antigravity turns', async () => {
  const { input, client, requests } = await harness()
  const outcome = async (scenario: string): Promise<{ output: string; sent: any[] }> => {
    const before = await requests().then((sent) => sent.length, () => 0)
    const result = await client(scenario).execute({ ...input, readOnly: true }, () => {})
    expect(result.status, result.error).toBe('succeeded')
    return { output: result.output, sent: (await requests()).slice(before) }
  }

  const denied = await outcome('success')
  expect(denied.output).toMatch(/mode=agent .*\npermission:cancelled:$/)
  expect(denied.sent.find((request) => request.id === 'permission').result).toStrictEqual({ outcome: { outcome: 'cancelled' } })

  const planned = await outcome('plan-mode')
  expect(planned.output).toMatch(/mode=plan .*\npermission:cancelled:$/)
  expect(planned.sent.find((request) => request.params?.configId === 'session_mode').params.value).toBe('plan')

  const legacyPlanned = await outcome('legacy-plan-mode')
  expect(legacyPlanned.output).toMatch(/mode=plan .*\npermission:cancelled:$/)
  expect(legacyPlanned.sent.find((request) => request.method === 'session/set_mode').params).toStrictEqual({ sessionId: 'agy-session', modeId: 'plan' })

  const writable = await client('plan-mode').execute(input, () => {})
  expect(writable.output).toMatch(/mode=agent .*\npermission:selected:once$/)
})

test('reports missing Antigravity sign-in for tasks and model discovery', async () => {
  const { input, client, agent, requests } = await harness()
  for (const scenario of ['unauthenticated', 'prompt-unauthenticated']) {
    const events: TaskEvent[] = []
    const result = await client(scenario).execute(input, (event) => { events.push(event) })
    expect(result.status).toBe('failed')
    expect(result.error).toBe(ANTIGRAVITY_SIGN_IN_REQUIRED)
    expect(result.error).toMatch(/Connect Antigravity in workspace accounts/)
    expect(result.retry).toBeUndefined()
    expect(events.some((event) => event.type === 'output' && event.event.category === 'error' && event.event.text === ANTIGRAVITY_SIGN_IN_REQUIRED)).toBe(true)
  }
  expect(await discoverAntigravityModels(agent('unauthenticated'), testWorkspace())).toStrictEqual({ models: [], error: ANTIGRAVITY_SIGN_IN_REQUIRED })
  expect(await listModels(agent('unauthenticated'), testWorkspace())).toStrictEqual({ agentId: 'antigravity-unauthenticated', models: [], error: ANTIGRAVITY_SIGN_IN_REQUIRED })
  expect((await requests()).some((request) => request.method === 'session/prompt' && request.params.sessionId !== 'agy-session')).toBe(false)
})

test('discovers Antigravity models and thinking levels over ACP', async () => {
  const { agent, requests } = await harness()
  const workspace = testWorkspace()
  const expected = {
    models: ['gemini-3-pro', 'gemini-3-flash'],
    displayByModel: { 'gemini-3-pro': { name: 'Gemini 3 Pro' }, 'gemini-3-flash': { name: 'Gemini 3 Flash' } },
    reasoningByModel: {
      'gemini-3-pro': { options: [
        { id: 'low', level: 'low' }, { id: 'medium', level: 'medium' }, { id: 'high', level: 'high' }, { id: 'extra', level: 'xhigh' }, { id: 'max', level: 'max' }
      ], default: 'medium' },
      'gemini-3-flash': { options: [{ id: 'low', level: 'low' }, { id: 'medium', level: 'medium' }], default: 'medium' }
    },
    capabilitiesByModel: { 'gemini-3-pro': { imageInput: true }, 'gemini-3-flash': { imageInput: true } }
  }
  expect(await listModels(agent('success'), workspace)).toStrictEqual({ agentId: 'antigravity-success', ...expected })
  const sent = await requests()
  expect(sent.filter((request) => request.method).map((request) => request.method)).toStrictEqual([
    'initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/close'
  ])
  expect(sent[1].params).toMatchObject({ cwd: workspace.home, mcpServers: [] })
  expect(sent[0].env.HOME).toBe(workspace.home)
  expect(Object.keys(sent[0].env).filter((key) => /^(GEMINI|GOOGLE)_/.test(key))).toStrictEqual([])

  expect(await discoverAntigravityModels(agent('legacy'), workspace)).toStrictEqual({
    models: expected.models,
    displayByModel: expected.displayByModel,
    reasoningByModel: { 'gemini-3-pro': { options: [] }, 'gemini-3-flash': { options: [] } },
    capabilitiesByModel: expected.capabilitiesByModel
  })

  const controller = new AbortController()
  const hanging = discoverAntigravityModels(agent('discovery-hang'), workspace, controller.signal)
  setTimeout(() => controller.abort(new Error('stopped')), 50)
  await expect(hanging).rejects.toThrow('stopped')
  await expect(discoverAntigravityModels(agent('success'), workspace, controller.signal)).rejects.toThrow('stopped')
})

test('restarts the Antigravity ACP server once when a stale binary cannot spawn a session worker', async () => {
  const { input, client, requests } = await harness()
  const events: TaskEvent[] = []
  const result = await client('stale-worker').execute(input, (event) => { events.push(event) })
  expect(result.status, result.error).toBe('succeeded')
  expect(result.sessionId).toBe('agy-session')
  const sent = await requests()
  expect(sent.filter((request) => request.method === 'initialize')).toHaveLength(2)
  expect(sent.filter((request) => request.method === 'session/new')).toHaveLength(2)
  expect(events.some((event) => event.type === 'output' && event.event.text.includes('restarting ACP server'))).toBe(true)
})
