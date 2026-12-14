import type { Task } from '@anvil/protocol/types'
import { getAgent } from '../agents/registry'
import { resolveProjectlessTaskDirectory, resolveWorkspaceExecution } from '../agents/workspace-execution'
import { designTaskPrompt, localTaskPrompt, planningPrompt } from '../agents/task-prompts'
import { startsWithAgentInvocation } from '@anvil/protocol/agent-commands'
import type { TaskMemory } from '../memory/task-memory'
import type { RecordSystemEvent, TaskContext } from './context'
import type { TaskExecution } from './task-execution'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { promptWithAttachments } from '../task-attachment-storage'
import { requireProjectCheckoutAvailable, usesManagedWorktree } from './checkout'
import { installDependencies } from './setup'

interface TaskStartContext extends TaskContext {
  recordSystemEvent: RecordSystemEvent
  stopTask: TaskExecution['stopTask']
  promptWithProjectMemory: TaskMemory['promptWithProjectMemory']
}

export function registerTaskStarts(context: TaskStartContext): (taskId: string) => Promise<Task> {
  const { store, agentProcesses, gitDelivery, send, recordSystemEvent, stopTask, promptWithProjectMemory } = context
  const starting = new Set<string>()
  let closing = false
  let scheduled = false
  agentProcesses.on('closing', () => { closing = true })

  const startTask = async (taskId: string): Promise<Task> => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task was deleted')
    if (closing || starting.has(taskId) || task.status !== 'running' || task.deliveryStatus !== 'preparing') return task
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
        const images = state.hasImages ? store.taskImages.read(task.id) : undefined
        if (state.hasImages && !images) throw new Error('The original task images were cleared')
        const attachments = state.hasAttachments ? store.taskAttachments.read(task.id) : undefined
        if (state.hasAttachments && !attachments) throw new Error('The original task attachments were cleared')
        const workspace = resolveWorkspaceExecution(store, task.workspaceId)
        if (!project) {
          if (!isLocalTask(task)) throw new Error('Tasks without a project run in a local directory')
          const cwd = resolveProjectlessTaskDirectory(store, task)
          if (state.projectPath !== cwd) throw new Error('Task directory does not match its workspace')
          requireRunningTask()
          const preparedTask = store.updateTask(task.id, { cwd, deliveryStatus: 'unavailable' })!
          send('task:updated', preparedTask)
          const taskPrompt = promptWithAttachments(task.prompt, attachments)
          agentProcesses.start({
            workspace,
            taskId: task.id,
            agent,
            prompt: task.designId ? designTaskPrompt(taskPrompt) : localTaskPrompt(taskPrompt),
            images,
            model: task.model,
            reasoningEffort: state.reasoningEffort,
            cwd,
            issueTracker: false,
            beforeDispatch: requireRunningTask
          })
          return preparedTask
        }
        const git = await gitDelivery.status(project.path)
        requireRunningTask()
        if (isLocalTask(task)) {
          const localTask = store.updateTask(task.id, {
            cwd: project.path,
            deliveryStatus: 'unavailable'
          })!
          send('task:updated', localTask)
          recordSystemEvent(task.id, `Using local checkout: ${project.path}`)
          const enrichedPrompt = startsWithAgentInvocation(task.prompt) ? task.prompt : await promptWithProjectMemory(project.id, task.prompt, task.workspaceId)
          const prompt = localTaskPrompt(promptWithAttachments(enrichedPrompt, attachments))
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
            issueTracker: false,
            beforeDispatch: requireRunningTask
          })
          return localTask
        }
        if (!git.isRepository) {
          throw new Error('An isolated worktree requires a Git repository')
        }

        const base = task.startBase ? await gitDelivery.resolveWorktreeBase(project.path, task.startBase) : undefined
        const prepared = await gitDelivery.prepareBranch(project.path, task.id, requireRunningTask, base)
        const preparedTask = store.updateTask(task.id, {
          cwd: prepared.cwd,
          ...(store.getTask(task.id)?.status === 'running' ? { deliveryStatus: 'working' as const } : {}),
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
        // Memory enriches agent input; it must not hold up branch creation.
        const enrichedPrompt = startsWithAgentInvocation(task.prompt) ? task.prompt : await promptWithProjectMemory(project.id, task.prompt, task.workspaceId)
        const prompt = planningPrompt(promptWithAttachments(enrichedPrompt, attachments), state)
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
          issueTracker: true,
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
      for (const task of store.getTasks()) {
        if (task.status !== 'running' || task.deliveryStatus !== 'preparing' || task.branchName ||
          task.sessionId || store.getTaskExecution(task.id)?.phase !== 'planning') continue
        void startTask(task.id).catch((error) => console.warn('Could not start queued task:', error))
      }
    })
  }
  store.subscribeActivity(schedule)
  schedule()
  return startTask
}
