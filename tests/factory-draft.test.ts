import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { FactoryDocument, FactoryInspection, FactoryLibrary, FactoryProposal } from '@anvil/protocol/factories'
import { registerFactoryHandlers } from '../apps/server/src/factories'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { testWorkspace } from './workspace-fixture'

const design = {
  name: 'Double review', description: 'Use for risky bug fixes: two reviews.', foreman: 'lead', start: 'triage',
  workers: {
    lead: { role: 'foreman', description: 'Finds the cause.', instructions: 'Cite evidence: file and line.' },
    fixer: { role: 'implement', description: 'Fixes it.', instructions: 'Stay in scope.' }
  },
  stages: {
    triage: { worker: 'lead', prompt: 'Find the cause.', to: 'fix' },
    fix: { worker: 'fixer', prompt: 'Fix the cause.', to: 'end' }
  }
}

function setup(replies: string[]) {
  const home = mkdtempSync(join(process.env.ANVIL_TEST_HOME!, 'factory-draft-'))
  mkdirSync(join(home, 'one'))
  const calls: { prompt: string; cwd: string; model?: string; reasoningEffort?: string }[] = []
  const registry = createHandlerRegistry()
  registerFactoryHandlers(registry, home, id => join(home, id), {
    workspace: testWorkspace,
    agentProcesses: { generateText: async options => { calls.push(options); return replies.shift()! } }
  })
  const generate = (prompt = 'Review twice') => registry.invoke('factories:generate', {
    workspaceId: 'one', prompt, agentId: 'codex', model: 'fast', reasoningEffort: 'low'
  }) as Promise<FactoryProposal>
  return { invoke: registry.invoke, generate, calls, home }
}

test('previews a generated factory without saving it, then installs the files', async () => {
  const { invoke, generate, calls, home } = setup(['```json\n' + JSON.stringify(design) + '\n```'])
  const proposal = await generate()
  expect(proposal.errors).toEqual([])
  expect(proposal.blueprint?.stages.fix.worker).toBe('fixer')
  expect(proposal.defaultModel).toBeUndefined()
  expect(proposal.files['workers/lead/worker.md']).toContain('workerRole: foreman')
  expect(calls).toMatchObject([{ model: 'fast', reasoningEffort: 'low' }])
  expect(calls[0].prompt).toContain('Review twice')
  expect(existsSync(calls[0].cwd)).toBe(false)
  expect(existsSync(join(home, 'factories/double-review'))).toBe(false)

  const files = { ...proposal.files, 'factory.yaml': proposal.files['factory.yaml'].replace('Fix the cause.', 'Fix only the cause.') }
  expect((invoke('factories:inspect', { files }) as FactoryInspection).errors).toEqual([])
  const saved = invoke('factories:install', { files }) as FactoryDocument
  expect(saved.id).toBe('double-review')
  expect(saved.files).toEqual(files)
  expect((invoke('factories:list', 'one') as FactoryLibrary).items.map(item => item.id)).toContain('double-review')
  expect(() => invoke('factories:install', { files })).toThrow(/already exists/)
})

test('retries an invalid reply once with its errors and avoids names in use', async () => {
  const broken = { ...design, stages: { ...design.stages, fix: { ...design.stages.fix, to: 'missing' } } }
  const { generate, calls } = setup([JSON.stringify(broken), JSON.stringify({ ...design, name: 'Builder' })])
  const proposal = await generate()
  expect(calls[1].prompt).toContain('Invalid destination missing')
  expect(proposal.name).toBe('Builder 2')

  const failed = setup(['I cannot do that.', JSON.stringify({ ...design, workers: { '../lead': design.workers.lead } })])
  await expect(failed.generate()).rejects.toThrow(/did not return a valid factory/)
  expect(failed.calls).toHaveLength(2)
})

test('changes only the files the agent returns and keeps the rest', async () => {
  const first = setup([JSON.stringify(design)])
  const { files } = await first.generate()
  const current = { ...files, 'factory.yaml': '# keep me\n' + files['factory.yaml'] }
  const yaml = current['factory.yaml'].replace('Fix the cause.', 'Fix the cause and add a test.')
  const worker = files['workers/fixer/worker.md']
  const reply = (edits: Record<string, string>) => JSON.stringify({ summary: 'Asks for a test.', files: edits })
  const { invoke, calls } = setup([reply({ '../escape.md': 'x' }), reply({ 'factory.yaml': yaml })])
  const change = (input: object) => invoke('factories:generate', { workspaceId: 'one', prompt: 'Add a test', agentId: 'codex', files: current, ...input }) as Promise<FactoryProposal>
  const proposal = await change({})
  expect(proposal).toMatchObject({ summary: 'Asks for a test.', errors: [], files: { 'factory.yaml': yaml, 'workers/fixer/worker.md': worker } })
  expect(Object.keys(proposal.files)).toEqual(Object.keys(current))
  expect(calls).toHaveLength(2)
  expect(calls[0].prompt).toContain('# keep me')
  await expect(change({ files: { '../escape.md': 'x' } })).rejects.toThrow()
})

test('rejects unsafe or invalid files on install and blank requests', async () => {
  const { invoke, generate } = setup([JSON.stringify(design)])
  const { files } = await generate()
  expect(() => invoke('factories:install', { files: { ...files, '../escape.md': 'x' } })).toThrow()
  expect(() => invoke('factories:install', { files: { 'factory.yaml': 'name: Broken' } })).toThrow()
  expect(() => generate(' ')).toThrow(/nonempty/)
})
