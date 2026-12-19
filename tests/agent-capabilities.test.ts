import { expect, test } from 'vitest'
import { agentCapabilities, providerProtocols } from '@anvil/protocol/agent-capabilities'
import { BUILTIN_AGENTS } from '../apps/server/src/agents/registry'
import { getAgentAdapter } from '../apps/server/src/agents/adapters'
import { testWorkspace } from './workspace-fixture'

test('the provider registry, discovery API and executors agree on advertised capabilities', async () => {
  expect(BUILTIN_AGENTS.map(agent => agent.id).sort()).toEqual(Object.keys(providerProtocols).sort())
  for (const agent of BUILTIN_AGENTS) {
    const capabilities = agentCapabilities(agent)
    expect(capabilities).toEqual(agentCapabilities(agent.id))
    expect(agent.models).toEqual({ kind: 'adapter', adapterId: agent.id })
    expect(capabilities).toMatchObject({
      steering: true, resume: true, imageInput: true, crew: true,
      streamingUsage: true, cachedTokenUsage: true, dynamicTools: true,
      readOnlyChat: agent.id !== 'antigravity', readOnlyLead: agent.id === 'codex',
      compaction: agent.id !== 'antigravity', cachedInputIncluded: agent.id === 'codex',
      nativeFork: false, nativeRollback: false
    })
    const client = getAgentAdapter(agent.id).createExecutor(testWorkspace())
    try {
      expect(client.steer).toBeTypeOf('function')
      if (capabilities.compaction) expect(client.compact).toBeTypeOf('function')
    } finally {
      await client.close?.()
    }
  }
})

test('unknown providers default to CLI capabilities and explicit runtime limits take precedence', () => {
  const cli = { id: 'custom', command: 'custom', args: [], description: '', label: 'Custom' }
  expect(agentCapabilities('constructor')).toEqual(agentCapabilities())
  expect(agentCapabilities(cli)).toMatchObject({ resume: false, readOnlyChat: false, imageInput: false, crew: false })
  expect(agentCapabilities({ ...cli, resumeArgs: ['resume'] }).resume).toBe(true)
  expect(agentCapabilities({ ...BUILTIN_AGENTS[0], supportsSteering: false, supportsCompaction: false }))
    .toMatchObject({ resume: true, steering: false, compaction: false })
})
