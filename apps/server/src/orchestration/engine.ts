import {
  AVAILABLE_CREW_PATTERNS, DEFAULT_CREW_MAX_PARALLEL_SESSIONS, crewTotals,
  type Crew, type CrewAnswerInput, type CrewMessage, type CrewMessageInput, type CrewRole, type CrewSeat,
  type CrewSnapshot, type CrewStartInput, type CrewWorker
} from '@anvil/protocol/crews'
import type { Task, TaskUsage } from '@anvil/protocol/types'
import { isTaskSettled } from '@anvil/protocol/task-settlement'
import { getAgent } from '../agents/registry'
import { resolveWorkspaceExecution } from '../agents/workspace-execution'
import type { ExitInfo, SessionInfo, UsageInfo, WorkerContextInfo } from '../agents/process-manager'
import { promptWithAttachments } from '../task-attachment-storage'
import type { RecordSystemEvent, TaskContext } from '../tasks/context'
import type { TaskCompletion } from '../tasks/completion'
import { CrewStore } from './crew-store'
import { crewSkill } from './skills'
import type { CrewToolOwner } from './tools'
import { crewFollowupPrompt, crewWorkerPrompt } from './verbatim'
import { CREW_PATTERN_RUNNERS } from './patterns'

export interface CrewEngineDependencies extends TaskContext {
  recordSystemEvent: RecordSystemEvent
  finishTask: TaskCompletion
}

export interface SpawnWorkerOptions {
  role: CrewRole
  label: string
  seat: CrewSeat
  quotes?: string[]
  summary?: string
  scope?: string[]
  cwd?: string
}

/** What a pattern module can do; the engine owns every prompt and every dispatch. */
export interface CrewPatternContext {
  crews: CrewStore
  spawnWorker(taskId: string, options: SpawnWorkerOptions): CrewWorker
  finish(taskId: string, outcome: 'succeeded' | 'failed' | 'cancelled', error?: string): Promise<void>
  setStage(taskId: string, stage: string, round?: number): Crew
  note(taskId: string, kind: 'done' | 'in_progress' | 'question', title: string, body?: string, workerId?: string): void
}

export interface CrewPatternRunner {
  start(context: CrewPatternContext, crew: Crew): void | Promise<void>
  onWorkerFinished(context: CrewPatternContext, crew: Crew, worker: CrewWorker, exit: ExitInfo): void | Promise<void>
}

export interface CrewEngine {
  crews: CrewStore
  /** Called by tasks:start once the task row exists. */
  start(task: Task, input: CrewStartInput, userRequest: string): void
  snapshot(taskId: string): CrewSnapshot
  message(input: CrewMessageInput): Promise<CrewMessage>
  answer(input: CrewAnswerInput): Promise<void>
  cancel(taskId: string): boolean
  callTool(owner: CrewToolOwner, name: string, args: Record<string, unknown>): unknown
  isCrewTask(taskId: string): boolean
}

export function validateCrewStart(input: CrewStartInput): void {
  if (!AVAILABLE_CREW_PATTERNS.includes(input.pattern)) throw new Error(`The ${input.pattern} pattern is not available yet`)
  for (const [role, seats] of Object.entries(input.workflow.roles)) {
    for (const seat of seats ?? []) {
      const agent = getAgent(seat.agentId)
      if (!agent) throw new Error(`Unknown agent for ${role}: ${seat.agentId}`)
      if (!agent.executionProtocol) throw new Error(`${agent.label} cannot run as a crew worker`)
    }
  }
  if (!input.workflow.roles.builder?.length) throw new Error('Choose a builder for the crew')
}

/** Runs crew patterns as several agent sessions inside one task. */
export function registerCrewEngine(deps: CrewEngineDependencies): CrewEngine {
  const { store, agentProcesses, gitDelivery, send, recordSystemEvent, finishTask } = deps
  const crews = new CrewStore(store)
  const usageBaselines = new Map<string, TaskUsage>()
  const finishing = new Set<string>()
  const queuedTurns = new Map<string, { prompt: string; resume: boolean }>()

  const broadcast = (taskId: string): void => {
    if (!store.getTask(taskId) || !crews.get(taskId)) return
    send('crew:updated', crews.snapshot(taskId))
  }
  const publishTask = (taskId: string): void => {
    const task = store.getTask(taskId)
    if (task) send('task:updated', task)
  }

  const workerLabel = (worker: CrewWorker): string => {
    const agent = getAgent(worker.agentId)
    return `${worker.label} · ${agent?.label ?? worker.agentId}${worker.model ? ` · ${worker.model}` : ''}`
  }

  const parallelLimit = (crew: Crew): number => crew.workflow.maxParallelSessions ?? DEFAULT_CREW_MAX_PARALLEL_SESSIONS

  const userContext = (task: Task, crew: Crew): string => {
    const attached = task.prompt.startsWith(crew.userRequest) ? task.prompt.slice(crew.userRequest.length).trim() : ''
    const state = store.getTaskExecution(task.id)
    const attachments = state?.hasAttachments ? store.taskAttachments.read(task.id) : undefined
    return promptWithAttachments(attached, attachments).trim()
  }

  const initialPrompt = (task: Task, crew: Crew, worker: CrewWorker): string => {
    const prompt = crewWorkerPrompt({
      userRequest: crew.userRequest,
      followups: crews.messagesFor(task.id, worker.id),
      role: worker.role,
      label: worker.label,
      assignment: worker.assignment,
      skill: crewSkill(worker.role)
    })
    const context = userContext(task, crew)
    return context ? `${prompt}\n\n## Context the user attached\n${context}` : prompt
  }

  const runTurn = (taskId: string, worker: CrewWorker, prompt: string, resume: boolean): void => {
    const task = store.getTask(taskId)
    const agent = getAgent(worker.agentId)
    if (!task || !agent) return
    const state = store.getTaskExecution(taskId)
    const images = !resume && state?.hasImages ? store.taskImages.read(taskId) : undefined
    crews.updateWorker(taskId, worker.id, { status: 'running', startedAt: worker.startedAt ?? Date.now(), endedAt: undefined, error: undefined })
    try {
      agentProcesses.start({
        workspace: resolveWorkspaceExecution(store, task.workspaceId),
        taskId,
        workerId: worker.id,
        agent,
        prompt,
        images,
        model: worker.model,
        reasoningEffort: worker.reasoningEffort,
        cwd: worker.cwd ?? task.cwd,
        projectPath: store.getProjects(task.workspaceId).find((project) => project.id === task.projectId)?.path,
        issueTracker: false,
        ...(resume && worker.sessionId ? { resumeSessionId: worker.sessionId } : {})
      })
      recordSystemEvent(taskId, `${workerLabel(worker)} started.`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      crews.updateWorker(taskId, worker.id, { status: 'failed', error: message, endedAt: Date.now() })
      recordSystemEvent(taskId, `${workerLabel(worker)} could not start: ${message}`, 'delivery', 'error')
      void handleWorkerExit({ taskId, workerId: worker.id, code: null, cancelled: false, error: message })
    }
    broadcast(taskId)
  }

  /** Starts queued turns while the crew stays under its parallel session limit. */
  const dispatch = (taskId: string): void => {
    const crew = crews.get(taskId)
    if (!crew || crew.status !== 'running') return
    let running = agentProcesses.runningWorkers(taskId).length
    for (const worker of crews.workers(taskId)) {
      if (running >= parallelLimit(crew)) break
      const turn = queuedTurns.get(`${taskId}:${worker.id}`)
      if (worker.status !== 'queued' || !turn) continue
      queuedTurns.delete(`${taskId}:${worker.id}`)
      runTurn(taskId, worker, turn.prompt, turn.resume)
      running++
    }
  }

  const queueTurn = (taskId: string, worker: CrewWorker, prompt: string, resume: boolean): void => {
    crews.updateWorker(taskId, worker.id, { status: 'queued' })
    queuedTurns.set(`${taskId}:${worker.id}`, { prompt, resume })
    dispatch(taskId)
  }

  const note: CrewPatternContext['note'] = (taskId, kind, title, body, workerId) => {
    crews.addItem(taskId, { kind, title, ...(body ? { body } : {}), ...(workerId ? { workerId } : {}) })
    broadcast(taskId)
  }

  const setStage: CrewPatternContext['setStage'] = (taskId, stage, round) => {
    const crew = crews.update(taskId, { stage, ...(round === undefined ? {} : { round }) })
    broadcast(taskId)
    return crew
  }

  const spawnWorker: CrewPatternContext['spawnWorker'] = (taskId, options) => {
    const task = store.getTask(taskId)
    const crew = crews.require(taskId)
    if (!task) throw new Error('Task not found')
    const worker = crews.addWorker({
      taskId,
      role: options.role,
      label: options.label,
      agentId: options.seat.agentId,
      ...(options.seat.model ? { model: options.seat.model } : {}),
      ...(options.seat.reasoningEffort ? { reasoningEffort: options.seat.reasoningEffort } : {}),
      ...(options.seat.lens ? { lens: options.seat.lens } : {}),
      status: 'queued',
      assignment: {
        quotes: options.quotes ?? [],
        ...(options.summary ? { summary: options.summary } : {}),
        ...(options.scope?.length ? { scope: options.scope } : {})
      },
      cwd: options.cwd ?? task.cwd
    })
    queueTurn(taskId, worker, initialPrompt(task, crew, worker), false)
    return crews.worker(taskId, worker.id) ?? worker
  }

  const finish: CrewPatternContext['finish'] = async (taskId, outcome, error) => {
    if (finishing.has(taskId)) return
    const crew = crews.get(taskId)
    if (!crew) return
    finishing.add(taskId)
    try {
      for (const worker of crews.workers(taskId)) {
        if (worker.status === 'queued') {
          queuedTurns.delete(`${taskId}:${worker.id}`)
          crews.updateWorker(taskId, worker.id, { status: 'cancelled', endedAt: Date.now() })
        }
      }
      crews.update(taskId, { status: outcome === 'succeeded' ? 'complete' : outcome === 'cancelled' ? 'cancelled' : 'blocked', stage: outcome === 'succeeded' ? 'Done' : crew.stage })
      const state = store.getTaskExecution(taskId)
      if (state) store.saveTaskExecution({ ...state, phase: outcome === 'succeeded' ? 'complete' : 'blocked', error: error ?? null })
      broadcast(taskId)
      await finishTask({ taskId, code: outcome === 'succeeded' ? 0 : outcome === 'cancelled' ? null : 1, cancelled: outcome === 'cancelled', ...(error ? { error } : {}) })
    } finally {
      finishing.delete(taskId)
      broadcast(taskId)
    }
  }

  const patternContext: CrewPatternContext = { crews, spawnWorker, finish, setStage, note }

  /** Stops dispatching and asks the user once the crew spends its budget. */
  const enforceBudget = (taskId: string): void => {
    const crew = crews.get(taskId)
    const task = store.getTask(taskId)
    if (!crew?.workflow.budgetUsd || crew.status !== 'running' || (task?.costUsd ?? 0) < crew.workflow.budgetUsd) return
    crews.update(taskId, { status: 'waiting' })
    agentProcesses.cancel(taskId)
    note(taskId, 'question', `The crew reached its $${crew.workflow.budgetUsd.toFixed(2)} budget`, 'Raise the budget or send a follow-up to continue.')
  }

  const handleWorkerExit = async (info: ExitInfo): Promise<void> => {
    const { taskId, workerId } = info
    if (!workerId) return
    usageBaselines.delete(`${taskId}:${workerId}`)
    if (!store.getTask(taskId)) {
      if (!agentProcesses.isTaskActive(taskId)) void gitDelivery.releaseWorktree(taskId)
      return
    }
    const crew = crews.get(taskId)
    const worker = crews.worker(taskId, workerId)
    if (!crew || !worker) return
    const status = info.cancelled ? 'cancelled' : info.code === 0 ? 'succeeded' : 'failed'
    const updated = crews.updateWorker(taskId, workerId, { status, endedAt: Date.now(), ...(info.error ? { error: info.error } : {}) })
    recordSystemEvent(taskId, `${workerLabel(updated)} ${status === 'succeeded' ? 'finished' : status}${info.error ? `: ${info.error}` : '.'}`,
      'delivery', status === 'failed' ? 'error' : 'system')
    broadcast(taskId)
    dispatch(taskId)
    const current = crews.require(taskId)
    if (current.status === 'cancelled') {
      if (!agentProcesses.isTaskActive(taskId)) await finish(taskId, 'cancelled')
      return
    }
    if (current.status !== 'running') return
    await CREW_PATTERN_RUNNERS[current.pattern].onWorkerFinished(patternContext, current, updated, info)
  }

  agentProcesses.on('worker-exit', (info: ExitInfo) => {
    void handleWorkerExit(info).catch((error) => console.warn('Could not finish a crew worker turn:', error))
  })
  agentProcesses.on('worker-session', (info: SessionInfo) => {
    if (!info.workerId || !store.getTask(info.taskId) || !crews.worker(info.taskId, info.workerId)) return
    crews.updateWorker(info.taskId, info.workerId, { sessionId: info.sessionId })
    broadcast(info.taskId)
  })
  agentProcesses.on('worker-context', (info: WorkerContextInfo) => {
    if (!store.getTask(info.taskId) || !crews.worker(info.taskId, info.workerId)) return
    crews.updateWorker(info.taskId, info.workerId, { contextUsed: info.contextUsed, contextSize: info.contextSize })
    broadcast(info.taskId)
  })
  agentProcesses.on('worker-usage', (info: UsageInfo) => {
    const { taskId, workerId, ...usage } = info
    if (!workerId || !store.getTask(taskId)) return
    const worker = crews.worker(taskId, workerId)
    if (!worker) return
    const key = `${taskId}:${workerId}`
    const baseline = usageBaselines.get(key) ?? worker
    usageBaselines.set(key, { inputTokens: baseline.inputTokens, outputTokens: baseline.outputTokens, cachedTokens: baseline.cachedTokens, totalTokens: baseline.totalTokens, costUsd: baseline.costUsd })
    crews.updateWorker(taskId, workerId, {
      inputTokens: baseline.inputTokens + usage.inputTokens,
      outputTokens: baseline.outputTokens + usage.outputTokens,
      cachedTokens: baseline.cachedTokens + usage.cachedTokens,
      totalTokens: baseline.totalTokens + usage.totalTokens,
      costUsd: usage.costUsd === null ? baseline.costUsd : (baseline.costUsd ?? 0) + usage.costUsd
    })
    store.updateTask(taskId, crewTotals(crews.workers(taskId)))
    publishTask(taskId)
    broadcast(taskId)
    enforceBudget(taskId)
  })

  const prepare = async (taskId: string): Promise<void> => {
    const task = store.getTask(taskId)
    if (!task) return
    const requireRunning = (): void => {
      const current = store.getTask(taskId)
      if (!current || current.status !== 'running') throw new Error('Task stopped during preparation')
    }
    try {
      const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
      if (!project) throw new Error('Crews need a project')
      const base = task.startBase ? await gitDelivery.resolveWorktreeBase(project.path, task.startBase) : undefined
      const prepared = await gitDelivery.prepareBranch(project.path, taskId, requireRunning, base)
      const updated = store.updateTask(taskId, {
        cwd: prepared.cwd, deliveryStatus: 'working', baseBranch: prepared.baseBranch,
        branchName: prepared.branchName, baseCommit: prepared.baseCommit
      })
      if (updated) send('task:updated', updated)
      recordSystemEvent(taskId, `Crew checkout: ${prepared.cwd}\nBranch: ${prepared.branchName}\nStarting commit: ${prepared.baseCommit}`)
      requireRunning()
      const crew = setStage(taskId, 'Starting')
      await CREW_PATTERN_RUNNERS[crew.pattern].start(patternContext, crew)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!store.getTask(taskId)) return
      const failed = store.updateTask(taskId, {
        status: 'pending', endedAt: Date.now(), error: message, deliveryStatus: 'failed', deliveryError: message
      })
      crews.update(taskId, { status: 'failed' })
      const state = store.getTaskExecution(taskId)
      if (state) store.saveTaskExecution({ ...state, phase: 'blocked', error: message })
      recordSystemEvent(taskId, `Could not start crew: ${message}`, 'delivery', 'error')
      if (failed) send('task:updated', failed)
      broadcast(taskId)
    }
  }

  const start: CrewEngine['start'] = (task, input, userRequest) => {
    validateCrewStart(input)
    store.saveTaskExecution({
      taskId: task.id, projectPath: task.cwd, parentIssueId: '', phase: 'working', issueIds: [],
      currentIssueId: null, error: null,
      ...(store.taskImages.read(task.id)?.length ? { hasImages: true } : {}),
      ...(store.taskAttachments.read(task.id)?.length ? { hasAttachments: true } : {})
    })
    crews.create({
      taskId: task.id, pattern: input.pattern, workflow: input.workflow, stage: 'Preparing', round: 0,
      status: 'running', userRequest
    })
    broadcast(task.id)
    void prepare(task.id)
  }

  /** Reopens a finished or blocked crew so a routed message can resume its workers. */
  const reopen = (task: Task, crew: Crew): void => {
    if (crew.status === 'running') return
    crews.update(task.id, { status: 'running' })
    const state = store.getTaskExecution(task.id)
    if (state) store.saveTaskExecution({ ...state, phase: 'working', error: null })
    const reopened = store.updateTask(task.id, { status: 'running', deliveryStatus: 'working', error: undefined, deliveryError: undefined })
    if (reopened) send('task:updated', reopened)
  }

  const deliver = async (taskId: string, worker: CrewWorker, message: CrewMessage): Promise<void> => {
    const prompt = crewFollowupPrompt(message)
    if (agentProcesses.isRunning(taskId, worker.id)) {
      const agent = getAgent(worker.agentId)
      if (agent?.supportsSteering && worker.sessionId) {
        await agentProcesses.steer({ taskId, workerId: worker.id, sessionId: worker.sessionId, message: prompt })
        return
      }
      queuedTurns.set(`${taskId}:${worker.id}`, { prompt, resume: true })
      return
    }
    if (!worker.sessionId) {
      const task = store.getTask(taskId)!
      queueTurn(taskId, worker, initialPrompt(task, crews.require(taskId), worker), false)
      return
    }
    queueTurn(taskId, worker, prompt, true)
  }

  const message: CrewEngine['message'] = async ({ taskId, text, targets = [] }) => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    if (isTaskSettled(task)) throw new Error('This task is archived and cannot receive new instructions')
    const crew = crews.require(taskId)
    const workers = crews.workers(taskId)
    for (const target of targets) if (!workers.some((worker) => worker.id === target)) throw new Error('Unknown crew worker')
    if (finishing.has(taskId) || task.deliveryStatus === 'finalizing') throw new Error('The crew is finishing. Wait and try again.')
    const saved = crews.addMessage(taskId, text, targets)
    recordSystemEvent(taskId, `You${targets.length ? ` (to ${targets.map((id) => workers.find((worker) => worker.id === id)!.label).join(', ')})` : ''}:\n${text}`)
    reopen(task, crew)
    const recipients = workers.filter((worker) => (targets.length ? targets.includes(worker.id) : worker.role !== 'orchestrator'))
    for (const worker of recipients) await deliver(taskId, worker, saved)
    broadcast(taskId)
    return saved
  }

  const answer: CrewEngine['answer'] = async ({ taskId, itemId, reply }) => {
    const item = crews.items(taskId).find((entry) => entry.id === itemId)
    if (!item) throw new Error('Checklist item not found')
    if (item.kind !== 'question') throw new Error('Only questions can be answered')
    crews.updateItem(taskId, itemId, { kind: 'answer', reply, resolvedAt: Date.now() })
    if (item.workerId) await message({ taskId, text: reply, targets: [item.workerId] })
    else broadcast(taskId)
  }

  const cancel: CrewEngine['cancel'] = (taskId) => {
    const crew = crews.get(taskId)
    if (!crew || crew.status === 'complete' || crew.status === 'cancelled') return false
    crews.update(taskId, { status: 'cancelled' })
    recordSystemEvent(taskId, 'Stop requested by user.')
    const cancelled = agentProcesses.cancel(taskId)
    if (!agentProcesses.isTaskActive(taskId)) void finish(taskId, 'cancelled')
    return cancelled || true
  }

  const callTool: CrewEngine['callTool'] = (owner, name, args) => {
    const worker = crews.worker(owner.taskId, owner.workerId)
    if (!worker) throw new Error('Crew worker not found')
    switch (name) {
      case 'anvil_ask_user': {
        const question = String(args.question).trim()
        if (!question) throw new Error('Ask a non-empty question')
        note(owner.taskId, 'question', question, undefined, worker.id)
        return { ok: true, note: 'The question is on the checklist. Continue on a safe assumption; the reply will arrive as a new message.' }
      }
      case 'anvil_report': {
        const summary = String(args.summary).trim()
        if (!summary) throw new Error('Report a non-empty summary')
        const kind = args.status === 'done' ? 'done' : 'in_progress'
        const existing = crews.items(owner.taskId).find((item) => item.workerId === worker.id && item.kind === 'in_progress')
        if (existing) crews.updateItem(owner.taskId, existing.id, { kind, title: `${worker.label}: ${summary.split('\n')[0].slice(0, 160)}`, body: summary, ...(kind === 'done' ? { resolvedAt: Date.now() } : {}) })
        else crews.addItem(owner.taskId, { workerId: worker.id, kind, title: `${worker.label}: ${summary.split('\n')[0].slice(0, 160)}`, body: summary })
        broadcast(owner.taskId)
        return { ok: true }
      }
      default:
        throw new Error(`Unknown crew tool: ${name}`)
    }
  }

  return {
    crews,
    start,
    snapshot: (taskId) => crews.snapshot(taskId),
    message,
    answer,
    cancel,
    callTool,
    isCrewTask: (taskId) => Boolean(store.getTask(taskId)?.crewPattern)
  }
}
