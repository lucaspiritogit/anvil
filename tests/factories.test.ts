import { setStageModel, setWorkerModel } from '../apps/server/src/factory-edits'
import { expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FactoryChanged, FactoryDocument, FactoryInspection, FactoryLibrary, FactoryProposal } from '@anvil/protocol/factories'
import { sessionRequest } from '../apps/server/src/tasks/factory-run'
import { registerFactoryHandlers } from '../apps/server/src/factories'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'

function setup(home = mkdtempSync(join(process.env.ANVIL_TEST_HOME!, 'ofs-'))) {
  const registry = createHandlerRegistry()
  for (const id of ['one', 'two']) mkdirSync(join(home, id), { recursive: true })
  const changes: FactoryChanged[] = []
  registerFactoryHandlers(registry, home, id => join(home, id), undefined, { workspaces: () => ['one', 'two'], changed: change => changes.push(change) })
  const invoke = registry.invoke
  const list = (workspace = 'one') => invoke('factories:list', workspace) as FactoryLibrary
  const get = (id: string) => invoke('factories:get', { id }) as FactoryDocument
  return { invoke, get, list, changes, home, root: join(home, 'factories') }
}

test('seeds once without replacing user files or activating a factory', () => {
  const { list, get, home, root } = setup()
  expect(list().items.map(i => i.name)).toEqual(['Builder', 'Factory'])
  expect(list().active).toBeNull()
  expect(get('builder').errors).toEqual([])
  const factory = get('factory')
  expect(factory.errors).toEqual([])
  expect(factory.blueprint?.stages.verify.worker).toBe('checker')
  expect(Object.keys(factory.files).some(p => p.startsWith('scorers/'))).toBe(false)
  rmSync(join(root, 'builder'), { recursive: true })
  expect(setup(home).list().items).toHaveLength(1)
  const existing = setup()
  mkdirSync(join(existing.root, 'builder'), { recursive: true })
  writeFileSync(join(existing.root, 'builder/factory.yaml'), 'mine')
  expect(existing.get('builder').files['factory.yaml']).toBe('mine')
})

test('create, duplicate, discover, switch and remember by folder per workspace', () => {
  const { list, invoke, get, root, home } = setup()
  const created = invoke('factories:create', { name: 'My factory' }) as FactoryDocument
  expect(created.errors).toEqual([])
  expect(created.id).toBe('my-factory')
  const source = { id: 'factory', revision: get('factory').revision }
  const copy = invoke('factories:create', { name: 'Copy', source }) as FactoryDocument
  expect(copy.blueprint).toEqual(get('factory').blueprint)
  expect(copy.name).toBe('Copy')
  expect(() => invoke('factories:create', { name: 'Copy' })).toThrow(/exists/)
  expect(list().active).toBeNull()
  for (const id of ['copy', 'builder']) {
    invoke('factories:select', { workspaceId: 'one', id, revision: get(id).revision })
    expect(setup(home).list().active).toBe(id)
    expect(list('two').active).toBeNull()
  }
  rmSync(join(root, 'builder'), { recursive: true })
  expect(list().active).toBe('builder')
  expect(list().items.some(item => item.id === 'my-factory')).toBe(true)
})

test('preview, save related files, preserve extensions and protect external edits', () => {
  const { invoke, get, root } = setup()
  const { id, files, revision } = get('builder')
  const edits = {
    'factory.yaml': files['factory.yaml'].replace(/prompt: .+/, 'prompt: { file: stages/new.md }') + 'x-local: { key: value }\n',
    'stages/new.md': 'New prompt'
  }
  const draft = { id, revision, edits }
  expect((invoke('factories:preview', draft) as FactoryInspection).errors).toEqual([])
  expect(get(id).revision).toBe(revision)
  invoke('factories:save', draft)
  expect(get(id).files).toMatchObject(edits)
  const saved = get(id)
  writeFileSync(join(root, id, 'stages/new.md'), 'External change')
  for (const action of ['preview', 'save']) {
    expect(() => invoke('factories:' + action, { ...draft, revision: saved.revision })).toThrow(/changed on disk/)
  }
  expect(get(id).files['stages/new.md']).toBe('External change')
  expect(() => invoke('factories:select', { workspaceId: 'one', id, revision })).toThrow(/changed on disk/)
})

test('schema, frontmatter, references, reachability and unsupported scopes block saving', () => {
  const { invoke, get } = setup()
  const { id, files, revision } = get('builder')
  const yaml = files['factory.yaml']
  for (const value of [
    yaml + 'name: again', yaml.replace('0.2.0', '1.0.0'), yaml + 'unknown: true',
    yaml.replace('to: work', 'to: missing'), yaml.replace('to: end', 'to: work'),
    yaml.replace('worker: builder', 'worker: other'), yaml.replace(/prompt: .+/, 'prompt: { file: ../bad.md }'),
    yaml.replace(/blueprint:[\s\S]+/, 'blueprint: { extends: warp/shared@latest }'),
    yaml.replace(/prompt: .+/, 'start: { to: child }\n      stages: { child: { worker: builder, prompt: Hello, to: end } }')
  ]) {
    expect(() => invoke('factories:save', { id, revision, edits: { 'factory.yaml': value } })).toThrow()
  }
  expect(() => invoke('factories:save', { id, revision, edits: { 'workers/builder/worker.md': 'bad' } })).toThrow(/frontmatter/)
  expect(get(id).revision).toBe(revision)
})

test('reject traversal, symlinks and conflicting edits without touching other files', () => {
  const { get, invoke, home, root } = setup()
  const { id, revision } = get('builder')
  for (const path of ['../bad.md', '/bad.md', '.env', 'nested/../../bad.md', 'bad.js', 'C:\\bad.md', 'FACTORY.yaml']) {
    expect(() => invoke('factories:save', { id, revision, edits: { [path]: 'no' } })).toThrow()
  }
  expect(() => get('..')).toThrow()
  const outside = join(home, 'outside.md')
  writeFileSync(outside, 'original')
  symlinkSync(outside, join(root, id, 'linked.md'))
  expect(() => get(id)).toThrow(/Symlinks/)
  expect(readFileSync(outside, 'utf8')).toBe('original')
  expect(get('factory').errors).toEqual([])
})

test('reads an existing folder, validates a branched start and keeps the active ID on rename', () => {
  const { root, get, list, invoke } = setup()
  const original = get('builder')
  const id = 'Local draft'
  mkdirSync(join(root, id, 'workers', 'builder'), { recursive: true })
  const yaml = original.files['factory.yaml']
    .replace('to: work', 'to: [{ stage: work, when: Ready, x-local: true }]')
    .replace('name: Builder', 'name: Own')
  writeFileSync(join(root, id, 'factory.yaml'), yaml)
  writeFileSync(join(root, id, 'workers/builder/worker.md'), original.files['workers/builder/worker.md'])
  expect(list().items.find(i => i.id === id)?.name).toBe('Own')
  const { revision } = get(id)
  invoke('factories:select', { workspaceId: 'one', id, revision })
  invoke('factories:save', { id, revision, edits: { 'factory.yaml': yaml.replace('name: Own', 'name: Renamed') } })
  expect(list().active).toBe(id)
  expect(get(id).name).toBe('Renamed')
  expect(get(id).blueprint?.start.to).toEqual([{ stage: 'work', when: 'Ready', 'x-local': true }])
})

test('refuses a symlinked library and a linked workspace selection', () => {
  const { home, root, list } = setup()
  symlinkSync(join(home, 'two'), root, 'junction')
  expect(() => list()).toThrow(/symlinks/)
  rmSync(root)
  symlinkSync(join(home, 'two'), join(home, 'one', '.active-factory'), 'junction')
  expect(() => list()).toThrow(/links/)
})

test('round trips model choices and resets without dropping worker instructions or workflow extensions', () => {
  const { get, invoke } = setup()
  const { id, files, revision } = get('factory')
  const path = 'workers/coordinator/worker.md'
  const choice = { agentId: 'claude', model: 'sonnet' }
  const worker = setWorkerModel(files[path], choice)
  expect(worker).toContain('type: claude-code')
  expect(worker).toContain(files[path].split('---\n').at(-1))
  const source = setStageModel(files['factory.yaml'] + 'x-local: keep\n', 'plan', choice)
  const inspect = (yaml: string, text: string) => invoke('factories:preview', {
    id, revision, edits: { 'factory.yaml': yaml, [path]: text }
  }) as FactoryInspection
  expect(inspect(source, worker)).toMatchObject({ errors: [], workerModels: { coordinator: choice } })
  const reset = setStageModel(source, 'plan')
  expect(reset).toContain('x-local: keep')
  const cleared = inspect(reset, setWorkerModel(worker))
  expect(cleared.errors).toEqual([])
  expect(cleared.workerModels?.coordinator).toBeUndefined()
  expect(cleared.blueprint?.stages.plan['x-anvil-model']).toBeUndefined()
  expect(inspect(setStageModel(source, 'plan', { agentId: 'unknown', model: 'x' }), worker).errors).toHaveLength(1)
})

test('only shares valid routing metadata with Auto and refreshes descriptions after edits', () => {
  const { list, invoke, get, root } = setup()
  const builder = get('builder')
  invoke('factories:select', { workspaceId: 'one', id: builder.id, revision: builder.revision })
  invoke('factories:save', { id: builder.id, revision: builder.revision, edits: {
    'factory.yaml': builder.files['factory.yaml'].replace(/^description:.*$/m, 'description: Small isolated changes')
  } })
  writeFileSync(join(root, 'factory/factory.yaml'), 'name: broken')
  const library = list()
  const prompt = sessionRequest('Implement it', { sessionMode: 'auto' }, [], library)
  expect(prompt).toContain('Small isolated changes')
  expect(prompt).toContain('"default":true')
  expect(prompt).not.toContain('"id":"factory"')
  expect(prompt).not.toContain(root)
  expect(sessionRequest('Discuss it', { sessionMode: 'chat' }, [], library)).not.toContain('Available factories')
  expect(sessionRequest('Fix it', { sessionMode: 'factory', factoryId: 'builder' }, [], library)).not.toContain('Available factories')
})

test('balanced model tiers snapshot the workflow and allow one independent verification retry', async () => {
  const { get, invoke } = setup()
  const { setModelStrategy, setStageTier } = await import('../apps/server/src/factory-edits')
  const { prepareFactory, advanceFactory, factoryReadOnly } = await import('../apps/server/src/tasks/factory-run')
  const document = get('factory')
  const cheap = { agentId: 'codex', model: 'cheap' }
  const strong = { agentId: 'claude', model: 'strong' }
  const source = setModelStrategy(document.files['factory.yaml'], {
    profile: 'balanced', economy: cheap, strong, standard: { ...cheap, model: 'standard' }, escalate: true
  })
  const edits = { 'factory.yaml': setStageTier(source, 'verify', 'economy') }
  const saved = invoke('factories:save', { id: document.id, revision: document.revision, edits }) as FactoryDocument
  const run = prepareFactory(saved, { agentId: 'codex', agentLabel: 'Codex' })
  expect(run.assignments).toMatchObject({ triage: cheap, plan: strong, implement: { model: 'standard' }, verify: cheap })
  expect(() => advanceFactory(run, 'ANVIL_ESCALATE 1')).toThrow()
  run.run.stage = 'verify'
  const retry = advanceFactory(run, 'Test failed\nANVIL_ESCALATE 1')
  expect(retry.history).toEqual(['verify: Test failed'])
  expect(retry.assignments?.verify).toMatchObject(strong)
  expect(factoryReadOnly(retry)).toBe(true)
  expect(() => advanceFactory(retry, 'ANVIL_ESCALATE 1')).toThrow()
})

test('edits models, strategy and description for any client without saving', () => {
  const { get, invoke } = setup()
  const { files, revision } = get('factory')
  const model = { agentId: 'claude', model: 'sonnet' }
  const edit = (changes: unknown[], source = files) => invoke('factories:edit', { files: source, changes }) as FactoryProposal
  const edited = edit([
    { kind: 'description', description: 'Large changes' }, { kind: 'stage-model', stage: 'plan', model },
    { kind: 'worker-model', worker: 'coordinator', model }, { kind: 'strategy', strategy: { profile: 'balanced', strong: model } },
    { kind: 'stage-tier', stage: 'verify', tier: 'economy' }
  ])
  expect(edited).toMatchObject({ errors: [], description: 'Large changes', workerModels: { coordinator: model } })
  expect(edited.blueprint).toMatchObject({ 'x-anvil-strategy': { profile: 'balanced', strong: model }, stages: { plan: { 'x-anvil-model': model }, verify: { 'x-anvil-tier': 'economy' } } })
  expect(get('factory').revision).toBe(revision)
  const cleared = edit([{ kind: 'stage-model', stage: 'plan' }, { kind: 'stage-tier', stage: 'verify' }], edited.files)
  expect(cleared.blueprint?.stages.plan['x-anvil-model']).toBeUndefined()
  expect(() => edit([{ kind: 'stage-model', stage: 'missing', model }])).toThrow(/Unknown stage/)
  expect(() => edit([{ kind: 'worker-model', worker: '../../x', model }])).toThrow(/Missing file/)
})

test('deletes only the version the client saw, clears active choices and tells clients', () => {
  const { get, invoke, list, changes, root } = setup()
  const { revision } = get('builder')
  for (const workspaceId of ['one', 'two']) invoke('factories:select', { workspaceId, id: workspaceId === 'one' ? 'builder' : 'factory', revision: get(workspaceId === 'one' ? 'builder' : 'factory').revision })
  expect(changes).toEqual([{ id: 'builder', workspaceId: 'one' }, { id: 'factory', workspaceId: 'two' }])
  writeFileSync(join(root, 'builder/notes.md'), 'External')
  expect(() => invoke('factories:delete', { id: 'builder', revision })).toThrow(/changed on disk/)
  expect(() => invoke('factories:delete', { id: '../one', revision })).toThrow()
  invoke('factories:delete', { id: 'builder', revision: get('builder').revision })
  expect(list()).toMatchObject({ active: null, items: [{ id: 'factory' }] })
  expect(list('two').active).toBe('factory')
  expect(readdirSync(root).filter(name => name.startsWith('.deleted'))).toEqual([])
  expect(changes.at(-1)).toEqual({ id: 'builder' })
})
