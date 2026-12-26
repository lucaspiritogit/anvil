import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { factoryPipeline } from '../tasks/factory-pipeline'
import { captureCheckpoint, removeCheckpointRef, restoreFiles } from '../tasks/checkpoints'
import { activeAssignment, prepareFactory, validateRouting } from '../tasks/factory-run'
import { resolveTaskFactory } from '../factories'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { isTaskShipped } from '@anvil/protocol/task-settlement'
import { resolveProjectlessTaskDirectory, resolveTaskWorkspace } from '../agents/workspace-execution'
import { promptWithFileReferences, validateTaskFileReferences } from '../task-file-references'
import { validateTaskImages } from '../task-images'
import { validateImageHeaders } from '@anvil/protocol/image-headers'
import { parseTaskAttachments } from '@anvil/protocol/task-attachments'
import { TASK_IMAGE_FORMATS } from '@anvil/protocol/task-images'
import type { HandlerRegistry } from '../handler-registry'
import { randomUUID } from 'node:crypto'
import { getAgent } from '../agents/registry'
import { registerTaskStarts } from '../tasks/start'
import { resolveBranch } from '../tasks/handoff'
import type { TaskContext } from '../tasks/context'
import type { Project } from '@anvil/protocol/types'
import type { TaskEvents } from '../tasks/events'
import type { TaskExecution } from '../tasks/task-execution'
import { withTaskOperation, cancelTaskOperation, taskOperationActive, taskOperationKind } from '../tasks/operations'
import { TaskIssues } from '../tasks/task-issues'
import { titleFor } from '../tasks/task-title'
import { validateCrewStart, type CrewEngine } from '../orchestration/engine'
import { TaskMediaTokens } from '../task-media-storage'
import { TASK_IMAGE_LIMITS, type Task, type TaskDiff, type TaskFileAttachment, type TaskImageAttachment, type TaskIssueSnapshot, type TaskEvent, type TaskEventsPage, type TaskMediaEntry, type TaskMediaToken } from '@anvil/protocol/types'
import { existsSync } from 'node:fs'
import { cleanWorktree, cleanupDue } from './worktree-manager'
import { applyWorkflow } from './workflows'
import { requireProjectCheckoutAvailable, usesManagedWorktree, usesProjectCheckout } from '../tasks/checkout'

function extractVisionImages(attachments: readonly TaskFileAttachment[]): TaskImageAttachment[] {
  const images: TaskImageAttachment[] = []
  for (const attachment of attachments) {
    if (!Object.hasOwn(TASK_IMAGE_FORMATS, attachment.mimeType) || !attachment.bytes.byteLength) continue
    try {
      validateImageHeaders(attachment.bytes, {
        mimeType: attachment.mimeType as TaskImageAttachment['mimeType'],
        pixels: TASK_IMAGE_LIMITS.pixels
      })
      images.push({
        filename: attachment.filename,
        mimeType: attachment.mimeType as TaskImageAttachment['mimeType'],
        bytes: new Uint8Array(attachment.bytes)
      })
    } catch {
      continue
    }
  }
  return images
}

interface TaskHandlerDependencies extends TaskContext, TaskEvents, TaskExecution {
  crews?: Pick<CrewEngine, 'start' | 'cancel' | 'isCrewTask'>
  mediaTokens?: TaskMediaTokens
}

const VIEWER_MISSED_TICKS = 3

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
  initializeTask, stopTask, deferTaskCleanup, skipTaskCleanup, finishTaskTurn, requireFinishedTask, crews, mediaTokens = new TaskMediaTokens()
}: TaskHandlerDependencies): void {
  registerTaskResultNoticeHandlers(ipc, store)
  const checkpointTask = (id: string): Task => {
    const task = store.getTask(id)
    if (!task || task.workspaceId !== store.getActiveWorkspace().id) throw Error('Task not found')
    return task
  }
  const requireIdle = (task: Task) => {
    if (task.settledAt !== undefined || task.mergeConflict || task.status === 'running' || agentProcesses.isTaskActive(task.id) ||
      task.checks?.status === 'running' || task.status === 'pending' && !task.factoryRun?.waitingFor) {
      throw Error('Wait for the task to stop and resolve any conflicts before changing checkpoints.')
    }
  }
  ipc.handle('tasks:handoff', taskId => store.getConversationState(checkpointTask(taskId).id).handoff ?? null)
  ipc.handle('tasks:checkpoints', taskId => store.listCheckpoints(checkpointTask(taskId).id))
  ipc.handle('tasks:checkpoint', taskId => withTaskOperation(store, taskId, 'checkpoint', async check => {
    const task = checkpointTask(taskId)
    requireIdle(task)
    const saved = await captureCheckpoint({ store, gitDelivery }, task, 'Manual')
    check()
    return saved
  }))
  ipc.handle('tasks:restore', ({ taskId, checkpointId, mode }) => withTaskOperation(store, taskId, 'checkpoint', async check => {
    const task = checkpointTask(taskId)
    requireIdle(task)
    const target = store.listCheckpoints(taskId).find(item => item.id === checkpointId)
    if (!target) throw Error('Checkpoint not found')
    if (mode !== 'conversation' && !target.commit) throw Error('This checkpoint has no file snapshot.')
    const backup = await captureCheckpoint({ store, gitDelivery }, task, 'Before restore')
    requireIdle(check())
    if (mode !== 'conversation' && !backup.commit) throw Error('Could not back up the isolated worktree. No files were changed.')
    const files = mode === 'conversation' ? task : await restoreFiles({ store, gitDelivery }, task, target, () => {
      const current = check()
      requireIdle(current)
      return current
    })
    const restored = mode === 'files' ? files : store.restoreConversation(taskId, checkpointId)
    send('task:updated', restored)
    send('task:rewound', { taskId })
    return restored
  }))
  const startTask = registerTaskStarts({ store, agentProcesses, gitDelivery, send, recordSystemEvent, stopTask })
  // Retry cleanup for tasks that settled before the app last closed.
  for (const task of store.getTasks()) {
    const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
    if (!usesManagedWorktree(task) || project?.worktreeProfile) continue
    if (task.settledAt !== undefined && project && task.branchName) {
      void gitDelivery.releaseWorktree(project.path, task.id, task.branchName)
    } else if (task.settledAt !== undefined) void gitDelivery.releaseWorktree(task.id)
  }
  const dropCrewSnapshots = (task: Task, project: Project | undefined): void => {
    if (project && task.crewPattern && usesProjectCheckout(task)) void gitDelivery.dropCheckoutSnapshots(project.path, task.id)
  }
  const viewers = new Map<string, { taskId: string; missed: number }>()
  const touchTask = (taskId: string): void => {
    const task = store.touchShippedTask(taskId)
    if (task) send('task:updated', task)
  }
  const settleDueTasks = (): void => {
    const viewed = new Set([...viewers.values()].map((viewer) => viewer.taskId))
    const keep = (task: Task): boolean => viewed.has(task.id) || taskOperationActive(store, task.id) || Boolean(task.promptQueue?.length)
    for (const task of store.settleDueTasks(Date.now(), keep)) {
      const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
      dropCrewSnapshots(task, project)
      if (usesManagedWorktree(task) && !project?.worktreeProfile) {
        if (project && task.branchName) void gitDelivery.releaseWorktree(project.path, task.id, task.branchName)
        else void gitDelivery.releaseWorktree(task.id)
      }
      send('task:updated', task)
    }
  }
  const settlementTimer = setInterval(() => {
    for (const [key, viewer] of viewers) if (++viewer.missed > VIEWER_MISSED_TICKS) viewers.delete(key)
    settleDueTasks()
    for (const workspace of store.getOpenedWorkspaces()) {
      const profiles = store.getProjects(workspace.id).filter(project => project.worktreeProfile && project.worktreeProfile.cleanup !== 'manual')
      if (!profiles.length) continue
      for (const task of store.getTasks(workspace.id)) {
        const project = profiles.find(item => item.id === task.projectId)
        if (!project || !task.branchName || !usesManagedWorktree(task) || !cleanupDue(project, task, Date.now())) continue
        if (!existsSync(gitDelivery.taskWorktreePath(task.id))) continue
        void cleanWorktree({ store, gitDelivery, agentProcesses }, project, workspace.id, { taskId: task.id, branch: task.branchName })
          .catch(() => {})
      }
    }
  }, 60_000)
  settlementTimer.unref()

  ipc.handle('tasks:compact', (taskId) => withTaskOperation(store, taskId, 'compact', async (check) => {
    const task = check()
    if (task.status === 'running' || task.settledAt !== undefined || task.deliveryStatus === 'finalizing') {
      throw new Error('Wait for the task to stop before compacting')
    }
    const agent = getAgent(task.agentId)
    if (!agent || !agentCapabilities(agent).compaction || !task.sessionId) throw new Error('This task has no session that can be compacted')
    const state = store.getTaskExecution(taskId)
    await agentProcesses.compact({
      taskId, agent, workspace: resolveTaskWorkspace(store, taskId),
      cwd: task.cwd, model: task.model, reasoningEffort: state?.reasoningEffort,
      issueId: state?.currentIssueId ?? undefined, resumeSessionId: task.sessionId, prompt: '',
      issueTracker: usesManagedWorktree(task) && !task.factoryRun, readOnly: task.origin?.kind === 'side',
      beforeDispatch: () => { check() }
    })
  }))

  ipc.handle('tasks:list', () => {
    settleDueTasks()
    return store.getTasks(store.getActiveWorkspace().id)
  })
  ipc.handle('tasks:triage', ({ taskId, read, snoozedUntil, activityAt }): Task => {
    const task = store.getTask(taskId)
    if (!task || task.workspaceId !== store.getActiveWorkspace().id) throw new Error('Task not found')
    if ((task.endedAt ?? task.startedAt) !== activityAt) return task
    const triage = { ...task.triage }
    if (read !== undefined) triage.seenAt = read ? activityAt : 0
    if (snoozedUntil !== undefined) {
      if (snoozedUntil > Date.now()) triage.snoozedUntil = snoozedUntil
      else delete triage.snoozedUntil
    }
    const updated = store.updateTask(taskId, { triage, ...(read && isTaskShipped(task) ? { interactedAt: Date.now() } : {}) })!
    send('task:updated', updated)
    return updated
  })
  ipc.handle('tasks:settle', (taskId: string): Task => {
    requireFinishedTask(taskId)
    const task = store.settleTask(taskId)
    const project = store.getProjects(task.workspaceId).find((entry) => entry.id === task.projectId)
    if (usesManagedWorktree(task) && !project?.worktreeProfile) {
      if (project && task.branchName) void gitDelivery.releaseWorktree(project.path, task.id, task.branchName)
      else void gitDelivery.releaseWorktree(task.id)
    }
    dropCrewSnapshots(task, project)
    send('task:updated', task)
    return task
  })
  ipc.handle('tasks:dismissQuestion', ({ taskId, questionId }): Task => {
    const task = store.getTask(taskId)
    const question = task?.sessionQuestions?.find((entry) => entry.id === questionId)
    if (!task || !question) throw new Error('Question not found')
    if (question.closedAt !== undefined) return task
    const updated = store.updateTask(taskId, {
      sessionQuestions: task.sessionQuestions!.map((entry) => entry.id === questionId ? { ...entry, closedAt: Date.now() } : entry)
    })!
    send('task:updated', updated)
    return updated
  })
  ipc.handle('tasks:updateSessionNotes', ({ taskId, previousNotes, notes }): Task => {
    const task = store.getTask(taskId)
    if (!task || task.workspaceId !== store.getActiveWorkspace().id || task.kind !== 'session') throw new Error('Session not found')
    if (task.settledAt !== undefined) throw new Error('Unarchive this session to edit memory')
    if (task.status === 'running' || taskOperationKind(store, taskId)) throw new Error('Wait for the session to finish its turn')
    if ((task.sessionNotes ?? '') !== previousNotes) throw new Error('Session memory changed. Review the latest version before saving.')
    const updated = store.updateTask(taskId, { sessionNotes: notes.trim() })!
    send('task:updated', updated)
    return updated
  })
  ipc.handle('tasks:unarchive', (taskId: string): Task => {
    const task = store.unarchiveTask(taskId)
    send('task:updated', task)
    return task
  })
  ipc.handle('tasks:viewing', ({ clientId, taskId, open }): void => {
    const key = `${clientId}:${taskId}`
    if (open && store.getTask(taskId)) viewers.set(key, { taskId, missed: 0 })
    else viewers.delete(key)
    touchTask(taskId)
  })
  ipc.handle('tasks:delete', async (taskId: string): Promise<void> => {
    const task = store.getTask(taskId)
    if (task?.deliveryStatus === 'merge_conflict' || task?.mergeConflict) {
      throw new Error('Abort the paused merge before deleting this task')
    }
    if (taskOperationKind(store, taskId) === 'checkpoint') throw Error('Wait for checkpoint changes to finish before deleting this task')
    if (taskOperationKind(store, taskId) === 'merge') throw new Error('Wait for the merge attempt to finish before deleting this task')
    cancelTaskOperation(store, taskId)
    const deletedTask = store.getTask(taskId)
    const project = deletedTask && store.getProjects(deletedTask.workspaceId).find((entry) => entry.id === deletedTask.projectId)
    // Release only this process's claim; the independent Anvil issue tracker records survive deletion.
    if (crews?.isCrewTask(taskId)) agentProcesses.cancel(taskId)
    const running = agentProcesses.isRunning(taskId)
    if (running && project && deletedTask?.branchName && usesManagedWorktree(deletedTask)) deferTaskCleanup(taskId, project.path, deletedTask.branchName)
    else if (running && deletedTask && !usesManagedWorktree(deletedTask)) skipTaskCleanup(taskId)
    store.transaction(() => {
      stopTask(taskId, 'Anvil task deleted.')
      // Remove before cancellation so late callbacks cannot restore Anvil metadata.
      store.deleteTaskCascade(taskId)
    }, store.getTask(taskId)?.workspaceId)
    forgetUsage(taskId)
    mediaTokens.revoke(taskId)
    send('task:deleted', taskId)
    if (deletedTask) dropCrewSnapshots(deletedTask, project || undefined)
    if (deletedTask && project && usesManagedWorktree(deletedTask) && typeof gitDelivery.withRepoLock === 'function') {
      void removeCheckpointRef({ store, gitDelivery }, project.path, deletedTask).catch(error => console.warn('Checkpoint cleanup failed', error))
    }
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
  ipc.handle('tasks:media-token', (taskId: string): TaskMediaToken => {
    if (!store.getTask(taskId)) throw new Error('Unknown task')
    return mediaTokens.issue(taskId)
  })
  ipc.handle('tasks:media', (taskId: string): TaskMediaEntry[] => store.readEventMedia(taskId))
  ipc.handle('tasks:events-page', (input): TaskEventsPage => store.readEventsPage(input))
  ipc.handle('tasks:usage-turns', (taskId: string) => store.getTurnUsage(taskId))
  ipc.handle('tasks:pipeline', (taskId: string) => {
    if (store.getTask(taskId)?.workspaceId !== store.getActiveWorkspace().id) throw Error('Task unavailable')
    const factory = store.getTaskExecution(taskId)?.factory
    return factory ? factoryPipeline(factory) : null
  })

  ipc.handle('tasks:review-file', ({ taskId, path, fingerprint, viewed, completedHead }) => {
    const task = store.getTask(taskId)
    if (!task || task.workspaceId !== store.getActiveWorkspace().id) throw new Error('Task not found')
    const files = new Map(Object.entries(task.reviewState?.files ?? {}))
    if (viewed) files.set(path, fingerprint)
    else if (files.get(path) === fingerprint) files.delete(path)
    const baseline = viewed && completedHead && completedHead === task.headCommit && usesManagedWorktree(task)
      ? completedHead : task.reviewState?.baseline
    const updated = store.updateTask(taskId, { reviewState: { files: Object.fromEntries(files), baseline } })
    if (updated) send('task:updated', updated)
  })

  ipc.handle('tasks:compare', async ({ taskId, from, checkpointId, toCheckpointId }): Promise<TaskDiff> => {
    const task = store.getTask(taskId)
    if (!task || task.workspaceId !== store.getActiveWorkspace().id) throw new Error('Task not found')
    const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
    if (!project || !usesManagedWorktree(task)) throw new Error('Comparison requires a task worktree')
    const checkpoints = store.listCheckpoints(taskId)
    const commit = (id: string | undefined) => checkpoints.find((point) => point.id === id)?.commit
    const head = toCheckpointId ? commit(toCheckpointId) : task.headCommit
    const base = from === 'base' && task.baseBranch
      ? (await gitDelivery.resolveWorktreeBase(project.path, task.baseBranch)).commit
      : from === 'baseline' ? task.reviewState?.baseline : commit(checkpointId)
    if (!head || !base) throw new Error('This comparison is no longer available. Choose another range.')
    return gitDelivery.getDiff(project.path, base, head)
  })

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
    async (request) => {
      const workspaceId = store.getActiveWorkspace().id
      if (request.workspaceId !== undefined && request.workspaceId !== workspaceId) throw new Error('Workspace changed before task creation. Retry.')
      const input = applyWorkflow(request)
      // Decode before task/Anvil issue tracker/worktree creation. Text-only calls keep their synchronous preparation.
      const explicitImages = input.images?.length ? await validateTaskImages(input.images) : undefined
      const attachments = input.attachments?.length ? parseTaskAttachments(input.attachments) : undefined
      const project = store.getProjects(workspaceId).find((project) => project.id === input.projectId)
      if (input.projectId !== undefined && !project) throw new Error('Project not found')
      const session = input.kind === 'session'
      const branch = resolveBranch(store, workspaceId, input)
      if (session && input.checkoutMode === 'worktree') throw new Error('Sessions run in the current checkout')
      if (session && input.crew) throw new Error('Sessions cannot run a crew')
      if (input.parentTaskId !== undefined && store.getTask(input.parentTaskId)?.workspaceId !== workspaceId) throw new Error('Parent task not found')
      validateRouting(session, input)
      if (input.factoryId && input.crew) throw Error('Choose either a crew or a factory')
      const parent = input.parentTaskId ? store.getTask(input.parentTaskId) : undefined
      if (parent?.origin?.kind === 'side') throw Error('Side chats cannot delegate. Start an independent task instead.')
      const delegated = !session && !input.crew && parent && isSessionTask(parent)
      const runTitle = session || delegated ? input.runTitle?.trim().replace(/\s+/g, ' ') : undefined
      const emptySession = session && Boolean(runTitle) && !input.prompt.trim() && !explicitImages?.length && !attachments?.length && !input.fileReferences?.length
      const document = input.factoryId !== undefined || delegated
        ? resolveTaskFactory(store, workspaceId, input.factoryId) ?? (input.dependsOn?.length ? resolveTaskFactory(store, workspaceId, 'builder') : undefined)
        : undefined
      if (!project) {
        if (input.checkoutMode === 'worktree') throw new Error('Worktree tasks require a project')
        if (input.startBase !== undefined) throw new Error('Task start bases require a project')
        if (input.fileReferences?.length) throw new Error('File references require a project')
      }
      if (project && input.fileReferences?.length) {
        await validateTaskFileReferences(project.path, input.fileReferences)
        if (!store.getProjects(workspaceId).some((item) => item.id === project.id && item.path === project.path)) throw new Error('Project changed')
      }
      const taskPrompt = project ? promptWithFileReferences(input.prompt, project.path, input.fileReferences ?? []) : input.prompt
      if (input.crew) {
        if (!crews) throw new Error('Crews are not available')
        if (!project) throw new Error('Crews need a project')
        validateCrewStart(input.crew)
      }
      const requested = getAgent(input.agentId)
      if (!requested) throw new Error(`Unknown agent: ${input.agentId}`)
      const fallback = {
        agentId: requested.id, agentLabel: requested.label, model: input.model || requested.defaultModel,
        reasoningEffort: input.reasoningEffort
      }
      const factory = !session && document ? prepareFactory(document, fallback) : undefined
      if (input.dependsOn?.length) {
        if (!delegated || !factory || !project || input.checkoutMode === 'local' || input.startBase) {
          throw Error('Dependencies require a session factory with a managed worktree and automatic base')
        }
        for (const id of input.dependsOn) {
          const upstream = store.getTask(id)
          if (!upstream || upstream.parentTaskId !== parent.id || upstream.workspaceId !== workspaceId || upstream.checkoutMode !== 'worktree') {
            throw Error('Choose a prerequisite from this session')
          }
        }
        factory.run.dependsOn = [...new Set(input.dependsOn)]
      }
      if (factory) {
        if (delegated && project) factory.run.projectName = project.name
        if (delegated && input.factoryId && input.routingReason) {
          factory.run.routingSource = 'auto'
          factory.run.routingReason = input.routingReason.trim().replace(/\s+/g, ' ')
        } else {
          factory.run.routingSource = input.factoryId ? 'manual' : 'default'
        }
      }
      const assignment = activeAssignment(factory) ?? fallback
      const agent = getAgent(assignment.agentId)!

      const supportsInlineImages = agentCapabilities(agent).imageInput
      if (explicitImages?.length && !supportsInlineImages) {
        throw new Error(`${agent.label} does not support image attachments. Choose an agent with an image-capable model.`)
      }
      const images = [
        ...(explicitImages ?? []),
        ...(attachments && supportsInlineImages ? extractVisionImages(attachments) : [])
      ]
      const checkoutMode = session ? 'local' : input.checkoutMode ?? (project ? 'worktree' : 'local')
      if (agentCapabilities(agent).localTasksOnly && (session || checkoutMode !== 'local' || factory || input.crew)) {
        throw new Error(`${agent.label} supports local text tasks only. Choose a provider with Anvil tools for this run.`)
      }
      if (checkoutMode === 'local' && input.startBase !== undefined) throw new Error('Local checkout tasks cannot choose a worktree start base')
      const taskId = randomUUID()
      const startBase = input.startBase ?? (checkoutMode === 'worktree' && !input.dependsOn?.length && !input.branchOf ? project?.worktreeProfile?.base : undefined)
      const cwd = project?.path ?? resolveProjectlessTaskDirectory(store, { id: taskId, workspaceId })
      const task: Task = {
        id: taskId,
        ...(branch ? { origin: branch.origin } : {}),
        checkoutMode,
        ...(factory ? { factoryRun: factory.run } : {}),
        ...(session ? { kind: 'session' as const } : {}),
        ...(input.parentTaskId === undefined ? {} : { parentTaskId: input.parentTaskId }),
        ...(input.expectedFiles?.length ? { expectedFiles: [...new Set(input.expectedFiles)] } : {}),
        ...(startBase === undefined ? {} : { startBase }),
        workspaceId,
        ...(project ? { projectId: project.id } : {}),
        ...(input.crew ? { crewPattern: input.crew.pattern === 'auto' ? 'single' as const : input.crew.pattern } : {}),
        ...assignment,
        prompt: taskPrompt,
        title: runTitle || (session ? 'New session' : titleFor(input.prompt)),
        ...(!session && !runTitle ? { titlePending: true } : {}),
        cwd,
        status: emptySession ? 'succeeded' : 'running',
        startedAt: Date.now(),
        ...(emptySession ? { endedAt: Date.now() } : {}),
        exitCode: null,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
        costUsd: null,
        deliveryStatus: emptySession ? 'unavailable' : 'preparing',
        filesChanged: 0,
        additions: 0,
        deletions: 0
      }
      requireProjectCheckoutAvailable(store, task)
      store.addTask(task)
      try {
        if (images.length) store.taskImages.save(task.id, images)
        if (attachments?.length) store.taskAttachments.save(task.id, attachments)
        if (input.crew && crews) {
          crews.start(task, input.crew, input.prompt)
          send('task:updated', task)
          return task
        }
        if (session || branch) store.saveConversationState(task.id, {
          routing: session ? { sessionMode: branch?.origin.kind === 'side' ? 'chat' : input.sessionMode ?? 'auto', factoryId: input.factoryId } : undefined,
          handoff: branch?.handoff
        })
        const execution = initializeTask(task.id, cwd, {
          ...(factory ? { factory } : {}),
          reasoningEffort: assignment.reasoningEffort,
          ...(images.length ? { hasImages: true } : {}),
          ...(attachments?.length ? { hasAttachments: true } : {})
        })
        if (emptySession) {
          store.saveTaskExecution({ ...execution, phase: 'complete' })
          return task
        }
      } catch (error) {
        store.taskImages.remove(task.id)
        store.taskAttachments.remove(task.id)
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
      // Creation is acknowledged independently of checkout.
      // Every client must see preparing tasks.
      send('task:updated', task)
      void startTask(task.id).catch((error) => console.warn('Could not start created task:', error))
      return task
    }
  )

  ipc.handle('tasks:finish-waiting', (taskId: string): void => {
    if (!agentProcesses.finishWaiting(taskId)) throw new Error('This task is no longer waiting for a background job.')
    recordSystemEvent(taskId, 'Background job stopped by user.')
  })
  ipc.handle('tasks:cancel', (taskId: string) => {
    if (crews?.isCrewTask(taskId)) return crews.cancel(taskId)
    const operation = taskOperationKind(store, taskId)
    const cancelledOperation = cancelTaskOperation(store, taskId)
    if (operation === 'merge-repair') {
      return agentProcesses.isRunning(taskId) ? agentProcesses.cancel(taskId) : cancelledOperation
    }
    if (agentProcesses.isRunning(taskId)) {
      store.taskImages.remove(taskId)
      store.taskAttachments.remove(taskId)
      recordSystemEvent(taskId, 'Stop requested by user.')
      return agentProcesses.cancel(taskId)
    }
    // Cancellation must also cover the gap between sequential agent processes.
    const state = store.getTaskExecution(taskId)
    if (!state || state.phase === 'complete' || store.getTask(taskId)?.status !== 'running') return cancelledOperation
    store.taskImages.remove(taskId)
    store.taskAttachments.remove(taskId)
    recordSystemEvent(taskId, 'Stop requested by user.')
    void finishTaskTurn({ taskId, code: null, cancelled: true })
    return true
  })
}
