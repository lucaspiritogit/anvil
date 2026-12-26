import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { requireBudget } from './budget'
import { captureCheckpoint } from './checkpoints'
import { buildHandoff } from './handoff'
import { beginProviderTurn } from './provider-session'
import type { GateDecision, SessionRouting } from '@anvil/protocol/factories'
import { activeAssignment, factoryReadOnly, replyToFactory, stagePrompt } from './factory-run'
import { shouldCompactContext } from '@anvil/protocol/task-context'
import { resolveProjectlessTaskDirectory, resolveTaskWorkspace } from '../agents/workspace-execution'
import { GIT_SYSTEM_PROMPT, getAgent } from '../agents/registry'
import type { Task, TaskExecutionState } from '@anvil/protocol/types'
import type { RecordSystemEvent, TaskContext } from './context'
import { existsSync } from 'node:fs'
import { installDependencies } from './setup'
import { requireProjectCheckoutAvailable, usesManagedWorktree } from './checkout'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { promptWithAttachments } from '../task-attachment-storage'
import { handoffPrompt, SESSION_CONTEXT_REFRESHED, type SessionTurn } from './session-context'

interface ResumeOptions {
  check: (expected?: Task) => Task
  validate: (task: Task) => void
  prompt: (task: Task, state: TaskExecutionState | undefined) => string
  session?: (task: Task, prompt: string) => SessionTurn | undefined
  gitInstructions?: boolean
  settings?: { model?: string; reasoningEffort?: string; routing?: SessionRouting; factoryReply?: string; gateDecision?: GateDecision | 'message' }
  resumeExecution?: (taskId: string) => TaskExecutionState
  acceptExecution?: (taskId: string) => void
  rollbackExecution?: (taskId: string, previousState: TaskExecutionState) => void
  recordSystemEvent?: RecordSystemEvent
}

/** Share location, saved settings and rollback for every stopped-task follow-up. */
export async function resumeTaskTurn(
  { store, agentProcesses, gitDelivery, send }: TaskContext,
  { check, validate, prompt, session, resumeExecution, acceptExecution, rollbackExecution,
    gitInstructions = true, settings, recordSystemEvent }: ResumeOptions
): Promise<Task> {
  const task = check()
  const planned = !isLocalTask(task)
  validate(task)
  requireBudget(store, task)
  const workspace = resolveTaskWorkspace(store, task.id)
  if (task.settledAt !== undefined) throw new Error('This task is archived and cannot be resumed')
  let agent = getAgent(task.agentId)
  if (!agent) throw new Error(`Unknown agent: ${task.agentId}`)
  if (task.sessionId && !agentCapabilities(agent).resume) throw new Error('This agent cannot resume its saved session')
  const project = store.getProjects(task?.workspaceId).find((item) => item.id === task.projectId)
  if (task.projectId !== undefined && !project) throw new Error('Project not found')
  if (!project && planned) throw new Error('Tasks without a project run in a local directory')
  const recordSetup = (text: string, failed: boolean): void => recordSystemEvent?.(task.id, text, undefined, failed ? 'error' : undefined)
  let expected = task
  const guard = (): Task => {
    const current = check(expected)
    validate(current)
    if (agentProcesses.isRunning(task.id)) throw new Error('This task is already running')
    requireProjectCheckoutAvailable(store, current)
    return current
  }
  const savedState = store.getTaskExecution(task.id)
  const images = savedState?.hasImages ? store.taskImages.read(task.id) : undefined
  const attachments = savedState?.hasAttachments ? store.taskAttachments.read(task.id) : undefined
  const missing = task.sessionId ? [] : [
    ...(savedState?.hasImages && !images ? ['images'] : []),
    ...(savedState?.hasAttachments && !attachments ? ['files'] : [])
  ]
  const missingNotice = missing.length ? `The original ${missing.join(' and ')} attached to this task are no longer available.` : undefined
  try {
    const cwd = project?.path ?? resolveProjectlessTaskDirectory(store, task)
    if (!project && savedState && savedState.projectPath !== cwd) throw new Error('Task directory does not match its workspace')
    let location: Partial<Task> = { cwd }
    if (planned && !usesManagedWorktree(task)) throw new Error('Planned tasks require an isolated worktree')
    if (project && usesManagedWorktree(task) && task.branchName) {
      const recreated = !task.cwd || !existsSync(task.cwd)
      const checkout = await gitDelivery.checkoutBranch(project.path, task.id, task.branchName, task.baseBranch, guard)
      location = { cwd: checkout.cwd }
      if (recreated) {
        await installDependencies(project, checkout.cwd, recordSetup)
        guard()
      }
    } else if (project && usesManagedWorktree(task)) {
      guard()
      const base = task.origin?.base ?? (task.startBase ? await gitDelivery.resolveWorktreeBase(project.path, task.startBase) : undefined)
      const prepared = await gitDelivery.prepareBranch(project.path, task.id, () => { guard() }, base)
      location = { cwd: prepared.cwd, baseCommit: prepared.baseCommit, baseBranch: prepared.baseBranch, branchName: prepared.branchName }
      // Retain the temporary checkout even if dispatch is interrupted. The
      // next attempt must reuse it instead of creating another branch.
      if (store.getTask(task.id)) {
        store.updateTask(task.id, location)
        expected = { ...task, ...location }
      }
      await installDependencies(project, prepared.cwd, recordSetup)
      guard()
    }
    if (project && !usesManagedWorktree(task) && (await gitDelivery.status(project.path)).isRepository) {
      await gitDelivery.captureWorkingTree(task.id, project.path)
    }
    const current = guard()
    requireBudget(store, current)
    await captureCheckpoint({ store, gitDelivery }, { ...current, ...location }, 'Before follow-up')
    guard()
    const previousState = store.getTaskExecution(task.id)
    const conversation = settings?.routing ? store.getConversationState(task.id) : undefined
    let providerTurn: ReturnType<typeof beginProviderTurn> | undefined
    let running: Task | undefined
    const newWorker = settings?.gateDecision !== undefined && settings.gateDecision !== 'message'
    let turn: SessionTurn | undefined
    try {
      const resumed = resumeExecution ? resumeExecution(task.id) : previousState
      let state = resumed
      if (state && settings) {
        const factory = state.factory
        if (settings.reasoningEffort !== undefined) state = { ...state, reasoningEffort: settings.reasoningEffort }
        if (settings.factoryReply && factory && factory.run.stage !== 'end') {
          const next = replyToFactory(factory, settings.factoryReply, settings.gateDecision)
          const assignment = activeAssignment(next)
          state = { ...state, factory: next, ...(assignment ? { reasoningEffort: assignment.reasoningEffort } : {}) }
        }
        if (state !== resumed) store.saveTaskExecution(state)
      }
      const assignment = activeAssignment(state?.factory)
      if (assignment) {
        agent = getAgent(assignment.agentId)
        if (!agent) throw Error('Unknown factory agent: ' + assignment.agentId)
      }
      if (agentCapabilities(agent).localTasksOnly && (planned || current.kind === 'session' || state?.factory)) {
        throw new Error(`${agent.label} now supports local text tasks only. Start a local task or choose another provider.`)
      }
      const request = state?.factory && state.factory.run.stage !== 'end' && settings?.factoryReply
        ? stagePrompt({ ...current, ...assignment }, state.factory, current.prompt)
        : prompt(current, state)
      turn = session?.(current, request)
      const rejoining = !turn && !current.sessionId && !state?.factory && current.kind !== 'session'
      const conversationPrompt = turn?.prompt ?? (rejoining ? [handoffPrompt(buildHandoff(store, current)), 'Current request:', request].join('\n') : request)
      const message = missingNotice ? `${conversationPrompt}\n\n${missingNotice} Ask the user to attach them again if you need them.` : conversationPrompt
      providerTurn = beginProviderTurn(current, { newWorker, conversation: !!turn, fresh: !!turn?.fresh })
      const { resumeSessionId, patch } = providerTurn
      const managed = usesManagedWorktree(current) && Boolean(location.branchName ?? current.branchName)
      const guidance = managed ? GIT_SYSTEM_PROMPT : ''
      const basePrompt = guidance && gitInstructions ? `${guidance}\n\n${message}` : message
      const executionPrompt = resumeSessionId ? basePrompt : promptWithAttachments(basePrompt, attachments)
      const fallbackPrompt = promptWithAttachments(turn?.briefing ?? basePrompt, attachments)
      guard()
      running = store.transaction(() => {
        if (conversation && settings?.routing) store.saveConversationState(task.id, { ...conversation, routing: settings.routing })
        return store.updateTask(task.id, {
          ...patch, ...location, ...(settings?.model !== undefined ? { model: settings.model } : {}), ...assignment,
          status: 'running', endedAt: undefined, exitCode: null, error: undefined,
          deliveryStatus: managed ? 'working' : 'unavailable', deliveryError: undefined
        })!
      }, current.workspaceId)
      // No scheduled callback: startup errors return to the invoking handler.
      await agentProcesses.startResumed({
        workspace,
        beforeDispatch: () => {
          const dispatching = check(running)
          requireProjectCheckoutAvailable(store, dispatching)
        },
        taskId: task.id, issueId: state?.currentIssueId ?? undefined, agent, cwd: running.cwd,
        ...(project ? { projectPath: project.path } : {}), model: running.model, reasoningEffort: state?.reasoningEffort,
        readOnly: current.origin?.kind === 'side' || factoryReadOnly(state?.factory) || current.kind === 'session' && agentCapabilities(agent).readOnlyLead,
        issueTracker: planned && !state?.factory,
        resumeSessionId,
        autoCompact: shouldCompactContext(current, store.getSettings(current.workspaceId)),
        prompt: executionPrompt,
        images,
        resumeFallbackPrompt: resumeExecution && state?.phase !== 'complete' && (!state?.hasImages || images) && (!state?.hasAttachments || attachments)
          ? fallbackPrompt
          : undefined
      })
      if (turn?.fresh && current.sessionId) recordSystemEvent?.(task.id, SESSION_CONTEXT_REFRESHED)
      if (missingNotice) recordSystemEvent?.(task.id, `${missingNotice} The agent continued without them.`)
      acceptExecution?.(task.id)
      send('task:updated', store.getTask(task.id) ?? running)
      return store.getTask(task.id) ?? running
    } catch (error) {
      // Do not resurrect a deleted task or overwrite a newer lifecycle transition.
      const latest = store.getTask(task.id)
      if (latest && (!running || latest.status === 'running' && latest.deliveryStatus === running.deliveryStatus)) {
        const restored = store.transaction(() => {
          if (previousState) {
            if (rollbackExecution) rollbackExecution(task.id, previousState)
            else store.saveTaskExecution(previousState)
          }
          if (conversation && running) store.saveConversationState(task.id, conversation)
          return store.updateTask(task.id, {
            ...current, ...location, ...providerTurn?.rollback(latest),
            title: latest.title, titlePending: latest.titlePending, branchName: latest.branchName,
            inputTokens: latest.inputTokens, outputTokens: latest.outputTokens, cachedTokens: latest.cachedTokens,
            totalTokens: latest.totalTokens, costUsd: latest.costUsd
          }, current)!
        }, current.workspaceId)
        send('task:updated', restored)
      }
      throw error
    }
  } catch (error) {
    if (!store.getTask(task.id) && usesManagedWorktree(task)) await gitDelivery.releaseWorktree(task.id)
    throw error
  }
}
