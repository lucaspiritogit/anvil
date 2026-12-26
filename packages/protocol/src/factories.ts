export type FactoryFiles = Record<string, string>
export type FactoryRoutes = string | { stage: string; when: string; 'x-anvil-label'?: unknown }[]
export type FactoryModel = {
  agentId: string
  model: string
  reasoningEffort?: string
}
export type ModelTier = 'economy' | 'standard' | 'strong'
export interface ModelStrategy {
  profile: 'custom' | 'economy' | 'balanced' | 'quality'
  economy?: FactoryModel
  standard?: FactoryModel
  strong?: FactoryModel
  escalate?: boolean
}
export type FactoryStage = {
  'x-anvil-tier'?: ModelTier
  'x-anvil-model'?: FactoryModel
  'x-anvil-slices'?: boolean
  worker: string
  displayName?: string
  prompt: string | { file: string }
  inputs?: string
  outputs?: string
  gates?: Record<string, { when?: string; prompt: string; outputs: string; 'x-anvil-kind'?: 'approval' | 'question' }>
  to: FactoryRoutes
}
export type FactoryBlueprint = {
  'x-anvil-strategy'?: ModelStrategy
  worker: string
  start: { to: FactoryRoutes }
  stages: Record<string, FactoryStage>
}
export type FactoryInspection = {
  name?: string
  description?: string
  defaultModel?: FactoryModel
  workerModels?: Record<string, FactoryModel>
  blueprint?: FactoryBlueprint
  errors: string[]
}
export type FactoryDocument = FactoryInspection & { id: string; revision: string; files: FactoryFiles }
/** A way to run a new task. Its id goes into tasks:start as the workflow. */
export interface WorkflowOption {
  id: string
  kind: 'agent' | 'factory'
  label: string
  description: string
  error?: string
}
export interface WorkflowOptions {
  selected: string
  options: WorkflowOption[]
}
export type FactoryLibrary = {
  root: string
  active: string | null
  items: { id: string; name: string; description?: string; stages: number; error?: string }[]
}
export type FactoryVersion = { id: string; revision: string }
export type FactoryDraft = FactoryVersion & { edits: FactoryFiles }
export type FactoryCreation = { name: string; source?: FactoryVersion }
export type FactoryGeneration = { workspaceId: string; prompt: string; agentId: string; model?: string; reasoningEffort?: string; files?: FactoryFiles }
export type FactoryProposal = FactoryInspection & { files: FactoryFiles; summary?: string }
export type FactoryEdit =
  | { kind: 'description'; description: string }
  | { kind: 'strategy'; strategy: ModelStrategy }
  | { kind: 'stage-model'; stage: string; model?: FactoryModel }
  | { kind: 'stage-tier'; stage: string; tier?: ModelTier }
  | { kind: 'worker-model'; worker: string; model?: FactoryModel }
export type FactoryChanged = { id: string; workspaceId?: string }

export function factoryRoutes(to: FactoryRoutes) {
  return typeof to === 'string' ? [{ stage: to, when: '' }] : to
}

export interface SessionRouting {
  sessionMode?: 'auto' | 'chat' | 'factory'
  factoryId?: string
}

export function sliceStage(blueprint: FactoryBlueprint): string | undefined {
  return Object.keys(blueprint.stages).find(id => blueprint.stages[id]['x-anvil-slices'] === true)
}

export type GateDecision = 'approve' | 'revise' | 'stop'

export interface FactorySlice {
  title: string
  status: 'approved' | 'done' | 'omitted'
}

export interface SlicePlan {
  included: string[]
  omitted: string[]
  replaced?: { title: string; by: string[] }[]
}

export interface FactoryRun extends FactoryVersion {
  projectName?: string
  dependsOn?: string[]
  dependencyHeads?: Record<string, string>
  name: string
  stage: string
  attemptCount?: number
  iterations?: number
  escalatedStage?: string
  worker?: string
  assignment?: string
  routingReason?: string
  routingSource?: 'auto' | 'manual' | 'default'
  waitingFor?: string
  gateKind?: 'approval' | 'question'
  planRevision?: { gate: string; original: string; previous?: string }
  slicePlan?: SlicePlan | 'unstated'
  slices?: FactorySlice[]
  sliceFixes?: number
}

export function leftOutOfPlan(run: Pick<FactoryRun, 'slicePlan' | 'slices'>): string[] {
  const plan = run.slicePlan
  if (!plan) return []
  const { included, omitted, replaced = [] }: SlicePlan = plan === 'unstated' ? { included: [], omitted: [] } : plan
  const stated = new Set([...included, ...omitted, ...replaced.map(entry => entry.title)].map(title => title.toLowerCase()))
  const missing = run.slices?.filter(slice => slice.status !== 'done' && !stated.has(slice.title.toLowerCase())) ?? []
  return [...omitted, ...missing.map(slice => slice.title)]
}

export interface FactoryExecution {
  attempts?: FactoryAttempt[]
  sharedContext?: string
  run: FactoryRun
  blueprint: FactoryBlueprint
  workers: Record<string, string>
  assignments?: Record<string, { agentId: string; agentLabel: string; model?: string; reasoningEffort?: string }>
  history: string[]
  gate?: string
  answered: string[]
  steps: number
}

export function factoryMessage(text: string): string {
  return text.replace(/(?:^|\n)ANVIL_(GATE|ROUTE|REASK|ESCALATE|BLOCKED) \d+\s*$/, '').replace(/(?:^|\n)ANVIL_SLICES [^\n]*\s*$/, '')
}

export interface FactoryAttempt {
  stage: string
  startedAt: number
  endedAt?: number
  failed?: boolean
  historyIndex: number
  agent: string
  model?: string
  initialTokens: number
  tokens?: number
}

export interface FactoryPipeline {
  workers: Record<string, string>
  sharedContext?: string
  stages: { id: string; label: string; worker: string; prompt: string; agent?: string; model?: string; inputs?: string; outputs?: string }[]
  attempts: FactoryAttempt[]
  history: string[]
}

export function strategyModel(blueprint: FactoryBlueprint, key: string) {
  const strategy = blueprint['x-anvil-strategy']
  if (!strategy || strategy.profile === 'custom') return
  if (strategy.profile === 'economy') return strategy.economy
  if (strategy.profile === 'quality') return strategy.strong
  const tier = blueprint.stages[key]?.['x-anvil-tier'] ??
    (/^(start|triage|research)$/i.test(key) ? 'economy' : /^(plan|verify|review)$/i.test(key) ? 'strong' : 'standard')
  return strategy[tier]
}

export function canRetryStage(task: import('./types').Task): boolean {
  if (task.settledAt !== undefined || !task.factoryRun || task.factoryRun.stage === 'end' || task.factoryRun.waitingFor) return false
  if (task.status === 'failed') return true
  if (task.status !== 'pending' || task.error?.startsWith('Budget paused')) return false
  return Boolean(task.error || task.exitCode || task.deliveryStatus === 'agent_failed')
}
