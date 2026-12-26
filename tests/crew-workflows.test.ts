import { expect, test } from 'vitest'
import { DEFAULT_CREW_DEFAULTS, normalizeCrewDefaults, resolveCrewRequest, type CrewDefaults, type CrewSeat } from '@anvil/protocol/crews'
import type { AgentDefinition } from '@anvil/protocol/types'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import { applyWorkflow } from '../apps/server/src/handlers/workflows'

const seat: CrewSeat = { agentId: 'codex', model: 'gpt', reasoningEffort: 'high' }
const claude: CrewSeat = { agentId: 'claude', model: 'opus' }
const defaults = (value: unknown): CrewDefaults => normalizeCrewDefaults(value)
const custom = defaults({
  workflow: { roles: { reviewer: [claude] } }, defaultWorkflow: 'preset:Mine',
  presets: [{ name: 'Mine', pattern: 'builder-verifier', workflow: { roles: { builder: [claude], verifier: [claude] }, maxRounds: 2 } }]
})

test('a task without crew settings keeps the picked agent', () => {
  expect(resolveCrewRequest({ prompt: 'Fix it', seat, defaults: DEFAULT_CREW_DEFAULTS })).toEqual({ prompt: 'Fix it', seat, configured: false, prefixed: false })
})

test('a prefix picks the pattern, leaves the prompt and fills empty roles with the picked agent', () => {
  const council = resolveCrewRequest({ prompt: ' /council  Pick one', seat, defaults: DEFAULT_CREW_DEFAULTS })
  expect(council).toMatchObject({ prompt: 'Pick one', prefixed: true, crew: { pattern: 'council', workflow: { roles: { seat: [seat, seat], juror: [seat], builder: [seat], orchestrator: [seat] } } } })
  expect(resolveCrewRequest({ prompt: '/councils Pick', seat, defaults: DEFAULT_CREW_DEFAULTS }).prefixed).toBe(false)
  expect(resolveCrewRequest({ prompt: '/council Pick', seat, defaults: DEFAULT_CREW_DEFAULTS, unavailable: 'no' })).toMatchObject({ prompt: '/council Pick', prefixed: false })
})

test('a saved default workflow brings its builder and limits, and a prefix keeps them', () => {
  const request = { prompt: 'Fix it', selection: custom.defaultWorkflow, seat, defaults: custom }
  expect(resolveCrewRequest(request)).toMatchObject({ seat: claude, configured: true, crew: { pattern: 'builder-verifier', workflow: { maxRounds: 2, roles: { builder: [claude] } } } })
  expect(resolveCrewRequest({ ...request, prompt: '/best-of Fix it' })).toMatchObject({ prompt: 'Fix it', crew: { pattern: 'best-of-n', workflow: { maxRounds: 2, roles: { candidate: [seat, seat] } } } })
  expect(resolveCrewRequest({ ...request, selection: 'single' }).crew).toMatchObject({ pattern: 'single', workflow: { roles: { builder: [seat], reviewer: [claude] } } })
})

const agent = (executionProtocol: string) => ({ id: 'codex', label: 'Codex', executionProtocol }) as unknown as AgentDefinition
const apply = (input: Partial<IpcRequests['tasks:start']>, options: { defaults?: CrewDefaults; protocol?: string; isRepository?: boolean } = {}) =>
  applyWorkflow({ agentId: 'codex', model: 'gpt', projectId: 'p', prompt: 'Fix it', ...input }, {
    defaults: options.defaults ?? DEFAULT_CREW_DEFAULTS, agent: agent(options.protocol ?? 'codex-app-server'), isRepository: options.isRepository ?? true
  })

test('the server turns one workflow name into an agent, crew or factory run', () => {
  const plain = { agentId: 'codex', projectId: 'p', prompt: 'Fix it' }
  expect(apply({ prompt: '/council x' })).toEqual({ ...plain, model: 'gpt', prompt: '/council x' })
  expect(apply({ workflow: 'agent' }, { defaults: custom })).toEqual({ ...plain, model: 'gpt' })
  expect(apply({ workflow: 'default' }, { defaults: custom })).toMatchObject({ agentId: 'claude', model: 'opus', crew: { pattern: 'builder-verifier' } })
  expect(apply({ workflow: 'lanes' })).toMatchObject({ crew: { pattern: 'lanes' } })
  expect(apply({ workflow: 'factory:builder' })).toEqual({ ...plain, model: 'gpt', factoryId: 'builder' })
  expect(apply({ workflow: 'factory:builder', prompt: '/verify Fix it' })).toMatchObject({ prompt: 'Fix it', crew: { pattern: 'builder-verifier' } })
  expect(apply({ workflow: 'factory:builder', prompt: '/verify Fix it' })).not.toHaveProperty('factoryId')
})

test('the server explains a crew it cannot start and never drops an explicit choice', () => {
  expect(() => apply({ workflow: 'lanes', projectId: undefined })).toThrow('Crews need a project')
  expect(() => apply({ workflow: 'lanes', checkoutMode: 'local' }, { isRepository: false })).toThrow('Crews need a Git repository')
  expect(() => apply({ workflow: 'lanes' }, { protocol: 'antigravity-cli' })).toThrow('cannot run in a crew')
  expect(apply({ workflow: 'default', projectId: undefined }, { defaults: custom })).not.toHaveProperty('crew')
  expect(() => apply({ workflow: 'preset:Gone' })).toThrow('Unknown workflow')
  expect(() => apply({ workflow: 'agent', kind: 'session' })).toThrow('Sessions start their own crews')
  expect(() => apply({ workflow: 'agent', factoryId: 'builder' })).toThrow('Choose one workflow')
  expect(() => apply({ workflow: 'agent', prompt: '/council ' })).toThrow('after the prefix')
})
