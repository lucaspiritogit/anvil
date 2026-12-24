import { isAbsolute, relative } from 'node:path'
import { trackFactoryAttempts } from './factory-pipeline'
import { resetProviderSession } from './provider-session'
import { CONTEXT_COMPACTED } from '@anvil/protocol/task-context'
import { randomUUID } from 'node:crypto'
import type { ExitInfo, SessionInfo, UsageInfo, WaitingInfo } from '../agents/process-manager'
import type { TaskEvent, TaskUsage, TaskTurnUsage } from '@anvil/protocol/types'
import type { RecordSystemEvent, TaskContext } from './context'

export interface TaskEvents {
  recordSystemEvent: RecordSystemEvent
  forgetUsage(taskId: string): void
}

/** Persists agent output, sessions, and per-process usage, then notifies the renderer. */
export function registerTaskEvents({ store, agentProcesses, send }: Pick<TaskContext, 'store' | 'agentProcesses' | 'send'>): TaskEvents {
  const compacting = new Set<string>()
  trackFactoryAttempts(store, agentProcesses, send)
  agentProcesses.on('event', (event: TaskEvent) => {
    const task = store.getTask(event.taskId)
    if (!task) return
    send('task:event', store.appendEvent(event))
    if (event.edits?.length && task.factoryRun && task.checkoutMode === 'worktree') {
      const paths = new Set(task.reviewPaths)
      for (const edit of event.edits) {
        const path = isAbsolute(edit.path) ? relative(task.cwd, edit.path) : edit.path
        paths.add(path.replaceAll('\\', '/').replace(/^\.\//, ''))
      }
      if (paths.size !== task.reviewPaths?.length) {
        const updated = store.updateTask(task.id, { reviewPaths: [...paths] })
        if (updated) send('task:updated', updated)
      }
    }
    if (!event.workerId && event.category === 'system' && event.text === CONTEXT_COMPACTED) {
      const task = store.updateTask(event.taskId, { contextCompactionError: null })
      if (task) send('task:updated', { ...task, contextCompacting: compacting.has(event.taskId) })
    }
  })

  const recordSystemEvent: RecordSystemEvent = (taskId, text, kind = 'delivery', category = 'system') => {
    if (!store.getTask(taskId)) return
    const event: TaskEvent = {
      id: randomUUID(),
      taskId,
      ts: Date.now(),
      stream: 'system',
      kind,
      category,
      text
    }
    send('task:event', store.appendEvent(event))
  }

  agentProcesses.on('session', (info: SessionInfo) => {
    const task = store.getTask(info.taskId)
    if (!task || task.sessionId === info.sessionId) return
    const updated = store.updateTask(info.taskId, resetProviderSession(info.sessionId))
    if (updated) send('task:updated', updated)
  })

  agentProcesses.on('context', (info: { taskId: string; contextUsed: number | null; contextSize: number | null }) => {
    const task = store.updateTask(info.taskId, { contextUsed: info.contextUsed, contextSize: info.contextSize })
    if (task) send('task:updated', { ...task, contextCompacting: compacting.has(info.taskId) })
  })
  agentProcesses.on('compaction', (info: { taskId: string; running: boolean; error?: string | null }) => {
    if (info.running) compacting.add(info.taskId)
    else compacting.delete(info.taskId)
    const task = store.updateTask(info.taskId, { contextCompactionError: info.error ?? null })
    if (task) send('task:updated', { ...task, contextCompacting: info.running })
  })

  agentProcesses.on('waiting', ({ taskId, jobs }: WaitingInfo) => {
    store.setBackgroundJobs(taskId, jobs)
    const task = store.getTask(taskId)
    if (task) send('task:updated', { ...task, contextCompacting: compacting.has(taskId) })
  })

  const usageBaselines = new Map<string, TaskUsage>()
  const addUsage = (base: TaskUsage, usage: TaskUsage): TaskUsage => ({
    inputTokens: base.inputTokens + usage.inputTokens,
    outputTokens: base.outputTokens + usage.outputTokens,
    cachedTokens: base.cachedTokens + usage.cachedTokens,
    totalTokens: base.totalTokens + usage.totalTokens,
    costUsd: usage.costUsd === null ? base.costUsd : (base.costUsd ?? 0) + usage.costUsd
  })
  agentProcesses.on('metadata-usage', (turn: TaskTurnUsage) => {
    const current = store.getTask(turn.taskId)
    if (!current) return
    store.saveTurnUsage({ ...turn, stage: 'Metadata' })
    const baseline = usageBaselines.get(turn.taskId)
    if (baseline) usageBaselines.set(turn.taskId, addUsage(baseline, turn))
    const task = store.updateTask(turn.taskId, addUsage(current, turn))
    if (task) send('task:updated', { ...task, contextCompacting: compacting.has(turn.taskId) })
  })
  const turns = new Map<string, { id: string; startedAt: number }>()
  const forgetUsage = (taskId: string): void => {
    usageBaselines.delete(taskId)
    turns.delete(taskId)
  }
  agentProcesses.on('usage-boundary', forgetUsage)
  agentProcesses.on('exit', (info: ExitInfo) => { forgetUsage(info.taskId) })
  agentProcesses.on('usage', (info: UsageInfo) => {
    const { taskId, ...usage } = info
    const current = store.getTask(taskId)
    if (!current) return
    const baseline = usageBaselines.get(taskId) ?? current
    usageBaselines.set(taskId, baseline)
    const turn = turns.get(taskId) ?? { id: randomUUID(), startedAt: Date.now() }
    turns.set(taskId, turn)
    store.saveTurnUsage({
      ...turn, taskId, workerId: null, stage: current.factoryRun?.stage ?? null, agentId: current.agentId, model: current.model ?? null, updatedAt: Date.now(),
      inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedTokens: usage.cachedTokens, totalTokens: usage.totalTokens, costUsd: usage.costUsd
    })
    const task = store.updateTask(taskId, addUsage(baseline, usage))
    if (task) send('task:updated', { ...task, contextCompacting: compacting.has(taskId) })
  })

  return { recordSystemEvent, forgetUsage }
}
