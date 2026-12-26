import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import Ajv from 'ajv/dist/2020.js'
import formats from 'ajv-formats'
import { parse } from 'yaml'
import { getAgent } from './agents/registry'
import { factoryRoutes, sliceStage, type FactoryBlueprint, type FactoryFiles, type FactoryInspection, type FactoryModel } from '@anvil/protocol/factories'

type Repository = { owner: string; name: string }
type ModelSettings = {
  model?: string | null
  harness?: { type?: string | null; model?: string | null; reasoningLevel?: string | null }
}
type Manifest = {
  name: string
  description?: string
  repositories: Repository[]
  workerDefaults: ModelSettings & { runner?: string }
  blueprint?: FactoryBlueprint & { extends?: string }
}
type Worker = ModelSettings & {
  workerRole?: string
  extends?: string
  spawnableBy?: string[]
  runner?: string
  requiredRepos?: Repository[]
}

const resources: [RegExp, string][] = [
  [/^factory\.yaml$/, 'factory'],
  [/^workers\/[^/]+\/worker\.md$/, 'worker'],
  [/^automations\/[^/]+\/automation\.md$/, 'automation'],
  [/^scorers\/[^/]+\/scorer\.md$/, 'scorer'],
  [/^runners\/[^/]+\.yaml$/, 'runner'],
  [/^webhooks\/[^/]+\.yaml$/, 'webhook'],
  [/^benchmarks\/[^/]+\/suite\.yaml$/, 'benchmark-suite'],
  [/^benchmarks\/[^/]+\/tasks\/[^/]+\.yaml$/, 'benchmark-task']
]

let validator: Ajv | undefined

function schemas(): Ajv {
  if (validator) return validator
  const ajv = new Ajv({ strict: false, ownProperties: true })
  formats(ajv)
  const folder = join(__dirname, 'ofs', 'schemas')
  for (const file of readdirSync(folder)) {
    ajv.addSchema(JSON.parse(readFileSync(join(folder, file), 'utf8')), file)
  }
  return validator = ajv
}

function resource(type: string, raw: string): unknown {
  if (['worker', 'automation', 'scorer'].includes(type)) {
    const match = raw.replaceAll('\r\n', '\n').match(/^---\n([\s\S]*?)^---(?:\n|$)([\s\S]*)$/m)
    if (match?.index !== 0) throw Error('Expected YAML frontmatter between --- lines')
    if (type === 'scorer' && !match[2].trim()) throw Error('Missing rubric')
    raw = match[1].trim() || '{}'
  }
  const data = parse(raw, { maxAliasCount: 0 })
  const ajv = schemas()
  if (!ajv.validate(type + '.schema.json', data)) {
    const error = ajv.errors![0]
    throw Error([error.instancePath, error.message, error.params.additionalProperty, error.params.allowedValue].filter(Boolean).join(' '))
  }
  return data
}

function configuredModel(settings: ModelSettings, defaults?: ModelSettings): FactoryModel | undefined {
  const harness = settings.harness
  const type = harness?.type ?? defaults?.harness?.type ?? 'codex'
  const agentId = type === 'claude-code' ? 'claude' : type
  const inherited = type === defaults?.harness?.type ? defaults?.harness?.model ?? defaults?.model : undefined
  const model = settings.model ?? harness?.model ?? (harness?.type || harness?.reasoningLevel ? inherited : undefined)
  if (!model) return undefined
  const reasoningEffort = harness?.reasoningLevel
  return { agentId, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

function validateModel(value: unknown, path: string, errors: string[]) {
  const selection = value as Partial<FactoryModel> | null
  if (!selection || !getAgent(selection.agentId ?? '') ||
    typeof selection.model !== 'string' || !selection.model.trim() || selection.model.length > 512 ||
    (selection.reasoningEffort !== undefined && (typeof selection.reasoningEffort !== 'string' || !selection.reasoningEffort.trim()))) {
    errors.push(path + ' · Choose a supported provider and a non-empty model')
  }
}

function sliceErrors(blueprint: FactoryBlueprint): string[] {
  const stages = Object.entries(blueprint.stages)
  const marked = stages.filter(([, stage]) => stage['x-anvil-slices'] !== undefined)
  const invalid = marked.filter(([, stage]) => typeof stage['x-anvil-slices'] !== 'boolean')
  if (invalid.length) return invalid.map(([id]) => id + ' · x-anvil-slices must be true or false')
  const planning = sliceStage(blueprint)
  if (!planning) return []
  if (marked.filter(([, stage]) => stage['x-anvil-slices']).length > 1) return ['Only one stage can plan slices']
  const errors: string[] = []
  const stage = blueprint.stages[planning]
  const labelled = (id: string, label: string) => factoryRoutes(blueprint.stages[id].to).find(route => route['x-anvil-label'] === label)
  if (!Object.values(stage.gates ?? {}).some(gate => !gate.when && gate['x-anvil-kind'] !== 'question')) {
    errors.push(planning + ' · Slices need an approval gate without a condition')
  }
  const building = labelled(planning, 'Approved')?.stage
  if (!building || building === 'end' || building === planning) return [...errors, planning + ' · Slices need a route labelled Approved to a building stage']
  const checks = stages.filter(([id]) => labelled(id, 'Verified'))
  if (!checks.length) errors.push(planning + ' · Slices need a later stage with a route labelled Verified')
  for (const [id] of checks) {
    if (labelled(id, 'Defects')?.stage !== building) errors.push(id + ' · Add a route labelled Defects to ' + building)
    if (labelled(id, 'Scope changed')?.stage !== planning) errors.push(id + ' · Add a route labelled Scope changed to ' + planning)
  }
  const reached = new Set([building])
  for (const id of reached) {
    if (id === planning || !Object.hasOwn(blueprint.stages, id)) continue
    for (const route of factoryRoutes(blueprint.stages[id].to)) {
      if (route['x-anvil-label'] === 'Verified') continue
      if (route.stage === 'end') errors.push(id + ' · Only a route labelled Verified can finish work planned in slices')
      reached.add(route.stage)
    }
  }
  return errors
}

export function inspectFactory(files: FactoryFiles): FactoryInspection {
  const errors: string[] = []
  const workers = new Map<string, Worker>()
  let config: Manifest | undefined
  for (const [path, raw] of Object.entries(files)) {
    const type = resources.find(([pattern]) => pattern.test(path))?.[1]
    try {
      if (!type) {
        if (/\.ya?ml$/i.test(path)) parse(raw, { maxAliasCount: 0 })
        continue
      }
      const data = resource(type, raw)
      if (type === 'factory') config = data as Manifest
      if (type === 'worker') workers.set(path.split('/')[1], data as Worker)
    } catch (error) {
      errors.push(path + ' · ' + (error as Error).message)
    }
  }
  if (!Object.hasOwn(files, 'factory.yaml')) errors.push('Missing factory.yaml')
  const foremen = [...workers.keys()].filter(id => workers.get(id)?.workerRole === 'foreman')
  if (foremen.length !== 1) errors.push('Define exactly one foreman in workers/')
  if (!config) return { errors }
  const { name, description, blueprint } = config
  const defaultModel = configuredModel(config.workerDefaults)
  if (defaultModel) validateModel(defaultModel, 'workerDefaults', errors)
  const workerModels: Record<string, FactoryModel> = Object.create(null)
  for (const [id, worker] of workers) {
    const model = configuredModel(worker, config.workerDefaults)
    if (model) {
      validateModel(model, id, errors)
      workerModels[id] = model
    }
    if (worker.extends) errors.push(id + ' · Imported workers are unsupported')
    if (blueprint && worker.spawnableBy) errors.push(id + ' · Remove spawnableBy when using a blueprint')
    const runner = worker.runner ?? config.workerDefaults.runner
    if (runner && !Object.hasOwn(files, 'runners/' + runner + '.yaml')) errors.push(id + ' · Missing runner ' + runner)
    for (const repo of worker.requiredRepos ?? []) {
      if (!config.repositories.some(r => r.owner === repo.owner && r.name === repo.name)) {
        errors.push(id + ' · Missing repository ' + repo.owner + '/' + repo.name)
      }
    }
  }
  if (!blueprint || blueprint.extends) {
    errors.push(blueprint ? 'Imported blueprints are unsupported' : 'Define a local blueprint in factory.yaml')
    return { name, description, errors }
  }
  if (foremen[0] !== blueprint.worker) errors.push('The blueprint worker must be the foreman')
  const strategy = blueprint['x-anvil-strategy']
  if (strategy !== undefined) {
    if (!strategy || !['custom', 'economy', 'balanced', 'quality'].includes(strategy.profile) ||
      (strategy.escalate !== undefined && typeof strategy.escalate !== 'boolean') ||
      (strategy.escalate && !strategy.strong)) {
      errors.push('Invalid factory model strategy')
    } else {
      for (const tier of ['economy', 'standard', 'strong'] as const) {
        if (strategy[tier] !== undefined) validateModel(strategy[tier], tier, errors)
      }
    }
  }
  const graph = new Map(Object.entries(blueprint.stages))
  for (const [id, stage] of graph) {
    const tier = stage['x-anvil-tier']
    if (tier !== undefined && !['economy', 'standard', 'strong'].includes(tier)) errors.push(id + ' · Invalid model tier')
    if (stage['x-anvil-model'] !== undefined) validateModel(stage['x-anvil-model'], id, errors)
    if (!stage.prompt) errors.push(id + ' · Nested or imported stages are unsupported')
    else if (typeof stage.prompt !== 'string' && !Object.hasOwn(files, stage.prompt.file)) {
      errors.push(id + ' · Missing prompt ' + stage.prompt.file)
    }
    if (stage.worker && !workers.has(stage.worker)) errors.push(id + ' · Missing local worker ' + stage.worker)
  }
  errors.push(...sliceErrors(blueprint))
  const routes = new Map([['start', blueprint.start], ...graph] as const)
  for (const [id, stage] of routes) {
    for (const edge of factoryRoutes(stage.to)) {
      if (!graph.has(edge.stage) && (edge.stage !== 'end' || id === 'start')) {
        errors.push(id + ' · Invalid destination ' + edge.stage)
      }
    }
  }
  const seen = new Set(['start'])
  for (const id of seen) {
    const stage = routes.get(id)
    if (stage) for (const edge of factoryRoutes(stage.to)) seen.add(edge.stage)
  }
  if (!seen.has('end')) errors.push('End is unreachable from Start')
  return { name, description, defaultModel, workerModels, blueprint: errors.length ? undefined : blueprint, errors }
}
