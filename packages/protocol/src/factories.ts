export type FactoryFiles = Record<string, string>
export type FactoryRoutes = string | { stage: string; when: string; 'x-anvil-label'?: unknown }[]
export type FactoryModel = {
  agentId: string
  model: string
  reasoningEffort?: string
}
export type FactoryStage = {
  'x-anvil-model'?: FactoryModel
  worker: string
  displayName?: string
  prompt: string | { file: string }
  inputs?: string
  outputs?: string
  gates?: Record<string, { when?: string; prompt: string; outputs: string; 'x-anvil-kind'?: 'approval' | 'question' }>
  to: FactoryRoutes
}
export type FactoryBlueprint = {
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
export type FactoryLibrary = {
  root: string
  active: string | null
  items: { id: string; name: string; description?: string; stages: number; error?: string }[]
}
export type FactoryVersion = { id: string; revision: string }
export type FactoryDraft = FactoryVersion & { edits: FactoryFiles }
export type FactoryCreation = { name: string; source?: FactoryVersion }

export function factoryRoutes(to: FactoryRoutes) {
  return typeof to === 'string' ? [{ stage: to, when: '' }] : to
}

export interface SessionRouting {
  sessionMode?: 'auto' | 'chat' | 'factory'
  factoryId?: string
}

export type GateDecision = 'approve' | 'revise' | 'stop'

export interface FactoryRun extends FactoryVersion {
  name: string
  stage: string
  worker?: string
  assignment?: string
  routingReason?: string
  routingSource?: 'auto' | 'manual' | 'default'
  waitingFor?: string
  gateKind?: 'approval' | 'question'
  planRevision?: { gate: string; original: string; previous?: string }
}

export interface FactoryExecution {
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
  return text.replace(/(?:^|\n)ANVIL_(GATE|ROUTE|REASK) \d+\s*$/, '')
}
