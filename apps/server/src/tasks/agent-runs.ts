import { randomUUID } from 'node:crypto'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import type { AgentRun, AgentRunOutcome, AgentRunStatus } from '@anvil/protocol/agent-runs'
import { ACTIVE_AGENT_RUN_STATUSES } from '@anvil/protocol/agent-runs'
import { agentRuns } from '../db/schema'
import type { Store } from '../store'
import type {
  AgentProcessManager, ExitInfo, SessionInfo, TurnAcceptedInfo, TurnFailedInfo, TurnStartInfo
} from '../agents/process-manager'

type RunRow = typeof agentRuns.$inferSelect
type RunPatch = Partial<Omit<RunRow, 'id' | 'taskId' | 'workerId' | 'startedAt'>>

const RESTARTABLE_OUTCOMES: readonly AgentRunOutcome[] = ['shutdown', 'crashed']

function toRun(row: RunRow): AgentRun {
  return {
    id: row.id,
    taskId: row.taskId,
    ...(row.workerId === null ? {} : { workerId: row.workerId }),
    ...(row.issueId === null ? {} : { issueId: row.issueId }),
    agentId: row.agentId,
    status: row.status,
    ...(row.outcome === null ? {} : { outcome: row.outcome }),
    ...(row.sessionId === null ? {} : { sessionId: row.sessionId }),
    ...(row.resumedSessionId === null ? {} : { resumedSessionId: row.resumedSessionId }),
    accepted: row.accepted,
    attempt: row.attempt,
    restarts: row.restarts,
    ...(row.retryAt === null ? {} : { retryAt: row.retryAt }),
    ...(row.error === null ? {} : { error: row.error }),
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
    ...(row.endedAt === null ? {} : { endedAt: row.endedAt })
  }
}

export function restartableRun(run: AgentRun | undefined): run is AgentRun {
  return run?.status === 'interrupted' && run.outcome !== undefined && RESTARTABLE_OUTCOMES.includes(run.outcome)
}

export class AgentRunJournal {
  private closing = false
  private readonly touched = new Set<string>()

  constructor(private readonly store: Store) {}

  attach(agentProcesses: AgentProcessManager): void {
    agentProcesses.on('closing', () => this.close())
    agentProcesses.on('turn-start', (info: TurnStartInfo) => this.safely(() => this.begin(info)))
    agentProcesses.on('turn-accepted', (info: TurnAcceptedInfo) => this.safely(() => this.patchActive(info.taskId, info.workerId, { accepted: true })))
    agentProcesses.on('turn-start-failed', (info: TurnFailedInfo) => this.safely(() =>
      this.finishActive(info.taskId, info.workerId, 'failed', 'start_failed', info.error)))
    const session = (info: SessionInfo): void => this.safely(() => this.patchActive(info.taskId, info.workerId, { sessionId: info.sessionId }))
    agentProcesses.on('session', session)
    agentProcesses.on('worker-session', session)
    agentProcesses.prependListener('exit', (info: ExitInfo) => this.safely(() => this.exit(info)))
    agentProcesses.prependListener('worker-exit', (info: ExitInfo) => this.safely(() => this.exit(info)))
  }

  list(taskId: string): AgentRun[] {
    return this.rows(taskId).map(toRun)
  }

  latest(taskId: string, workerId?: string): AgentRun | undefined {
    const row = this.latestRow(taskId, workerId)
    return row ? toRun(row) : undefined
  }

  begin(info: TurnStartInfo): AgentRun | undefined {
    if (!this.store.getTask(info.taskId)) return undefined
    const now = Date.now()
    const previous = this.latestRow(info.taskId, info.workerId)
    let attempt = 0
    let restarts = 0
    if (previous?.status === 'retrying') {
      attempt = previous.attempt
      restarts = previous.restarts
      this.patch(previous, { status: 'failed', outcome: 'retried', retryAt: null, endedAt: previous.endedAt ?? now })
    } else if (previous?.status === 'running') {
      restarts = previous.restarts
      this.patch(previous, { status: 'interrupted', outcome: 'crashed', endedAt: now })
    } else if (previous && restartableRun(toRun(previous))) {
      restarts = previous.restarts + 1
      this.patch(previous, { outcome: 'resumed' })
    }
    const row: RunRow = {
      id: randomUUID(), taskId: info.taskId, workerId: info.workerId ?? null, issueId: info.issueId ?? null,
      agentId: info.agentId, status: 'running', outcome: null, sessionId: info.resumeSessionId ?? null,
      resumedSessionId: info.resumeSessionId ?? null, accepted: false, attempt, restarts, retryAt: null,
      error: null, startedAt: now, updatedAt: now, endedAt: null
    }
    this.store.taskDatabase(info.taskId).insert(agentRuns).values(row).run()
    this.touched.add(info.taskId)
    return toRun(row)
  }

  exit(info: ExitInfo): void {
    if (this.closing) {
      this.finishActive(info.taskId, info.workerId, 'interrupted', 'shutdown', info.error)
    } else if (info.cancelled) {
      this.finishActive(info.taskId, info.workerId, 'cancelled', 'user_stopped', info.error)
    } else if (info.code === 0) {
      this.finishActive(info.taskId, info.workerId, 'succeeded', 'completed')
    } else {
      this.finishActive(info.taskId, info.workerId, 'failed', 'agent_failed', info.error ?? info.result?.error ?? 'Agent failed.')
    }
  }

  scheduleRetry(taskId: string, workerId: string | undefined, attempt: number, retryAt: number): void {
    this.safely(() => {
      const row = this.latestRow(taskId, workerId)
      if (row) this.patch(row, { status: 'retrying', outcome: null, attempt, retryAt })
    })
  }

  retryExhausted(taskId: string, workerId?: string): void {
    this.safely(() => {
      const row = this.latestRow(taskId, workerId)
      if (row && row.status !== 'running') this.patch(row, { status: 'failed', outcome: 'retry_exhausted', retryAt: null })
    })
  }

  cancelRetry(taskId: string, workerId?: string): void {
    this.safely(() => {
      const row = this.latestRow(taskId, workerId)
      if (row?.status === 'retrying') this.patch(row, { status: 'cancelled', outcome: 'user_stopped', retryAt: null, endedAt: Date.now() })
    })
  }

  settleInterrupted(run: AgentRun, outcome: Extract<AgentRunOutcome, 'restart_limit' | 'not_resumable'>, error: string): void {
    this.safely(() => {
      const row = this.rows(run.taskId).find((entry) => entry.id === run.id)
      if (row) this.patch(row, { outcome, error })
    })
  }

  private close(): void {
    this.closing = true
    for (const taskId of this.touched) {
      this.safely(() => {
        for (const row of this.rows(taskId)) {
          if (row.status === 'retrying') this.patch(row, { status: 'interrupted', outcome: 'shutdown', endedAt: Date.now() })
        }
      })
    }
  }

  private finishActive(taskId: string, workerId: string | undefined, status: AgentRunStatus, outcome: AgentRunOutcome, error?: string): void {
    const row = this.latestRow(taskId, workerId)
    if (!row || !ACTIVE_AGENT_RUN_STATUSES.includes(row.status)) return
    if (row.status === 'retrying' && status !== 'interrupted') return
    this.patch(row, { status, outcome, error: error ?? null, retryAt: null, endedAt: Date.now() })
  }

  private patchActive(taskId: string, workerId: string | undefined, patch: RunPatch): void {
    const row = this.latestRow(taskId, workerId)
    if (row?.status === 'running') this.patch(row, patch)
  }

  private patch(row: RunRow, patch: RunPatch): void {
    this.store.taskDatabase(row.taskId).update(agentRuns).set({ ...patch, updatedAt: Date.now() })
      .where(eq(agentRuns.id, row.id)).run()
  }

  private rows(taskId: string): RunRow[] {
    if (!this.store.getTask(taskId)) return []
    return this.store.taskDatabase(taskId).select().from(agentRuns)
      .where(eq(agentRuns.taskId, taskId)).orderBy(desc(sql`rowid`)).all()
  }

  private latestRow(taskId: string, workerId?: string): RunRow | undefined {
    if (!this.store.getTask(taskId)) return undefined
    return this.store.taskDatabase(taskId).select().from(agentRuns)
      .where(and(eq(agentRuns.taskId, taskId), workerId ? eq(agentRuns.workerId, workerId) : isNull(agentRuns.workerId)))
      .orderBy(desc(sql`rowid`)).limit(1).get()
  }

  private safely(action: () => void): void {
    try {
      action()
    } catch (error) {
      console.warn('Could not record an agent run:', error)
    }
  }
}
