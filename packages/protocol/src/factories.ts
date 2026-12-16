export type FactoryFiles = Record<string, string>
export type FactoryRoutes = string | { stage: string; when: string; 'x-anvil-label'?: unknown }[]
export type FactoryStage = {
  worker: string
  displayName?: string
  prompt: string | { file: string }
  inputs?: string
  outputs?: string
  gates?: Record<string, { when?: string; prompt: string; outputs: string }>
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
  blueprint?: FactoryBlueprint
  errors: string[]
}
export type FactoryDocument = FactoryInspection & { id: string; revision: string; files: FactoryFiles }
export type FactoryLibrary = {
  root: string
  active: string | null
  items: { id: string; name: string; stages: number; error?: string }[]
}
export type FactoryVersion = { id: string; revision: string }
export type FactoryDraft = FactoryVersion & { edits: FactoryFiles }
export type FactoryCreation = { name: string; source?: FactoryVersion }

export function factoryRoutes(to: FactoryRoutes) {
  return typeof to === 'string' ? [{ stage: to, when: '' }] : to
}
