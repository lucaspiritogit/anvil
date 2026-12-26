import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { budgetBlock, requireBudget } from './budget'
import { captureCheckpoint } from './checkpoints'
import { resetProviderSession } from './provider-session'
import { leftOutSlices } from './factory-slices'
import { activeAssignment, advanceFactory, factoryReadOnly, stagePrompt } from './factory-run'
import { leftOutOfPlan } from '@anvil/protocol/factories'
import { shouldCompactContext } from '@anvil/protocol/task-context'
import { resolveProjectlessTaskDirectory, resolveTaskWorkspace } from '../agents/workspace-execution'
import { GIT_SYSTEM_PROMPT, getAgent } from '../agents/registry'
import { freshSessionPrompt, implementationPrompt, taskRecoveryPrompt } from '../agents/task-prompts'
import { hasIssuePlan, isLocalTask } from '@anvil/protocol/task-checkout'
import type { ExitInfo } from '../agents/process-manager'
import type { TaskContext } from './context'
import type { RecordSystemEvent } from './context'
import { TaskIssues } from './task-issues'
import type { TaskCompletion } from './completion'
import type { TaskExecutionState } from '@anvil/protocol/types'
import { requireProjectCheckoutAvailable, usesManagedWorktree } from './checkout'
import { promptWithAttachments } from '../task-attachment-storage'
import type { AgentRunJournal } from './agent-runs'
import { MAX_RECOVERY_ATTEMPTS, retryDelay } from '../agents/agent-failure'

const RECOVERY_WINDOW_MS = 120_000

interface TaskRetry {
  attempt: number
  deadline: number
  timer?: ReturnType<typeof setTimeout>
}

export interface TaskExecution {
  initializeTask(taskId: string, projectPath: string, settings?: Pick<TaskExecutionState, 'reasoningEffort' | 'hasImages' | 'hasAttachments' | 'factory'>): TaskExecutionState
  resumeTask(taskId: string): TaskExecutionState
  acceptTaskResume(taskId: string): void
  rollbackTaskResume(taskId: string, previousState: TaskExecutionState): void
  stopTask(taskId: string, error: string): void
  deferTaskCleanup(taskId: string, projectPath: string, branchName: string): void
  skipTaskCleanup(taskId: string): void
  finishTaskTurn(info: ExitInfo): Promise<void>
  runSessionTurn(taskId: string, options: {
    cwd: string
    prompt: string
    beforeDispatch: () => void
  }): Promise<ExitInfo>
  requireFinishedTask(taskId: string): void
  turnStopped(taskId: string): boolean
  onTurnSettled(listener: (taskId: string) => void): void
}

/** Anvil runs one turn per claimed issue and continues to the next issue once its changes are finalized. */
export function registerTaskExecution(
  { store, agentProcesses, gitDelivery, send, recordSystemEvent, journal }: TaskContext & { recordSystemEvent: RecordSystemEvent; journal?: AgentRunJournal },
  completeTask: TaskCompletion
): TaskExecution {
  const settledListeners: ((taskId: string) => void)[] = []
  const turnSettled = (taskId: string): void => {
    setImmediate(() => {
      for (const listener of settledListeners) {
        try { listener(taskId) } catch (error) { console.warn('Turn settlement listener failed:', error) }
      }
    })
  }
  const finishTask: TaskCompletion = async (info, options) => {
    try {
      await completeTask(info, options)
    } finally {
      turnSettled(info.taskId)
    }
  }
  const issues = new TaskIssues(store)
  // Retries belong to this running scheduler. App restarts retain the existing
  // interrupted-task recovery policy instead of silently relaunching work.
  const retries = new Map<string, TaskRetry>()
  const deferredTaskCleanup = new Map<string, { projectPath: string; branchName: string }>()
  const skippedTaskCleanup = new Set<string>()
  const sessionTurns = new Map<string, (info: ExitInfo) => void>()
  let closing = false
  const clearRetry = (taskId: string): void => {
    const pending = retries.get(taskId)
    clearTimeout(pending?.timer)
    retries.delete(taskId)
    if (pending?.timer && !closing) journal?.cancelRetry(taskId)
  }
  agentProcesses.on('closing', () => {
    closing = true
    for (const pending of retries.values()) clearTimeout(pending.timer)
    retries.clear()
  })
  const notify = (taskId: string): void => {
    const task = store.getTask(taskId)
    if (task) send('task:updated', task)
  }
  const initializeTask: TaskExecution['initializeTask'] = (taskId, projectPath, settings = {}) => {
    const saved = store.transaction(() => {
      const task = store.getTask(taskId)
      if (!task) throw new Error('Task not found')
      if (isLocalTask(task) || settings.factory) {
        return store.saveTaskExecution({
          taskId,
          projectPath,
          parentIssueId: '',
          phase: 'working',
          issueIds: [],
          currentIssueId: null,
          error: null,
          ...settings
        })
      }
      const state = issues.initialize(taskId, projectPath)
      return store.saveTaskExecution({ ...state, ...settings })
    }, store.getTask(taskId)?.workspaceId)
    notify(taskId)
    return saved
  }
  const stopTask = (taskId: string, error: string): void => {
    clearRetry(taskId)
    const state = store.getTaskExecution(taskId)
    if (state && !hasIssuePlan(state)) {
      if (state.phase !== 'complete') store.saveTaskExecution({ ...state, phase: 'blocked', error })
    } else {
      issues.stop(taskId, error)
    }
    notify(taskId)
  }

  // Each task runs one agent process at a time.
  const starting = new Set<string>()

  const startNextTurn = async (taskId: string): Promise<void> => {
    if (closing || starting.has(taskId) || agentProcesses.isRunning(taskId)) return
    starting.add(taskId)
    try {
      const task = store.getTask(taskId)
      const state = store.getTaskExecution(taskId)
      if (!task || isLocalTask(task) || task.status !== 'running' || state?.phase !== 'working') return
      const project = store.getProjects(task?.workspaceId).find((entry) => entry.id === task.projectId)
      if (!project) throw new Error('Project not found')
      const agent = getAgent(task.agentId)
      if (!agent) throw new Error('Agent not found')
      const workspace = resolveTaskWorkspace(store, task.id)
      if (!usesManagedWorktree(task) || !task.branchName) throw new Error('Planned tasks require an isolated worktree')
      let cwd = task.cwd
      let baseCommit: string | undefined
      const checkout = await gitDelivery.checkoutBranch(project.path, taskId, task.branchName, task.baseBranch, () => {
        if (store.getTask(taskId)?.status !== 'running') throw new Error('Task stopped before the next issue')
      })
      cwd = checkout.cwd
      baseCommit = checkout.baseCommit
      if (store.getTask(taskId)?.status !== 'running') {
        if (!store.getTask(taskId)) {
          if (usesManagedWorktree(task)) {
            if (task.branchName) void gitDelivery.releaseWorktree(project.path, taskId, task.branchName)
            else void gitDelivery.releaseWorktree(taskId)
          }
        }
        return
      }
      requireProjectCheckoutAvailable(store, task)
      const images = state.hasImages ? store.taskImages.read(taskId) : undefined
      if (state.hasImages && !images) throw new Error('The original task images were cleared. Start a new task and attach the images again.')
      const attachments = state.hasAttachments ? store.taskAttachments.read(taskId) : undefined
      if (state.hasAttachments && !attachments) throw new Error('The original task attachments were cleared. Start a new task and attach the original files again.')
      requireBudget(store, store.getTask(taskId)!)
      const issue = issues.claim(taskId, baseCommit)
      if (!issue) throw new Error('No task issue is ready in the Anvil issue tracker. Inspect dependencies and work claimed by other clients.')
      const running = store.updateTask(taskId, {
        cwd, endedAt: undefined, error: undefined, exitCode: null,
        deliveryStatus: 'working', deliveryError: undefined
      })!
      send('task:updated', running)
      agentProcesses.start({
        workspace,
        taskId, issueId: issue.id, agent, cwd, projectPath: project.path, model: task.model,
        reasoningEffort: state.reasoningEffort,
        images,
        beforeDispatch: () => {
          const current = store.getTask(taskId)
          if (current?.status !== 'running') throw new Error('Task stopped before dispatch')
          requireProjectCheckoutAvailable(store, current)
        },
        prompt: `${GIT_SYSTEM_PROMPT}\n\n${implementationPrompt(promptWithAttachments(task.prompt, attachments), issue, project.path)}`
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      stopTask(taskId, message)
      if (store.getTask(taskId)?.status === 'running') await finishTask({ taskId, code: 1, cancelled: false, error: message })
    } finally {
      starting.delete(taskId)
    }
  }

  const scheduleRetry = (info: ExitInfo): boolean => {
    const retry = info.result?.retry
    const task = store.getTask(info.taskId)
    const state = store.getTaskExecution(info.taskId)
    const sessionId = info.result?.sessionId
    if (closing || !retry || !task || !state || !sessionId || task.sessionId !== sessionId ||
      task.status !== 'running' || agentProcesses.isRunning(task.id) ||
      !['planning', 'working', 'recovering'].includes(state.phase)) return false
    const previous = retries.get(task.id)
    const attempt = (previous?.attempt ?? journal?.latest(task.id)?.attempt ?? 0) + 1
    const deadline = previous?.deadline ?? Date.now() + RECOVERY_WINDOW_MS
    const delay = retryDelay(attempt, retry)
    if (attempt > MAX_RECOVERY_ATTEMPTS || Date.now() + delay > deadline) {
      journal?.retryExhausted(task.id)
      recordSystemEvent(task.id, 'Automatic recovery exhausted. Task will pause for intervention.')
      return false
    }
    const pending: TaskRetry = { attempt, deadline }
    retries.set(task.id, pending)
    const stillCurrent = (): boolean => {
      if (closing || retries.get(task.id) !== pending) return false
      const current = store.getTask(task.id)
      const execution = store.getTaskExecution(task.id)
      return current?.status === 'running' && current.sessionId === sessionId &&
        current.workspaceId === task.workspaceId && current.projectId === task.projectId &&
        current.agentId === task.agentId && current.cwd === task.cwd && current.branchName === task.branchName &&
        execution?.phase === state.phase && execution.currentIssueId === state.currentIssueId
    }
    pending.timer = setTimeout(() => {
      pending.timer = undefined
      void (async () => {
        if (!stillCurrent()) {
          if (retries.get(task.id) === pending) clearRetry(task.id)
          if (!closing) journal?.cancelRetry(task.id)
          return
        }
        try {
          if (agentProcesses.isRunning(task.id)) return
          const local = !hasIssuePlan(state)
          const issue = !local && state.currentIssueId ? issues.list(task.id).find((item) => item.id === state.currentIssueId) : undefined
          if (issue && issue.status !== 'working') throw new Error(`Issue ${issue.id} is ${issue.status}; recovery stopped.`)
          const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
          requireBudget(store, store.getTask(task.id)!)
          const agent = getAgent(task.agentId)
          if ((task.projectId !== undefined && !project) || !agent) throw new Error('Task project or agent is unavailable')
          const cwd = project?.path ?? resolveProjectlessTaskDirectory(store, task)
          if (cwd !== state.projectPath) throw new Error('Task project or directory is unavailable')
          requireProjectCheckoutAvailable(store, task)
          if (!local && (!usesManagedWorktree(task) || !task.branchName)) throw new Error('Planned tasks require an isolated worktree')
          const guidance = local ? '' : GIT_SYSTEM_PROMPT
          recordSystemEvent(task.id, `Resuming the saved agent session, attempt ${attempt}/${MAX_RECOVERY_ATTEMPTS}.`)
          agentProcesses.start({
            taskId: task.id, issueId: state.currentIssueId ?? undefined,
            workspace: resolveTaskWorkspace(store, task.id), agent, cwd: task.cwd,
            ...(project ? { projectPath: project.path } : {}), model: task.model, reasoningEffort: state.reasoningEffort,
            readOnly: task.origin?.kind === 'side' || factoryReadOnly(state.factory) || task.kind === 'session' && agentCapabilities(agent).readOnlyLead,
            issueTracker: !local,
            resumeSessionId: sessionId,
            autoCompact: shouldCompactContext(store.getTask(task.id) ?? task, store.getSettings(task.workspaceId)),
            beforeDispatch: () => {
              if (!stillCurrent()) throw new Error('Task recovery was cancelled or superseded')
              const current = store.getTask(task.id)
              if (current) requireProjectCheckoutAvailable(store, current)
            },
            prompt: `${guidance ? `${guidance}\n\n` : ''}${taskRecoveryPrompt(task, state)}`
          })
        } catch (error) {
          if (!stillCurrent()) return
          await finishTaskTurn({ taskId: task.id, code: 1, cancelled: false,
            error: error instanceof Error ? error.message : String(error) })
        }
      })()
    }, delay)
    pending.timer.unref()
    journal?.scheduleRetry(task.id, undefined, attempt, Date.now() + delay)
    recordSystemEvent(task.id, `Temporary agent failure. Retrying in ${Math.ceil(delay / 1000)}s, attempt ${attempt}/${MAX_RECOVERY_ATTEMPTS}: ${info.error ?? 'Connection failed.'}`)
    return true
  }

  const finishing = new Set<string>()
  const cancelledFinishes = new Set<string>()
  const finishTaskTurn = async (info: ExitInfo): Promise<void> => {
    const state = store.getTaskExecution(info.taskId)
    const initialTask = store.getTask(info.taskId)
    if (!state || !initialTask || initialTask.status !== 'running') return
    const local = isLocalTask(initialTask)
    if (finishing.has(info.taskId)) {
      if (info.cancelled) cancelledFinishes.add(info.taskId)
      return
    }
    if (agentProcesses.isRunning(info.taskId)) return
    if (!local && !state.factory && state.phase === 'working' && !state.currentIssueId && !info.cancelled) {
      if (info.result?.issueId) {
        clearRetry(info.taskId)
        setImmediate(() => { void startNextTurn(info.taskId) })
      }
      return
    }
    if (info.result?.issueId && info.result.issueId !== state.currentIssueId && state.phase !== 'complete') return
    // Duplicate exit notifications must not consume the retry budget or timers.
    if (retries.get(info.taskId)?.timer && !info.cancelled) return
    finishing.add(info.taskId)
    let finalizing = false
    const check = (): void => {
      if (cancelledFinishes.has(info.taskId)) {
        info = { ...info, cancelled: true }
        throw new Error('Task cancelled.')
      }
      const current = store.getTaskExecution(info.taskId)
      if (closing || store.getTask(info.taskId)?.status !== 'running' ||
        current?.phase !== state.phase || current.currentIssueId !== state.currentIssueId) {
        throw new Error('Task finalization was interrupted or superseded.')
      }
    }
    try {
      if (state.phase === 'complete') {
        clearRetry(info.taskId)
        await finishTask(info)
        return
      }
      if (state.phase === 'blocked') return
      if (info.cancelled) throw new Error('Task cancelled.')
      if (info.code !== 0) {
        const currentIssue = !local && info.result?.retry && state.currentIssueId
          ? issues.list(info.taskId).find((issue) => issue.id === state.currentIssueId) : undefined
        if ((!currentIssue || currentIssue.status === 'working') && scheduleRetry(info)) return
        throw new Error(info.error ?? 'Agent failed.')
      }
      clearRetry(info.taskId)
      if (state.factory && state.factory.run.stage !== 'end') {
        const attempt = state.factory.attempts?.at(-1)
        if (initialTask.parentTaskId && (initialTask.agentId === 'codex' || initialTask.agentId === 'openrouter') && initialTask.expectedFiles?.length &&
          attempt?.stage === state.factory.run.stage && !factoryReadOnly(state.factory) && !info.result?.changedFiles?.length &&
          !store.readEvents(info.taskId, 100).some(event => event.ts >= attempt.startedAt && event.category === 'tool_use')) {
          attempt.failed = true
          store.saveTaskExecution(state)
          throw Error('The worker reported no tool calls or file changes for an edit assignment. Inspect the output and retry the stage.')
        }
        await captureCheckpoint({ store, gitDelivery }, initialTask, 'Stage · ' + state.factory.run.stage)
        check()
        const factory = advanceFactory(state.factory, info.result?.output ?? '')
        const phase = factory.run.waitingFor ? 'blocked' : factory.run.stage === 'end' ? 'complete' : 'working'
        const assignment = activeAssignment(factory)
        const reasoningEffort = assignment ? assignment.reasoningEffort : state.reasoningEffort
        store.saveTaskExecution({ ...state, factory, phase, reasoningEffort })
        if (factory.run.waitingFor) {
          const leftOut = leftOutOfPlan(factory.run)
          if (leftOut.length) recordSystemEvent(info.taskId, 'Left out of this plan: ' + leftOut.join(', '))
          recordSystemEvent(info.taskId, 'Waiting for your reply: ' + factory.run.waitingFor)
          store.updateTask(info.taskId, { status: 'pending', endedAt: Date.now(), deliveryStatus: 'unavailable' })
          return
        }
        if (factory.run.stage !== 'end') {
          const task = store.updateTask(info.taskId, {
            ...assignment, ...resetProviderSession()
          })!
          const reason = budgetBlock(store, task)
          if (reason) {
            const error = 'Budget paused · ' + reason
            stopTask(task.id, error)
            store.updateTask(task.id, { status: 'pending', endedAt: Date.now(), deliveryStatus: 'unavailable', error })
            recordSystemEvent(task.id, error)
            return
          }
          const agent = getAgent(task.agentId)
          if (!agent) throw Error('Factory agent is unavailable')
          const attachments = state.hasAttachments ? store.taskAttachments.read(task.id) : undefined
          recordSystemEvent(task.id, factory.run.name + ' · ' + factory.run.stage)
          agentProcesses.start({
            taskId: task.id, agent, workspace: resolveTaskWorkspace(store, task.id),
            cwd: task.cwd, projectPath: task.projectId ? state.projectPath : undefined,
            model: task.model, reasoningEffort, issueTracker: false,
            readOnly: factoryReadOnly(factory),
            images: state.hasImages ? store.taskImages.read(task.id) : undefined,
            prompt: stagePrompt(task, factory, promptWithAttachments(task.prompt, attachments)),
            beforeDispatch: () => {
              if (closing || store.getTask(task.id)?.status !== 'running') throw Error('Factory stopped before dispatch')
              requireProjectCheckoutAvailable(store, task)
            }
          })
          return
        }
        const leftOut = leftOutSlices(factory.run)
        if (leftOut.length) recordSystemEvent(info.taskId, 'Not built, because the approved plan left it out: ' + leftOut.join(', '))
        await finishTask(info)
        return
      }
      if (local || state.factory) {
        store.saveTaskExecution({ ...state, phase: 'complete', error: null })
        await finishTask(info)
        return
      }
      if (state.phase === 'planning') {
        issues.finishPlanning(info.taskId)
      } else {
        const task = store.getTask(info.taskId)!
        let delivery: Awaited<ReturnType<typeof gitDelivery.finalizeBranch>> | undefined
        if (usesManagedWorktree(task) && task.branchName) {
          finalizing = true
          if (!task.baseCommit) throw new Error('The task has no base commit for finalization.')
          const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
          if (!project || project.path !== state.projectPath) throw new Error('Task project is unavailable')
          delivery = await gitDelivery.finalizeBranch(project.path, task.id, task.branchName, task.baseBranch, task.baseCommit, task.title, {
            check,
            onFinisherCommand: (command) => recordSystemEvent(task.id, command, 'did_not_commit')
          })
          check()
        }
        store.transaction(() => {
          if (delivery) store.updateTask(task.id, {
            headCommit: delivery.headCommit, filesChanged: delivery.filesChanged,
            additions: delivery.additions, deletions: delivery.deletions, deliveryStatus: 'working'
          })
          if (state.phase === 'recovering') issues.finishRecovery(task.id, delivery?.headCommit)
          else issues.finishIssue(task.id, delivery?.headCommit)
        }, task.workspaceId)
        if (state.currentIssueId) recordSystemEvent(info.taskId, `Completed issue ${state.currentIssueId}.`)
      }
      const next = store.getTaskExecution(info.taskId)
      if (next?.phase === 'complete') {
        await finishTask(info)
      } else {
        setImmediate(() => { void startNextTurn(info.taskId) })
      }
    } catch (error) {
      if (!store.getTask(info.taskId)) return
      if (cancelledFinishes.has(info.taskId)) info = { ...info, cancelled: true }
      const message = error instanceof Error ? error.message : String(error)
      const wasRunning = store.getTask(info.taskId)?.status === 'running'
      store.transaction(() => {
        stopTask(info.taskId, message)
        // Commit explicit cancellation with its incidental blocked issue state.
        if (info.cancelled && wasRunning) store.updateTask(info.taskId, { status: 'cancelled' })
        if (finalizing) store.updateTask(info.taskId, { deliveryStatus: 'failed', deliveryError: message })
      }, store.getTask(info.taskId)?.workspaceId)
      if (wasRunning) await finishTask({ ...info, code: 1, error: message }, { finalize: !finalizing })
    } finally {
      finishing.delete(info.taskId)
      cancelledFinishes.delete(info.taskId)
      // Observers must receive a snapshot after the readiness guard is released.
      store.activityChanged()
      notify(info.taskId)
      turnSettled(info.taskId)
    }
  }

  const runSessionTurn: TaskExecution['runSessionTurn'] = async (taskId, options) => {
    const task = store.getTask(taskId)
    const state = store.getTaskExecution(taskId)
    if (!task || !state) throw new Error('Task execution state is unavailable')
    if (task.status === 'running' || agentProcesses.isRunning(taskId) || sessionTurns.has(taskId)) {
      throw new Error('This task already has an active agent turn')
    }
    requireBudget(store, task)
    const agent = getAgent(task.agentId)
    if (!agent) throw new Error(`Unknown agent: ${task.agentId}`)
    const resumeSessionId = task.sessionId && agentCapabilities(agent).resume ? task.sessionId : undefined
    const prompt = resumeSessionId ? options.prompt : freshSessionPrompt(task, options.prompt)
    requireProjectCheckoutAvailable(store, task, true)
    let resolveExit!: (info: ExitInfo) => void
    const exit = new Promise<ExitInfo>((resolve) => { resolveExit = resolve })
    sessionTurns.set(taskId, resolveExit)
    try {
      await agentProcesses.startResumed({
        taskId,
        workspace: resolveTaskWorkspace(store, taskId),
        agent,
        cwd: options.cwd,
        projectPath: options.cwd,
        model: task.model,
        reasoningEffort: state.reasoningEffort,
        ...(resumeSessionId ? { resumeSessionId } : {}),
        autoCompact: Boolean(resumeSessionId) && shouldCompactContext(task, store.getSettings(task.workspaceId)),
        issueTracker: false,
        beforeDispatch: options.beforeDispatch,
        prompt
      })
      return await exit
    } catch (error) {
      if (sessionTurns.get(taskId) === resolveExit) sessionTurns.delete(taskId)
      throw error
    }
  }

  agentProcesses.on('exit', (info: ExitInfo) => {
    const repair = sessionTurns.get(info.taskId)
    if (repair) {
      sessionTurns.delete(info.taskId)
      repair(info)
      return
    }
    if (!store.getTask(info.taskId)) {
      const cleanup = deferredTaskCleanup.get(info.taskId)
      deferredTaskCleanup.delete(info.taskId)
      if (skippedTaskCleanup.delete(info.taskId)) {
        deferredTaskCleanup.delete(info.taskId)
      } else if (cleanup) void gitDelivery.releaseWorktree(cleanup.projectPath, info.taskId, cleanup.branchName)
      else void gitDelivery.releaseWorktree(info.taskId)
    }
    void finishTaskTurn(info)
  })

  const deferTaskCleanup: TaskExecution['deferTaskCleanup'] = (taskId, projectPath, branchName) => {
    deferredTaskCleanup.set(taskId, { projectPath, branchName })
  }
  const skipTaskCleanup: TaskExecution['skipTaskCleanup'] = (taskId) => {
    skippedTaskCleanup.add(taskId)
  }

  const requireStoppedTurn = (taskId: string): void => {
    if (starting.has(taskId) || finishing.has(taskId) || agentProcesses.isRunning(taskId)) {
      throw new Error('This task has not finished stopping. Wait and try again.')
    }
  }

  const requireFinishedTask = (taskId: string): void => {
    const task = store.getTask(taskId)
    if (task?.status === 'running' || agentProcesses.isRunning(taskId) ||
      task?.deliveryStatus === 'finalizing' || task?.deliveryStatus === 'did_not_commit') {
      throw new Error('This task has not finished executing')
    }
    const state = store.getTaskExecution(taskId)
    if (state?.phase !== 'complete') throw new Error('This task has not finished executing')
    if (!hasIssuePlan(state)) return
    if (issues.list(taskId).some((issue) => issue.status !== 'complete')) {
      throw new Error('This task has not finished executing')
    }
  }

  const resumeTask = (taskId: string): TaskExecutionState => {
    requireStoppedTurn(taskId)
    clearRetry(taskId)
    const state = store.getTaskExecution(taskId)
    if (state && !hasIssuePlan(state)) {
      return store.saveTaskExecution({ ...state, phase: 'recovering', error: null })
    }
    return issues.resume(taskId)
  }

  const acceptTaskResume = (taskId: string): void => {
    const state = store.getTaskExecution(taskId)
    if (!state || hasIssuePlan(state)) issues.acceptResume(taskId)
  }
  const rollbackTaskResume = (taskId: string, previousState: TaskExecutionState): void => {
    if (!hasIssuePlan(previousState)) store.saveTaskExecution(previousState)
    else issues.rollbackResume(taskId, previousState)
  }

  const turnStopped = (taskId: string): boolean =>
    !starting.has(taskId) && !finishing.has(taskId) && !agentProcesses.isRunning(taskId)
  const onTurnSettled = (listener: (taskId: string) => void): void => { settledListeners.push(listener) }

  return { turnStopped, onTurnSettled, initializeTask, resumeTask, acceptTaskResume, rollbackTaskResume,
    stopTask, deferTaskCleanup, skipTaskCleanup, finishTaskTurn, runSessionTurn,
    requireFinishedTask }
}
