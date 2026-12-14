export const AGENT_RUN_STATUSES = ['running', 'retrying', 'succeeded', 'failed', 'cancelled', 'interrupted'] as const
export type AgentRunStatus = typeof AGENT_RUN_STATUSES[number]

export const AGENT_RUN_OUTCOMES = [
  'completed', 'agent_failed', 'start_failed', 'user_stopped', 'retried', 'retry_exhausted',
  'shutdown', 'crashed', 'resumed', 'restart_limit', 'not_resumable'
] as const
export type AgentRunOutcome = typeof AGENT_RUN_OUTCOMES[number]

export const AGENT_RUN_RESTART_LIMIT = 3

export interface AgentRun {
  id: string
  taskId: string
  workerId?: string
  issueId?: string
  agentId: string
  status: AgentRunStatus
  outcome?: AgentRunOutcome
  sessionId?: string
  resumedSessionId?: string
  accepted: boolean
  attempt: number
  restarts: number
  retryAt?: number
  error?: string
  startedAt: number
  updatedAt: number
  endedAt?: number
}

export const ACTIVE_AGENT_RUN_STATUSES: readonly AgentRunStatus[] = ['running', 'retrying']
