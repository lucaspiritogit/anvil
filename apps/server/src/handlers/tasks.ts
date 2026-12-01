import { resolveProjectlessTaskDirectory, resolveWorkspaceExecution } from '../agents/workspace-execution'
import { promptWithFileReferences, validateTaskFileReferences } from '../task-file-references'
import { validateTaskImages } from '../task-images'
import type { HandlerRegistry } from '../handler-registry'
import { randomUUID } from 'node:crypto'
import { getAgent } from '../agents/registry'
import { registerTaskStarts } from '../tasks/start'
import type { TaskMemory } from '../memory/task-memory'
import type { TaskContext } from '../tasks/context'
import type { TaskEvents } from '../tasks/events'
import type { TaskExecution } from '../tasks/task-execution'
import { withTaskOperation, cancelTaskOperation, taskOperationKind } from '../tasks/operations'
import { TaskIssues } from '../tasks/task-issues'
import { titleFor } from '../tasks/task-title'
import type { Task, TaskDiff, TaskIssueSnapshot, TaskEvent, TaskEventsPage } from '@anvil/protocol/types'
import { requireProjectCheckoutAvailable, usesManagedWorktree } from '../tasks/checkout'

interface TaskHandlerDependencies extends TaskContext, TaskEvents, TaskExecution {
  promptWithProjectMemory: TaskMemory['promptWithProjectMemory']
}

export function registerTaskResultNoticeHandlers(ipc: HandlerRegistry, store: TaskContext['store']): void {
  const requireActiveWorkspace = (workspaceId: string): void => {
    if (workspaceId !== store.getActiveWorkspace().id) throw new Error('Workspace changed. Retry.')
  }
  ipc.handle('task-result-notices:list', ({ workspaceId, projectId }) => {
    requireActiveWorkspace(workspaceId)
    if (projectId !== undefined) {
      if (!store.getProjects(workspaceId).some((project) => project.id === projectId)) throw new Error('Project not found')
      return store.getProjectTaskResultNotices(projectId, workspaceId)
    }
    return store.getTaskResultNotices(workspaceId)
  })
  ipc.handle('task-result-notices:seen', ({ workspaceId, noticeId }) => {
    requireActiveWorkspace(workspaceId)
    return store.markTaskResultNoticeSeen(noticeId, workspaceId)
  })
  ipc.handle('task-result-notices:dismiss', ({ workspaceId, noticeId }) => {
    requireActiveWorkspace(workspaceId)
    return store.dismissTaskResultNotice(noticeId, workspaceId)
  })
}

export function registerTaskHandlers(ipc: HandlerRegistry, {
  store, agentProcesses, gitDelivery, send, recordSystemEvent, forgetUsage,
  initializeTask, stopTask, deferTaskCleanup, skipTaskCleanup, finishTaskTurn, requireFinishedTask, promptWithProjectMemory
}: TaskHandlerDependencies): void {
  registerTaskResultNoticeHandlers(ipc, store)
  const startTask = registerTaskStarts({ store, agentProcesses, gitDelivery, send, recordSystemEvent, stopTask, promptWithProjectMemory })
  // Retry cleanup for tasks that settled before the app last closed.
  for (const task of store.getTasks()) {
    const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
    if (!usesManagedWorktree(task)) continue
    if (task.settledAt !== undefined && project && task.branchName) {
      void gitDelivery.releaseWorktree(project.path, task.id, task.branchName)
    } else if (task.settledAt !== undefined) void gitDelivery.releaseWorktree(task.id)
  }
  const settleDueTasks = (): void => {
    for (const task of store.settleDueTasks()) {
      const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
      if (usesManagedWorktree(task)) {
        if (project && task.branchName) void gitDelivery.releaseWorktree(project.path, task.id, task.branchName)
        else void gitDelivery.releaseWorktree(task.id)
      }
      send('task:updated', task)
    }
  }
  const settlementTimer = setInterval(settleDueTasks, 60_000)
  settlementTimer.unref()

  ipc.handle('tasks:compact', (taskId) => withTaskOperation(store, taskId, 'compact', async (check) => {
    const task = check()
    if (task.status === 'running' || task.settledAt !== undefined || task.deliveryStatus === 'finalizing') {
      throw new Error('Wait for the task to stop before compacting')
    }
    const agent = getAgent(task.agentId)
    if (!agent?.supportsCompaction || !task.sessionId) throw new Error('This task has no session that can be compacted')
    const state = store.getTaskExecution(taskId)
    await agentProcesses.compact({
      taskId, agent, workspace: resolveWorkspaceExecution(store, task.workspaceId),
      cwd: task.cwd, model: task.model, reasoningEffort: state?.reasoningEffort,
      issueId: state?.currentIssueId ?? undefined, resumeSessionId: task.sessionId, prompt: '',
      issueTracker: usesManagedWorktree(task),
      beforeDispatch: () => { check() }
    })
  }))

  ipc.handle('tasks:list', () => {
    settleDueTasks()
    return store.getTasks(store.getActiveWorkspace().id)
  })
  ipc.handle('tasks:settle', (taskId: string): Task => {
    requireFinishedTask(taskId)
    const task = store.settleTask(taskId)
    const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
    if (usesManagedWorktree(task)) {
      if (project && task.branchName) void gitDelivery.releaseWorktree(project.path, task.id, task.branchName)
      else void gitDelivery.releaseWorktree(task.id)
    }
    send('task:updated', task)
    return task
  })
  ipc.handle('tasks:delete', async (taskId: string): Promise<void> => {
    const task = store.getTask(taskId)
    if (task?.deliveryStatus === 'merge_conflict' || task?.mergeConflict) {
      throw new Error('Abort the paused merge before deleting this task')
    }
    if (taskOperationKind(store, taskId) === 'merge') throw new Error('Wait for the merge attempt to finish before deleting this task')
    cancelTaskOperation(store, taskId)
    const deletedTask = store.getTask(taskId)
    const project = deletedTask && store.getProjects(deletedTask.workspaceId).find((entry) => entry.id === deletedTask.projectId)
    // Release only this process's claim; the independent Anvil issue tracker records survive deletion.
    const running = agentProcesses.isRunning(taskId)
    if (running && project && deletedTask?.branchName && usesManagedWorktree(deletedTask)) deferTaskCleanup(taskId, project.path, deletedTask.branchName)
    else if (running && deletedTask && !usesManagedWorktree(deletedTask)) skipTaskCleanup(taskId)
    store.transaction(() => {
      stopTask(taskId, 'Anvil task deleted.')
      // Remove before cancellation so late callbacks cannot restore Anvil metadata.
      store.deleteTaskCascade(taskId)
    }, store.getTask(taskId)?.workspaceId)
    forgetUsage(taskId)
    send('task:deleted', taskId)
    if (running) agentProcesses.cancel(taskId)
    else if (deletedTask && usesManagedWorktree(deletedTask)) {
      if (project && deletedTask.branchName) void gitDelivery.releaseWorktree(project.path, taskId, deletedTask.branchName)
      else void gitDelivery.releaseWorktree(taskId)
    }
  })
  const issues = new TaskIssues(store)
  ipc.handle('tasks:issues', (taskId: string): TaskIssueSnapshot | null => {
    return issues.snapshot(taskId)
  })
  ipc.handle('tasks:events', (taskId: string): TaskEvent[] => store.readEvents(taskId))
  ipc.handle('tasks:events-page', (input): TaskEventsPage => store.readEventsPage(input))
  ipc.handle('tasks:diff', async (taskId: string): Promise<TaskDiff> => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    const project = store.getProjects(task?.workspaceId).find((item) => item.id === task.projectId)
    if (!project) throw new Error('Project not found')
    if (!usesManagedWorktree(task)) {
      if (!task.reviewPaths?.length) throw new Error('This task has no delivered code')
      const { patch, commits } = await gitDelivery.getWorkingTreeDiff(project.path, task.reviewPaths)
      return { patch, commits }
    }
    if (!task.baseCommit || !task.headCommit) throw new Error('This task has no delivered code')
    return gitDelivery.getDiff(project.path, task.baseCommit, task.headCommit)
  })

  ipc.handle('tasks:issue-diff', async (input): Promise<TaskDiff> => {
    const task = store.getTask(input.taskId)
    if (!task) throw new Error('Task not found')
    const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
    if (!project) throw new Error('Project not found')
    const source = issues.issueDiffSource(input.taskId, input.issueId)
    const issue = issues.list(input.taskId).find((entry) => entry.id === input.issueId)!
    if (issue.status !== 'complete') throw new Error('This sub-task has not finished yet')
    const diff = await gitDelivery.getIssueDiff(project.path, source)
    if (!diff) throw new Error('This sub-task has no recorded code changes yet')
    return diff
  })

  ipc.handle(
    'tasks:start',
    async (input) => {
      const workspaceId = store.getActiveWorkspace().id
      if (input.workspaceId !== undefined && input.workspaceId !== workspaceId) throw new Error('Workspace changed before task creation. Retry.')
      // Decode before task/Anvil issue tracker/worktree creation. Text-only calls keep their synchronous preparation.
      const images = input.images?.length ? await validateTaskImages(input.images) : undefined
      const project = store.getProjects(workspaceId).find((project) => project.id === input.projectId)
      if (input.projectId !== undefined && !project) throw new Error('Project not found')
      if (!project) {
        if (input.checkoutMode === 'worktree') throw new Error('Worktree tasks require a project')
        if (input.startBase !== undefined) throw new Error('Task start bases require a project')
        if (input.fileReferences?.length) throw new Error('File references require a project')
      }
      if (input.designId !== undefined) {
        if (project || input.checkoutMode === 'worktree') throw new Error('Design tasks run in their design directory')
        if (!store.getDesigns(workspaceId).some((design) => design.id === input.designId)) throw new Error('Design not found')
      }

      if (project && input.fileReferences?.length) {
        await validateTaskFileReferences(project.path, input.fileReferences)
        if (!store.getProjects(workspaceId).some((item) => item.id === project.id && item.path === project.path)) throw new Error('Project changed')
      }
      const taskPrompt = project ? promptWithFileReferences(input.prompt, project.path, input.fileReferences ?? []) : input.prompt
      const agent = getAgent(input.agentId)
      if (!agent) throw new Error(`Unknown agent: ${input.agentId}`)

      if (images?.length && !['acp', 'codex-app-server', 'claude-code'].includes(agent.executionProtocol ?? '')) {
        throw new Error(`${agent.label} does not support image attachments. Choose an agent with an image-capable model.`)
      }
      const model = input.model || agent.defaultModel
      const checkoutMode = input.checkoutMode ?? (project ? 'worktree' : 'local')
      if (checkoutMode === 'local' && input.startBase !== undefined) throw new Error('Local checkout tasks cannot choose a worktree start base')
      const taskId = randomUUID()
      const cwd = project?.path ?? resolveProjectlessTaskDirectory(store, { id: taskId, workspaceId, designId: input.designId })
      const task: Task = {
        id: taskId,
        checkoutMode,
        ...(input.startBase === undefined ? {} : { startBase: input.startBase }),
        workspaceId,
        ...(project ? { projectId: project.id } : {}),
        ...(input.designId === undefined ? {} : { designId: input.designId }),
        agentId: agent.id,
        agentLabel: agent.label,
        model,
        ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
        prompt: taskPrompt,
        title: titleFor(input.prompt),
        titlePending: true,
        cwd,
        status: 'running',
        startedAt: Date.now(),
        exitCode: null,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        costUsd: null,
        deliveryStatus: 'preparing',
        filesChanged: 0,
        additions: 0,
        deletions: 0
      }
      requireProjectCheckoutAvailable(store, task)
      store.addTask(task)
      try {
        if (images?.length) store.taskImages.save(task.id, images)
        initializeTask(task.id, cwd, { reasoningEffort: input.reasoningEffort, ...(images?.length ? { hasImages: true } : {}) })
      } catch (error) {
        store.taskImages.remove(task.id)
        const message = error instanceof Error ? error.message : String(error)
        const failed = store.updateTask(task.id, {
          status: 'pending', endedAt: Date.now(), error: message,
          deliveryStatus: 'failed', deliveryError: message
        })!
        recordSystemEvent(task.id, `Could not start task: ${message}`, 'delivery', 'error')
        stopTask(task.id, message)
        send('task:updated', failed)
        return failed
      }
      // Creation is acknowledged independently of memory lookup and checkout.
      // Every client must see preparing tasks.
      send('task:updated', task)
      void startTask(task.id).catch((error) => console.warn('Could not start created task:', error))
      return task
    }
  )

  ipc.handle('tasks:cancel', (taskId: string) => {
    const operation = taskOperationKind(store, taskId)
    const cancelledOperation = cancelTaskOperation(store, taskId)
    if (operation === 'merge-repair') {
      return agentProcesses.isRunning(taskId) ? agentProcesses.cancel(taskId) : cancelledOperation
    }
    if (agentProcesses.isRunning(taskId)) {
      store.taskImages.remove(taskId)
      recordSystemEvent(taskId, 'Stop requested by user.')
      return agentProcesses.cancel(taskId)
    }
    // Cancellation must also cover the gap between sequential agent processes.
    const state = store.getTaskExecution(taskId)
    if (!state || state.phase === 'complete' || store.getTask(taskId)?.status !== 'running') return cancelledOperation
    store.taskImages.remove(taskId)
    recordSystemEvent(taskId, 'Stop requested by user.')
    void finishTaskTurn({ taskId, code: null, cancelled: true })
    return true
  })
}
