import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { taskDependencies } from '@anvil/protocol/task-dependencies'
import { captureCheckpoint } from './checkpoints'
import { handoffPrompt } from './session-context'
import { dependencyBase, sharedContext } from './dependencies'
import { budgetBlock } from './budget'
import { sessionFactories } from '../factories'
import { factoryReadOnly, sessionRequest, stagePrompt } from './factory-run'
import type { Task } from '@anvil/protocol/types'
import { getAgent } from '../agents/registry'
import { resolveProjectlessTaskDirectory, resolveWorkspaceExecution } from '../agents/workspace-execution'
import { localTaskPrompt, planningPrompt } from '../agents/task-prompts'
import type { RecordSystemEvent, TaskContext } from './context'
import type { TaskExecution } from './task-execution'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { promptWithAttachments } from '../task-attachment-storage'
import { requireProjectCheckoutAvailable, usesManagedWorktree } from './checkout'
import { installDependencies } from './setup'

interface TaskStartContext extends TaskContext {
  recordSystemEvent: RecordSystemEvent
  stopTask: TaskExecution['stopTask']
}

export function registerTaskStarts(context: TaskStartContext): (taskId: string) => Promise<Task> {
  const { store, agentProcesses, gitDelivery, send, recordSystemEvent, stopTask } = context
  const starting = new Set<string>()
  let closing = false
  let scheduled = false
  agentProcesses.on('closing', () => { closing = true })

  const startTask = async (taskId: string): Promise<Task> => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task was deleted')
    if (closing || starting.has(taskId) || task.status !== 'running' || task.deliveryStatus !== 'preparing') return task
    const dependencies = taskDependencies(task, id => store.getTask(id))
    for (const source of dependencies.upstream) {
      if (source.deliveryStatus !== 'reviewable' || dependencies.reason) continue
      if (source.checks && source.checks.headCommit === source.headCommit) continue
      if (store.getProjects(source.workspaceId).find(item => item.id === source.projectId)?.checkCommand?.trim()) {
        dependencies.reason = 'Waiting for checks on ' + source.title
      }
    }
    if (!dependencies.reason) {
      const hold = budgetBlock(store, task, starting)
      if (hold) dependencies.reason = hold.startsWith('Waiting') ? hold : 'Budget paused · ' + hold
    }
    if (dependencies.reason) {
      if (task.deliveryError === dependencies.reason) return task
      const queued = store.updateTask(task.id, { deliveryError: dependencies.reason })!
      send('task:updated', queued)
      recordSystemEvent(task.id, dependencies.reason)
      return queued
    }
    if (task.deliveryError) {
      send('task:updated', store.updateTask(task.id, { deliveryError: undefined })!)
    }
    starting.add(taskId)
    try {
      const requireRunningTask = (): void => {
        const current = store.getTask(task.id)
        if (!current) throw new Error('Task was deleted')
        if (closing || current.status !== 'running') throw new Error('Task stopped during preparation')
        requireProjectCheckoutAvailable(store, current)
      }
      try {
        const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
        if (task.projectId !== undefined && !project) throw new Error('Project not found')
        const agent = getAgent(task.agentId)
        if (!agent) throw new Error(`Unknown agent: ${task.agentId}`)
        const state = store.getTaskExecution(task.id)
        if (!state) throw new Error('Task execution not found')
        if (state.factory && task.parentTaskId) {
          state.factory.sharedContext = sharedContext(store, task, dependencies.upstream)
          if (dependencies.upstream.length) state.factory.run.dependencyHeads = dependencies.heads
          if (state.factory.sharedContext || dependencies.upstream.length) store.saveTaskExecution(state)
        }
        const images = state.hasImages ? store.taskImages.read(task.id) : undefined
        if (state.hasImages && !images) throw new Error('The original task images were cleared')
        const attachments = state.hasAttachments ? store.taskAttachments.read(task.id) : undefined
        if (state.hasAttachments && !attachments) throw new Error('The original task attachments were cleared')
        const workspace = resolveWorkspaceExecution(store, task.workspaceId)
        const { routing, handoff } = task.kind === 'session' || task.origin ? store.getConversationState(task.id) : {}
        const request = promptWithAttachments(handoff ? [handoffPrompt(handoff), 'Current request:', task.prompt].join('\n') : task.prompt, attachments)
        const readOnly = factoryReadOnly(state.factory) || task.kind === 'session' && agentCapabilities(agent).readOnlyLead
        const customPrompt = state.factory ? stagePrompt(task, state.factory, request)
          : routing ? sessionRequest(request, routing, store.getProjects(task.workspaceId), sessionFactories(store, task.workspaceId, routing.sessionMode)) : undefined
        if (state.factory) recordSystemEvent(task.id, state.factory.run.name + ' · ' + state.factory.run.stage)
        if (!project || isLocalTask(task)) await captureCheckpoint(context, task, 'Task started')
        if (!project) {
          if (!isLocalTask(task)) throw new Error('Tasks without a project run in a local directory')
          const cwd = resolveProjectlessTaskDirectory(store, task)
          if (state.projectPath !== cwd) throw new Error('Task directory does not match its workspace')
          requireRunningTask()
          const preparedTask = store.updateTask(task.id, { cwd, deliveryStatus: 'unavailable' })!
          send('task:updated', preparedTask)
          agentProcesses.start({
            workspace,
            taskId: task.id,
            agent,
            prompt: customPrompt ?? localTaskPrompt(request),
            images,
            model: task.model,
            reasoningEffort: state.reasoningEffort,
            cwd,
            readOnly,
            issueTracker: false,
            beforeDispatch: requireRunningTask
          })
          return preparedTask
        }
        requireRunningTask()
        if (isLocalTask(task)) {
          const git = await gitDelivery.status(project.path)
          requireRunningTask()
          const localTask = store.updateTask(task.id, {
            cwd: project.path,
            deliveryStatus: 'unavailable'
          })!
          send('task:updated', localTask)
          recordSystemEvent(task.id, `Using local checkout: ${project.path}`)
          const prompt = customPrompt ?? localTaskPrompt(request)
          if (git.isRepository) await gitDelivery.captureWorkingTree(task.id, project.path)
          requireRunningTask()
          agentProcesses.start({
            workspace,
            taskId: task.id,
            agent,
            prompt,
            images,
            model: task.model,
            reasoningEffort: state.reasoningEffort,
            cwd: project.path,
            projectPath: project.path,
            readOnly,
            issueTracker: false,
            beforeDispatch: requireRunningTask
          })
          return localTask
        }

        const base = task.origin?.base ?? (task.startBase ? await gitDelivery.resolveWorktreeBase(project.path, task.startBase)
          : dependencies.local.length ? await dependencyBase(project.path, dependencies.local) : undefined)
        const prepared = await gitDelivery.prepareBranch(project.path, task.id, requireRunningTask, base)
        if (store.getTask(task.id)?.status !== 'running') {
          await gitDelivery.releaseWorktree(project.path, task.id, prepared.branchName)
          throw Error('Task stopped during preparation')
        }
        const preparedTask = store.updateTask(task.id, {
          cwd: prepared.cwd,
          deliveryError: undefined,
          deliveryStatus: 'working',
          baseBranch: prepared.baseBranch,
          branchName: prepared.branchName,
          baseCommit: prepared.baseCommit
        })!
        send('task:updated', preparedTask)
        requireRunningTask()
        recordSystemEvent(task.id, `Task checkout: ${prepared.cwd}\nBranch: ${prepared.branchName}\nStarting commit: ${prepared.baseCommit}`)
        if (prepared.initializedRepository) {
          recordSystemEvent(task.id, 'Created the repository initial commit.')
        }
        await installDependencies(project, prepared.cwd, (text, failed) => recordSystemEvent(task.id, text, undefined, failed ? 'error' : undefined))
        requireRunningTask()
        await captureCheckpoint(context, preparedTask, 'Task started')
        const prompt = customPrompt ?? planningPrompt(request, state)
        requireRunningTask()
        agentProcesses.start({
          workspace,
          taskId: task.id,
          agent,
          prompt,
          images,
          model: task.model,
          reasoningEffort: state.reasoningEffort,
          cwd: prepared.cwd,
          projectPath: project.path,
          readOnly,
          issueTracker: !state.factory,
          beforeDispatch: requireRunningTask
        })
        return preparedTask
      } catch (error) {
        store.taskImages.remove(task.id)
        store.taskAttachments.remove(task.id)
        const current = store.getTask(task.id)
        if (!current) {
          if (usesManagedWorktree(task)) await gitDelivery.releaseWorktree(task.id)
          throw new Error('Task was deleted')
        }
        if (current.status !== 'running') return current
        const message = error instanceof Error ? error.message : String(error)
        const failed = store.updateTask(task.id, {
          status: 'pending',
          endedAt: Date.now(),
          exitCode: null,
          error: message,
          deliveryStatus: 'failed',
          deliveryError: message
        })!
        recordSystemEvent(task.id, `Could not start task: ${message}`, 'delivery', 'error')
        stopTask(task.id, message)
        send('task:updated', failed)
        return failed
      }
    } finally {
      starting.delete(taskId)
    }
  }

  const schedule = (): void => {
    if (closing || scheduled) return
    scheduled = true
    setImmediate(() => {
      scheduled = false
      if (closing) return
      for (const taskId of store.preparingTaskIds()) {
        if (starting.has(taskId)) continue
        const state = store.getTaskExecution(taskId)
        if (!state?.factory && state?.phase !== 'planning' && !state?.budgetQueued) continue
        void startTask(taskId).catch((error) => console.warn('Could not start queued task:', error))
      }
    })
  }
  store.subscribeActivity(schedule)
  schedule()
  return startTask
}
