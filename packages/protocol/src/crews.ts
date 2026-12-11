export const CREW_PATTERNS = ['single', 'builder-verifier', 'lanes', 'best-of-n', 'council', 'super-team'] as const
export type CrewPattern = typeof CREW_PATTERNS[number]

/** Patterns the engine can run today; the rest are planned phases. */
export const AVAILABLE_CREW_PATTERNS: readonly CrewPattern[] = ['single']

export const CREW_ROLES = ['orchestrator', 'builder', 'verifier', 'reviewer', 'lane', 'candidate', 'seat', 'juror'] as const
export type CrewRole = typeof CREW_ROLES[number]

export const CREW_STATUSES = ['running', 'waiting', 'complete', 'blocked', 'cancelled', 'failed'] as const
export type CrewStatus = typeof CREW_STATUSES[number]

export const CREW_WORKER_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'blocked'] as const
export type CrewWorkerStatus = typeof CREW_WORKER_STATUSES[number]

export const CREW_ITEM_KINDS = ['done', 'in_progress', 'answer', 'question'] as const
export type CrewItemKind = typeof CREW_ITEM_KINDS[number]

export const CREW_RESULT_KINDS = ['triage', 'verdict', 'finding', 'proposal', 'vote', 'score', 'lane_plan'] as const
export type CrewResultKind = typeof CREW_RESULT_KINDS[number]

export const DEFAULT_CREW_MAX_ROUNDS = 1
export const DEFAULT_CREW_MAX_PARALLEL_SESSIONS = 4
export const MAX_CREW_SUMMARY_LENGTH = 600

/** One agent seat in a workflow: which agent and model fill a role. */
export interface CrewSeat {
  agentId: string
  model?: string
  reasoningEffort?: string
  lens?: string
}

export interface CrewWorkflow {
  roles: Partial<Record<CrewRole, CrewSeat[]>>
  maxRounds: number
  budgetUsd?: number
  maxParallelSessions?: number
}

export interface CrewStartInput {
  pattern: CrewPattern
  workflow: CrewWorkflow
}

/** What the orchestrator adds for a worker. Quotes are exact substrings of the user's words. */
export interface CrewAssignment {
  quotes: string[]
  summary?: string
  scope?: string[]
}

export interface Crew {
  taskId: string
  pattern: CrewPattern
  workflow: CrewWorkflow
  stage: string
  round: number
  status: CrewStatus
  /** The user's original request, stored once and never rewritten. */
  userRequest: string
  createdAt: number
  updatedAt: number
}

export interface CrewWorker {
  id: string
  taskId: string
  role: CrewRole
  label: string
  agentId: string
  model?: string
  reasoningEffort?: string
  lens?: string
  status: CrewWorkerStatus
  assignment: CrewAssignment
  sessionId?: string
  cwd?: string
  error?: string
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  totalTokens: number
  costUsd: number | null
  contextUsed?: number | null
  contextSize?: number | null
  createdAt: number
  startedAt?: number
  endedAt?: number
}

/** A user message kept verbatim, with the workers it was routed to. */
export interface CrewMessage {
  id: string
  taskId: string
  text: string
  /** Worker ids, or empty for every worker. */
  targets: string[]
  createdAt: number
}

export interface CrewItem {
  id: string
  taskId: string
  workerId?: string
  kind: CrewItemKind
  title: string
  body?: string
  reply?: string
  createdAt: number
  resolvedAt?: number
}

export interface CrewResult {
  id: string
  taskId: string
  workerId?: string
  round: number
  kind: CrewResultKind
  payload: unknown
  createdAt: number
}

export interface CrewSnapshot {
  crew: Crew
  workers: CrewWorker[]
  messages: CrewMessage[]
  items: CrewItem[]
  results: CrewResult[]
}

export interface CrewMessageInput {
  taskId: string
  text: string
  targets?: string[]
}

export interface CrewAnswerInput {
  taskId: string
  itemId: string
  reply: string
}

export function isCrewPattern(value: unknown): value is CrewPattern {
  return typeof value === 'string' && (CREW_PATTERNS as readonly string[]).includes(value)
}

export function isCrewRole(value: unknown): value is CrewRole {
  return typeof value === 'string' && (CREW_ROLES as readonly string[]).includes(value)
}

export function crewTotals(workers: Pick<CrewWorker, 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'totalTokens' | 'costUsd'>[]) {
  return workers.reduce((total, worker) => ({
    inputTokens: total.inputTokens + worker.inputTokens,
    outputTokens: total.outputTokens + worker.outputTokens,
    cachedTokens: total.cachedTokens + worker.cachedTokens,
    totalTokens: total.totalTokens + worker.totalTokens,
    costUsd: worker.costUsd === null ? total.costUsd : (total.costUsd ?? 0) + worker.costUsd
  }), { inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null as number | null })
}
