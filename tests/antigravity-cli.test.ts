import { resolve } from 'node:path'
import { expect, test, vi } from 'vitest'
import { AntigravityCliClient, discoverAntigravityModels, setAntigravityEnabled } from '../apps/server/src/agents/antigravity-cli'
import { getAgent } from '../apps/server/src/agents/registry'
import type { TaskEvent } from '../apps/server/src/agents/agent-executor'
import { testWorkspace } from './workspace-fixture'

vi.mock('../apps/server/src/agents/resolve', () => ({
  resolveCommand: (command: string) => command === 'agy' ? {
    command: process.execPath, prefixArgs: [resolve('tests/fixtures/antigravity-cli.cjs')], viaShell: false
  } : null
}))

function fixture(signedOut = false) {
  const profile = testWorkspace()
  const workspace = { ...profile, environment: { ...profile.environment, GOOGLE_API_KEY: 'host',
    GEMINI_API_KEY: 'host', ANTIGRAVITY_API_KEY: 'host', ...(signedOut ? { SIGNED_OUT: 'yes' } : {}) } }
  setAntigravityEnabled(workspace, true)
  const client = new AntigravityCliClient({ workspace })
  const input = { taskId: 'test', prompt: 'world', cwd: workspace.home, workspace, model: 'gemini-pro', reasoningEffort: 'high', resumeSessionId: 'previous' }
  return { workspace, client, input }
}

test('discovers models and runs the native workspace CLI with stdin, resume and usage', async () => {
  const { workspace, client, input } = fixture()
  expect(await discoverAntigravityModels(getAgent('antigravity')!, workspace)).toMatchObject({ models: ['gemini-flash', 'gemini-pro'], displayByModel: { 'gemini-pro': { name: 'Gemini Pro' } } })
  const events: TaskEvent[] = []
  const result = await client.execute(input, event => events.push(event))
  expect(result).toMatchObject({ status: 'succeeded', output: 'Hello world', sessionId: 'previous',
    usage: { inputTokens: 100, cachedTokens: 40, outputTokens: 10, totalTokens: 110 } })
  expect(events.filter(event => event.type === 'session')).toHaveLength(1)
  expect(events.filter(event => event.type === 'output').at(-1)?.event.text).toBe('Hello world')
})

test('the host login alone cannot list models or dispatch a turn', async () => {
  const { workspace, client, input } = fixture()
  setAntigravityEnabled(workspace, false)
  const beforeDispatch = vi.fn()
  expect(await discoverAntigravityModels(getAgent('antigravity')!, workspace)).toMatchObject({ models: [] })
  expect(await client.execute({ ...input, beforeDispatch }, vi.fn())).toMatchObject({ status: 'failed' })
  expect(beforeDispatch).not.toHaveBeenCalled()
})

test('signed-out CLI never receives a prompt or lists models', async () => {
  const { workspace, client, input } = fixture(true)
  const beforeDispatch = vi.fn()
  expect(await discoverAntigravityModels(getAgent('antigravity')!, workspace)).toMatchObject({ models: [] })
  expect(await client.execute({ ...input, beforeDispatch }, vi.fn())).toMatchObject({ status: 'failed' })
  expect(beforeDispatch).not.toHaveBeenCalled()
})

test('rejects unsupported modes before dispatch and fails closed on malformed output', async () => {
  const { client, input } = fixture()
  const beforeDispatch = vi.fn()
  for (const patch of [{ readOnly: true }, { mcpServers: [{ name: 'anvil', required: true, url: 'http://localhost', headers: {} }] }]) {
    expect(await client.execute({ ...input, ...patch, beforeDispatch }, vi.fn())).toMatchObject({ status: 'failed' })
  }
  expect(beforeDispatch).not.toHaveBeenCalled()
  expect(await client.execute({ ...input, prompt: 'malformed' }, vi.fn())).toMatchObject({ status: 'failed' })
})

test('cancels an active CLI turn and awaits shutdown', async () => {
  const { client, input } = fixture()
  const abort = new AbortController()
  const result = await client.execute({ ...input, prompt: 'hang', signal: abort.signal, onStarted: () => abort.abort() }, vi.fn())
  expect(result.status).toBe('cancelled')
  await client.close()
}, 15_000)
