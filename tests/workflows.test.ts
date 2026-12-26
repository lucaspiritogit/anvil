import { expect, test } from 'vitest'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import { applyWorkflow } from '../apps/server/src/handlers/workflows'

const plain = { agentId: 'codex', model: 'gpt', projectId: 'p', prompt: 'Fix it' }
const apply = (input: Partial<IpcRequests['tasks:start']>) => applyWorkflow({ ...plain, ...input })

test('the server turns one workflow name into an agent or factory run', () => {
  expect(apply({})).toEqual(plain)
  expect(apply({ workflow: 'agent' })).toEqual(plain)
  expect(apply({ workflow: 'default' })).toEqual(plain)
  expect(apply({ workflow: 'factory:builder' })).toEqual({ ...plain, factoryId: 'builder' })
})

test('crews cannot be started by name or by prefix', () => {
  expect(apply({ workflow: 'default', prompt: '/council Fix it' })).toEqual({ ...plain, prompt: '/council Fix it' })
  for (const workflow of ['auto', 'council', 'builder-verifier', 'preset:Mine']) expect(() => apply({ workflow })).toThrow('Choose a single agent or a factory')
})

test('a workflow is refused next to another choice or in a session', () => {
  expect(() => apply({ workflow: 'agent', kind: 'session' })).toThrow('Sessions choose their own workflow')
  expect(() => apply({ workflow: 'agent', factoryId: 'builder' })).toThrow('Choose one workflow')
})
