import { canRetryStage, type GateDecision } from '@anvil/protocol/factories'
import { hasRunningTaskDiff } from '@anvil/protocol/task-checkout'
import { isTaskWorking, taskActivityAt } from '@anvil/protocol/task-review'
import { openSessionQuestions, type SessionQuestion } from '@anvil/protocol/task-sessions'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { formatDurationMs } from '../format'
import { rowHead, type StreamItem } from './output-steps'
import { TASK_STATUS, taskStatusKind } from './task-status'

export function sessionRunPositions(sessionId: string, tasks: readonly Task[], items: readonly StreamItem[], history: {
  hasOlder: boolean
  hasNewer: boolean
}, events?: readonly TaskEvent[]) {
  const positions = new Map<number, Task[]>()
  const runs = tasks.filter(task => task.parentTaskId === sessionId).sort((a, b) => a.startedAt - b.startedAt)
  if (!runs.length) return positions
  const timestamps = items.map(item => rowHead(item.type === 'row' ? item.row : item.rows[0]).ts)
  const last = items.at(-1)
  const lastRow = last?.type === 'fold' ? last.rows.at(-1) : last?.row
  const start = events?.[0]?.ts ?? timestamps[0]
  const end = events?.at(-1)?.ts ?? (lastRow?.kind === 'tool' ? lastRow.result.ts : lastRow?.event.ts)
  let index = 0
  for (const run of runs) {
    if (history.hasOlder && (start === undefined || run.startedAt < start)) continue
    if (history.hasNewer && (end === undefined || run.startedAt > end)) break
    while (index < timestamps.length && timestamps[index] <= run.startedAt) index++
    const group = positions.get(index) ?? []
    group.push(run)
    positions.set(index, group)
  }
  return positions
}

export function factorySelectionLabel(factory: NonNullable<Task['factoryRun']>) {
  if (factory.routingSource === 'auto') return 'Auto chose ' + factory.name
  if (factory.routingSource === 'manual') return 'You chose ' + factory.name
  if (factory.routingSource === 'default') return 'Workspace default · ' + factory.name
  return factory.name
}

function runningPhase(task: Task) {
  if (task.deliveryStatus === 'preparing') return 'Starting'
  if (task.deliveryStatus === 'finalizing' || task.factoryRun?.stage === 'end') return 'Finalizing'
  const stage = task.factoryRun?.stage ?? ''
  if (/triage|investigat|explore|research|discover/i.test(stage)) return 'Investigating'
  if (/plan|design/i.test(stage)) return 'Planning'
  if (/implement|build|code|fix/i.test(stage)) return 'Implementing'
  if (/verify|test|review|check/i.test(stage)) return 'Verifying'
  return task.sessionId ? 'Running' : 'Starting'
}

export function sessionRunState(task: Task) {
  const kind = taskStatusKind(task, task.endedAt ?? task.startedAt)
  const question = kind === 'needs-input' ? task.factoryRun?.waitingFor : undefined
  const hasDiff = task.deliveryStatus === 'reviewable' || task.deliveryStatus === 'approved' || hasRunningTaskDiff(task)
  const style = TASK_STATUS[kind]
  let label = style.label
  if (!question && task.status === 'running') label = runningPhase(task)
  if (question && task.factoryRun?.gateKind === 'approval') label = 'Approval required'
  if (!question && task.status === 'pending') label = task.error ? 'Paused' : 'Queued'
  if (task.deliveryStatus === 'preparing' && task.factoryRun?.dependsOn?.length) label = task.deliveryError?.startsWith('Blocked') ? 'Blocked' : 'Queued'
  if (task.deliveryStatus === 'preparing' && task.deliveryError?.startsWith('Waiting')) label = 'Queued'
  if ((task.error || task.deliveryError)?.startsWith('Budget paused')) label = 'Budget paused'
  if (task.status === 'cancelled') label = 'Cancelled'
  if (task.status === 'succeeded' && task.deliveryStatus === 'unavailable') label = 'Done'
  if (task.deliveryStatus === 'approved') label = 'Shipped'
  return { question, hasDiff, style, label }
}

export function isActiveRun(task: Task) {
  return task.settledAt === undefined && (
    isTaskWorking(task) || task.status === 'pending' || (task.status === 'succeeded' && task.deliveryStatus === 'reviewable')
  )
}

export function isWaitingRun(task: Task) {
  return taskStatusKind(task) === 'needs-input'
}

export function isRunningRun(task: Task) {
  return taskStatusKind(task) === 'running' && !(task.deliveryStatus === 'preparing' && task.deliveryError)
}

export function currentSessionRuns(sessionId: string, tasks: readonly Task[]) {
  return activeSessionRuns(sessionId, tasks).filter(task => task.status !== 'succeeded' || task.deliveryStatus !== 'reviewable')
}

export function activeSessionRuns(sessionId: string, tasks: readonly Task[]) {
  const priority = (task: Task) => isWaitingRun(task) ? 0 : task.deliveryStatus === 'reviewable' ? 1 : 2
  return tasks.filter(task => task.parentTaskId === sessionId && isActiveRun(task))
    .sort((a, b) => priority(a) - priority(b) || b.startedAt - a.startedAt)
}

export interface SessionRequest {
  id: string
  task: Task
  decision?: SessionQuestion
  kind: 'decision' | 'approval' | 'question' | 'failed' | 'held' | 'ship'
}

function sessionRequestKind(task: Task, now: number): SessionRequest['kind'] | undefined {
  if (task.settledAt !== undefined || task.status === 'cancelled' || (task.triage?.snoozedUntil ?? 0) > now) return
  if (task.factoryRun?.waitingFor) {
    if (task.status !== 'pending') return
    return task.factoryRun.gateKind === 'approval' ? 'approval' : 'question'
  }
  const kind = taskStatusKind(task)
  if (kind === 'needs-input') return 'held'
  if (kind === 'failed' || canRetryStage(task)) return 'failed'
  if (task.status === 'succeeded' && task.deliveryStatus === 'reviewable') return 'ship'
}

const REQUEST_ORDER: readonly SessionRequest['kind'][] = ['decision', 'question', 'approval', 'failed', 'held', 'ship']

export function sessionRequests(session: Task, tasks: readonly Task[], now = Date.now()): SessionRequest[] {
  const decisions = openSessionQuestions(session).map((decision): SessionRequest => ({ id: decision.id, task: session, decision, kind: 'decision' }))
  const requests = tasks.flatMap((task): SessionRequest[] => {
    const kind = task.parentTaskId === session.id ? sessionRequestKind(task, now) : undefined
    return kind ? [{ id: task.id, task, kind }] : []
  })
  return [...decisions, ...requests].sort((a, b) => REQUEST_ORDER.indexOf(a.kind) - REQUEST_ORDER.indexOf(b.kind) || taskActivityAt(a.task) - taskActivityAt(b.task))
}

export function factoryGateReply(task: Task, text: string, decision?: GateDecision) {
  if (!sessionRunState(task).question || task.endedAt === undefined) return
  const feedback = text.trim()
  const gateOpenedAt = task.endedAt
  if (task.factoryRun?.gateKind !== 'approval') {
    if (!decision && feedback) return { message: feedback, settings: { gateOpenedAt } }
    return
  }
  if (!decision || (decision === 'revise' && !feedback)) return
  const message = decision === 'approve' ? 'Approve' : decision === 'stop' ? 'Stop' : feedback
  return { message, settings: { gateOpenedAt, gateDecision: decision } }
}

export function liveRunTarget(task: Task) {
  if (!task.parentTaskId || !task.sessionId || task.status !== 'running' || task.settledAt !== undefined ||
      !task.factoryRun || task.factoryRun.waitingFor || task.factoryRun.stage === 'end') return
  return { parentTaskId: task.parentTaskId, stage: task.factoryRun.stage, sessionId: task.sessionId }
}

export function sameRunTarget(target: ReturnType<typeof liveRunTarget>, current: ReturnType<typeof liveRunTarget>) {
  return Boolean(target && current && target.parentTaskId === current.parentTaskId &&
    target.stage === current.stage && target.sessionId === current.sessionId)
}

export type WorkerActivity = {
  observedAt: number
  latest?: { at: number; label: string }
  correction?: { at: number; failed?: boolean }
  lastMessageAt?: number
}

export function workerActivity(previous: WorkerActivity, event: TaskEvent, now: number): WorkerActivity {
  if (event.kind === 'delivery' && event.text.startsWith('You (steered):\n')) {
    return { ...previous, correction: { at: now } }
  }
  if (event.category === 'error' && event.text.startsWith('Steering message failed:')) {
    return { ...previous, correction: { at: now, failed: true } }
  }
  if (event.kind !== 'output' || event.stream !== 'stdout') return previous
  let label: string
  switch (event.category) {
    case 'thinking': label = 'Thinking'; break
    case 'tool_use': label = event.edits?.length ? 'Editing files' : 'Using a tool'; break
    case 'tool_result': label = 'Checking results'; break
    case 'message': label = 'Writing a response'; break
    default: return previous
  }
  return { ...previous, latest: { at: now, label }, lastMessageAt: event.category === 'message' ? now : previous.lastMessageAt }
}

export function workerProgress(task: Task, activity: WorkerActivity, now: number) {
  const { latest, correction, lastMessageAt } = activity
  const silent = now - (latest?.at ?? activity.observedAt)
  let progress = latest?.label ?? 'Waiting for output'
  if (task.deliveryStatus === 'preparing') progress = 'Preparing workspace'
  else if (task.deliveryStatus === 'finalizing' || task.factoryRun?.stage === 'end') progress = 'Finishing up'
  else if (silent >= 30_000) progress = 'No new output for ' + formatDurationMs(silent)
  else if (!task.sessionId && !latest) progress = 'Starting worker'
  let receipt: string | undefined
  if (correction?.failed) receipt = 'Correction failed. Open the task to check the error.'
  else if (correction && (lastMessageAt ?? 0) > correction.at) receipt = 'Correction sent · new worker output available'
  else if (correction) receipt = 'Correction sent · awaiting worker response'
  return { progress, receipt }
}
