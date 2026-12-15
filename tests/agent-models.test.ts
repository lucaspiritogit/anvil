import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentDefinition, ProviderModelList } from '@anvil/protocol/types'
import { testWorkspace } from './workspace-fixture'
import { onTestCleanup } from './test-cleanup'

let unitHome: string | undefined

beforeAll(async () => {
  if (process.env.ANVIL_TEST_HOME) return
  unitHome = await mkdtemp(join(tmpdir(), 'anvil-models-home-'))
  process.env.ANVIL_TEST_HOME = unitHome
})

afterAll(async () => {
  if (!unitHome) return
  delete process.env.ANVIL_TEST_HOME
  await rm(unitHome, { recursive: true, force: true })
})

const expected = {
  models: ['openrouter/deepseek/deepseek-v4', 'openai/plain', 'openai/custom'],
  displayByModel: {
    'openrouter/deepseek/deepseek-v4': { name: 'DeepSeek V4', resolvedModel: 'deepseek/deepseek-v4' },
    'openai/plain': { resolvedModel: 'plain' },
    'openai/custom': { name: 'Custom 1.1', resolvedModel: 'custom' }
  },
  reasoningByModel: {
    'openrouter/deepseek/deepseek-v4': { options: [
      { id: 'fast', level: 'fast' },
      { id: 'low', level: 'low' },
      { id: 'medium', level: 'medium' },
      { id: 'high', level: 'high' },
      { id: 'xhigh', level: 'xhigh' },
      { id: 'max', level: 'max' }
    ] },
    'openai/plain': { options: [] },
    'openai/custom': { options: [
      { id: 'low', level: 'low' },
      { id: 'medium', level: 'medium' },
      { id: 'high', level: 'high' }
    ] }
  },
  capabilitiesByModel: {
    'openrouter/deepseek/deepseek-v4': { imageInput: true },
    'openai/plain': { imageInput: false },
    'openai/custom': { imageInput: true }
  }
} satisfies Pick<ProviderModelList, 'models' | 'displayByModel' | 'reasoningByModel' | 'capabilitiesByModel'>

test('discovers adapter models, preserves cached metadata and reports failures', async () => {
  vi.resetModules()
  onTestCleanup(() => { vi.resetModules() })
  const { registerAgentAdapter, getAgentAdapter } = await import('../apps/server/src/agents/adapters')
  const { listModels } = await import('../apps/server/src/agents/models')
  const directory = await mkdtemp(join(tmpdir(), 'anvil-models-'))
  try {
    const agent: AgentDefinition = {
      id: 'catalogue-fixture', label: 'Fixture', description: '', command: 'unused', args: [],
      models: { kind: 'adapter', adapterId: 'catalogue-fixture' }
    }
    const futureCatalogue = { models: ['future'], reasoningByModel: { future: { options: [{ id: 'budget:8192', level: 'high' as const }], default: 'budget:8192' } } }
    const executor = { execute: async () => { throw new Error('unused') } }
    let discoveryFailure = false
    registerAgentAdapter({ id: 'future', createExecutor: () => executor, listModels: async () => futureCatalogue })
    registerAgentAdapter({
      id: 'catalogue-fixture',
      createExecutor: () => executor,
      listModels: async () => {
        if (discoveryFailure) throw new Error('Discovery unavailable')
        return expected
      }
    })
    expect(getAgentAdapter('future').createExecutor(testWorkspace())).toBe(executor)
    expect(await listModels({ ...agent, id: 'future', models: { kind: 'adapter', adapterId: 'future' } }, testWorkspace())).toStrictEqual({ agentId: 'future', ...futureCatalogue })
    expect(() => registerAgentAdapter(getAgentAdapter('future'))).toThrow(/already registered/)
    const unknown = await listModels({ ...agent, id: 'unknown', models: { kind: 'adapter', adapterId: 'unknown' } }, testWorkspace())
    expect(unknown.error!).toMatch(/Unknown agent adapter/)
    expect(unknown.reasoningByModel).toBeUndefined()
    const catalogue = await listModels(agent, testWorkspace())
    expect(catalogue).toStrictEqual({ agentId: agent.id, ...expected })
    discoveryFailure = true
    expect(await listModels(agent, testWorkspace()), 'Cache must retain model metadata').toStrictEqual(catalogue)
    const failed = await listModels({ ...agent, id: 'failure-fixture' }, testWorkspace())
    expect(failed.error).toMatch(/Discovery unavailable/)
    expect(failed.models).toStrictEqual([])
    expect(failed.reasoningByModel).toBeUndefined()
    discoveryFailure = false
    expect(await listModels({ ...agent, id: 'failure-fixture' }, testWorkspace()), 'Failures are not cached').toStrictEqual({ agentId: 'failure-fixture', ...expected })
    expect(await listModels({ ...agent, id: 'static-fixture', models: { kind: 'static', models: ['gpt-5'] } }, testWorkspace())).toStrictEqual({
      agentId: 'static-fixture', models: ['gpt-5']
    })
    const codex = { ...agent, id: 'codex-fixture', command: process.execPath, args: [join(process.cwd(), 'tests/fixtures/codex-app-server.cjs'), 'models', join(directory, 'codex.jsonl')], models: { kind: 'adapter' as const, adapterId: 'codex' } }
    const codexModels = await listModels(codex, testWorkspace())
    expect(codexModels.models).toStrictEqual(['reasoner', 'plain'])
    expect(codexModels.displayByModel).toStrictEqual({
      reasoner: { name: 'Reasoner 5.1', resolvedModel: 'reasoner' },
      plain: { name: 'Plain 1', resolvedModel: 'plain' }
    })
    expect(codexModels.reasoningByModel?.reasoner).toStrictEqual({
      options: [
        { id: 'minimal', level: 'fast', description: 'Quick answers' },
        { id: 'low', level: 'low', description: 'Favors speed' },
        { id: 'medium', level: 'medium', description: 'Balances speed and reasoning depth' },
        { id: 'high', level: 'high', description: 'Greater reasoning depth for complex problems' },
        { id: 'xhigh', level: 'xhigh', description: 'Extra high reasoning' },
        { id: 'max', level: 'max', description: 'Maximum possible reasoning' },
        { id: 'future-effort', level: 'future-effort', description: 'New provider option' },
        { id: 'ultra', level: 'ultra', description: 'Automatic task delegation' },
        { id: 'persistent', level: 'persistent', description: 'Long-running tasks' }
      ],
      default: 'future-effort'
    })
    expect(codexModels.reasoningByModel?.plain.options).toStrictEqual([])
    const codexError = await listModels({ ...codex, id: 'codex-error', args: [codex.args[0], 'models-error', codex.args[2]] }, testWorkspace())
    expect(codexError.error!).toMatch(/Discovery unavailable/)
    expect(codexError.reasoningByModel).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('coalesces concurrent catalogue discovery and reuses reasoning metadata', async () => {
  vi.resetModules()
  onTestCleanup(() => { vi.resetModules() })
  const { registerAgentAdapter } = await import('../apps/server/src/agents/adapters')
  const { listModels } = await import('../apps/server/src/agents/models')
  let respond!: (catalogue: ProviderModelList) => void
  const discover = vi.fn(() => new Promise<ProviderModelList>((resolve) => { respond = resolve }))
  registerAgentAdapter({ id: 'coalesced', createExecutor: () => { throw new Error('unused') }, listModels: discover })
  const agent: AgentDefinition = {
    id: 'coalesced', label: 'Coalesced', description: '', command: 'unused', args: [],
    models: { kind: 'adapter', adapterId: 'coalesced' }
  }

  const first = listModels(agent, testWorkspace())
  const second = listModels(agent, testWorkspace())
  expect(second).toBe(first)
  expect(discover).toHaveBeenCalledTimes(1)
  respond({ agentId: 'coalesced', ...expected })
  const catalogue = await first
  expect(await second).toStrictEqual(catalogue)
  expect(await listModels(agent, testWorkspace())).toStrictEqual(catalogue)
  expect(catalogue.reasoningByModel).toStrictEqual(expected.reasoningByModel)
  expect(catalogue.displayByModel).toStrictEqual(expected.displayByModel)
  expect(discover).toHaveBeenCalledTimes(1)
})
