import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { requireBudget } from '../tasks/budget'
import { captureCheckpoint } from '../tasks/checkpoints'
import { taskDependencies } from '@anvil/protocol/task-dependencies'
import { checkShipDependencies, dependencyBase, previewSquashGroup, rebaseWorktree, sharedContext, shipOrder } from '../tasks/dependencies'
import type { HandlerRegistry } from '../handler-registry'
import { randomUUID } from 'node:crypto'
import { getAgent } from '../agents/registry'
import { commitMessageFromShipReply, draftCommitMessage, draftCommitMessageOrTitle } from '../agents/commit-message-draft'
import { resolveTaskWorkspace } from '../agents/workspace-execution'
import { withTaskOperation } from '../tasks/operations'
import { resumeTaskTurn } from '../tasks/resume'
import { mergeConflictRepairPrompt, reviewPrompt, shipInstructions, shipPrompt, type ShipPull } from '../agents/task-prompts'
import type { RecordSystemEvent, TaskContext } from '../tasks/context'
import type { TaskExecution } from '../tasks/task-execution'
import type { BranchSyncStatus, Project, Task, TaskDiff, TaskMergeAndPushPreview, TaskMergeConflict, TaskMergeConflictSnapshot, TaskMergePreview, TaskPushPreview } from '@anvil/protocol/types'
import type { MergeConflictResult } from '../git/types'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { shipTargetBranch } from '../tasks/ship-target'

export type ShipTask = (taskId: string, options?: { push?: boolean; message?: string }) => Promise<Task>

const SESSION_COMMIT_MESSAGE_TIMEOUT_MS = 120_000
const SESSION_SHIP_PULL_TIMEOUT_MS = 600_000

const subjectLine = (message: string): string => message.trim().split(/\r?\n/, 1)[0]

interface ReviewHandlerDependencies extends TaskContext {
  recordSystemEvent: RecordSystemEvent
  requireFinishedTask: TaskExecution['requireFinishedTask']
  runSessionTurn: TaskExecution['runSessionTurn']
}

export function registerReviewHandlers(ipc: HandlerRegistry, {
  store, agentProcesses, gitDelivery, send, recordSystemEvent, requireFinishedTask,
  runSessionTurn
}: ReviewHandlerDependencies): { shipTask: ShipTask; resumeMergeConflicts: () => void } {
  const shipOf = (conflict: TaskMergeConflict): { targetCommit: string; message: string } | undefined =>
    conflict.shipMessage ? { targetCommit: conflict.targetCommit, message: conflict.shipMessage } : undefined

  const shipQueues = new Map<string, Promise<void>>()

  const withProjectShip = async <T>(projectId: string, action: () => Promise<T>): Promise<T> => {
    const previous = shipQueues.get(projectId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    const queued = previous.then(() => current)
    shipQueues.set(projectId, queued)
    await previous
    try {
      return await action()
    } finally {
      release()
      if (shipQueues.get(projectId) === queued) shipQueues.delete(projectId)
    }
  }

  const at = (project: Project, path: string): Project => ({ ...project, path })

  const settleShipCheckout = async (taskId: string): Promise<void> => {
    if (store.getTask(taskId)?.deliveryStatus === 'merge_conflict') return
    await gitDelivery.releaseShipCheckout(taskId)
  }

  const reportFailure = async <T>(taskId: string, label: string, action: () => Promise<T>): Promise<T> => {
    try {
      return await action()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (store.getTask(taskId) && !/^(This task is already busy|A message is already being sent|Task not found|Task was deleted)/.test(message)) {
        recordSystemEvent(taskId, `${label}: ${message}`, 'delivery', 'error')
      }
      throw error
    }
  }

  const requireReviewableTask = (taskId: string) => {
    requireFinishedTask(taskId)
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    if (task.deliveryStatus !== 'reviewable') throw new Error('This task is not awaiting review')
    if (!task.branchName || !task.headCommit) throw new Error('This task has no finalized branch to merge')
    checkShipDependencies(task, id => store.getTask(id))
    const project = store.getProjects(task?.workspaceId).find((item) => item.id === task.projectId)
    if (!project) throw new Error('Project not found')
    return { task, project, branchName: task.branchName, headCommit: task.headCommit }
  }

  ipc.handle('tasks:check-integration', async ids => {
    const tasks = ids.map(id => {
      const task = store.getTask(id)
      if (!task || task.status !== 'succeeded' || task.deliveryStatus !== 'reviewable' || task.settledAt ||
          task.checks?.status !== 'passed' || (task.checks.headCommit && task.checks.headCommit !== task.headCommit)) {
        throw Error('Refresh the ship queue and run checks on the latest changes')
      }
      return task
    })
    const order = shipOrder(tasks, id => store.getTask(id))
    const groups = new Map<string, { path: string; commits: string[] }>()
    for (const task of order) {
      const project = store.getProjects(task.workspaceId).find(item => item.id === task.projectId)
      if (!project) throw Error('Project not found')
      if (isLocalTask(task)) {
        if (tasks.some(item => item.id !== task.id && item.projectId === task.projectId)) {
          throw Error('Ship local changes separately before combining branches in ' + project.name)
        }
        continue
      }
      if (!task.headCommit || !task.branchName) throw Error('Missing finalized branch for ' + task.title)
      const target = await shipTargetBranch(gitDelivery, project)
      const preview = await gitDelivery.getMergePreview(project.path, task.branchName, target)
      if (preview.sourceCommit !== task.headCommit) throw Error(task.title + ' changed after checks')
      const group = groups.get(project.id) ?? { path: project.path, commits: [preview.targetCommit] }
      if (group.commits[0] !== preview.targetCommit) throw Error('Ship target changed during integration check')
      group.commits.push(task.headCommit)
      groups.set(project.id, group)
    }
    for (const group of groups.values()) await previewSquashGroup(group.path, group.commits)
    return order.map(task => task.id)
  })

  ipc.handle('tasks:rebase-dependencies', taskId => withTaskOperation(store, taskId, 'branch', async check => {
    const task = check()
    const dependencies = taskDependencies(task, id => store.getTask(id))
    if (dependencies.reason) throw Error(dependencies.reason)
    if (task.status !== 'succeeded' || task.deliveryStatus !== 'reviewable' || task.settledAt || task.checks?.status === 'running' ||
        !task.branchName || !dependencies.stale.length || isLocalTask(task)) throw Error('Choose a finished task with changed prerequisites')
    const project = store.getProjects(task.workspaceId).find(item => item.id === task.projectId)
    if (!project) throw Error('Project not found')
    const base = await dependencyBase(project.path, dependencies.local)
    if (!base) throw Error('No prerequisite commits found')
    const checkout = await gitDelivery.checkoutBranch(project.path, task.id, task.branchName, task.baseBranch, check)
    const result = await rebaseWorktree(checkout.cwd, task, base.commit, check)
    const updated = store.transaction(() => {
      const state = store.getTaskExecution(task.id)
      if (!state?.factory) throw Error('Task no longer available')
      state.factory.run.dependencyHeads = dependencies.heads
      state.factory.sharedContext = sharedContext(store, task, dependencies.upstream)
      store.saveTaskExecution(state)
      return store.updateTask(task.id, {
        ...result, baseBranch: base.branch, checks: undefined, reviewedAt: undefined, deliveryError: undefined,
        deliveryStatus: result.filesChanged ? 'reviewable' : 'no_changes'
      })!
    }, task.workspaceId)
    recordSystemEvent(taskId, 'Rebased on ' + base.commit.slice(0, 8) + '. Review the updated diff and rerun checks.')
    send('task:updated', updated)
    return updated
  }))

  const requireApprovedTask = (taskId: string) => {
    requireFinishedTask(taskId)
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    if (task.deliveryStatus !== 'approved') throw new Error('Ship this task before pushing its target branch')
    if (!task.headCommit) throw new Error('This task has no finalized commit to push')
    const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
    if (!project) throw new Error('Project not found')
    return { task, project, headCommit: task.shippedCommit ?? task.headCommit, targetBranch: isLocalTask(task) ? undefined : task.shippedBranch }
  }

  const requireLocalTask = (taskId: string) => {
    requireFinishedTask(taskId)
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    if (!isLocalTask(task)) throw new Error('Only local checkout tasks can be committed directly')
    if (task.deliveryStatus !== 'reviewable') throw new Error('This task has nothing to ship')
    if (!task.reviewPaths?.length) throw new Error('This task has no delivered code')
    const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
    if (!project) throw new Error('Project not found')
    return { task, project }
  }

  const requireMergeConflictTask = (taskId: string, conflictId: string) => {
    requireFinishedTask(taskId)
    return requireMergeConflictState(taskId, conflictId)
  }

  const requireMergeConflictState = (taskId: string, conflictId: string) => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    const conflict = task.mergeConflict
    if (task.deliveryStatus !== 'merge_conflict' || !conflict || conflict.id !== conflictId) {
      throw new Error('The merge conflict session changed. Refresh the task before continuing.')
    }
    if (conflict.taskId !== task.id || conflict.workspaceId !== task.workspaceId || conflict.projectId !== task.projectId ||
      conflict.sourceBranch !== task.branchName || conflict.sourceCommit !== task.headCommit) {
      throw new Error('The paused merge has invalid task ownership metadata. Inspect the repository before continuing.')
    }
    if (conflict.requestedAction === 'merge_and_push' && (!conflict.pushPreview ||
      conflict.pushPreview.targetBranch !== conflict.targetBranch || conflict.pushPreview.targetCommit !== conflict.targetCommit)) {
      throw new Error('The paused Merge & Push operation has invalid push ownership metadata. Inspect the task before continuing.')
    }
    const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
    if (!project) throw new Error('Project not found')
    return { task, project, conflict }
  }

  const requireProjectDeliveryAvailable = async (project: Project, taskId: string): Promise<void> => {
    const owner = store.getTasks().find((task) => task.projectId === project.id &&
      (task.deliveryStatus === 'merge_conflict' || task.mergeConflict))
    if (!owner) return
    if (!owner.mergeConflict || owner.deliveryStatus !== 'merge_conflict') {
      throw new Error('The paused merge has invalid task ownership metadata. Inspect the repository before continuing.')
    }
    const conflict = owner.mergeConflict
    if (owner.workspaceId !== conflict.workspaceId || owner.projectId !== conflict.projectId || owner.id !== conflict.taskId) {
      throw new Error('The paused merge has invalid task ownership metadata. Inspect the repository before continuing.')
    }
    await gitDelivery.validateMergeConflict(conflict.repositoryRoot, conflict)
    throw new Error(owner.id === taskId
      ? 'This task has merge conflicts with the target branch.'
      : 'Another task owns a paused merge in this project. Resolve or abort it before delivering this task.')
  }

  const pauseMerge = (
    task: Task,
    preview: TaskMergePreview,
    result: MergeConflictResult,
    requestedAction: TaskMergeConflict['requestedAction'],
    pushPreview?: TaskPushPreview,
    shipMessage?: string
  ): Task => {
    if (task.projectId === undefined) throw new Error('Git delivery requires a project')
    const mergeConflict: TaskMergeConflict = {
      id: randomUUID(),
      taskId: task.id,
      workspaceId: task.workspaceId,
      projectId: task.projectId,
      repositoryRoot: result.repositoryRoot,
      sourceBranch: preview.sourceBranch,
      targetBranch: preview.targetBranch,
      sourceCommit: preview.sourceCommit,
      targetCommit: preview.targetCommit,
      mergeHeadCommit: result.mergeHeadCommit,
      conflictedFiles: result.conflictedFiles,
      requestedAction,
      ...(pushPreview ? { pushPreview } : {}),
      ...(shipMessage ? { shipMessage } : {}),
      createdAt: Date.now()
    }
    const conflicted = store.updateTask(task.id, {
      deliveryStatus: 'merge_conflict',
      mergeConflict,
      reviewedAt: undefined,
      deliveryError: undefined
    })
    if (!conflicted) throw new Error('Task was deleted')
    recordSystemEvent(task.id, `Merge paused: ${result.conflictedFiles.length} file${result.conflictedFiles.length === 1 ? '' : 's'} conflict with ${preview.targetBranch}.`)
    send('task:updated', conflicted)
    return conflicted
  }

  const finishMerge = async (
    task: Task,
    project: Project,
    mergedCommit: string,
    targetBranch: string,
    sourceCommit: string,
    requestedAction: TaskMergeConflict['requestedAction'],
    pushPreview: TaskPushPreview | undefined,
    mergeEvent: string,
    check: (expected?: Task) => Task,
    ship?: { targetCommit: string; message: string }
  ): Promise<Task> => {
    if (requestedAction === 'merge_and_push' && !pushPreview) {
      throw new Error('The paused Merge & Push operation has no push ownership metadata.')
    }
    const finalCommit = ship
      ? await gitDelivery.squashMergedCommit(project.path, { targetBranch, targetCommit: ship.targetCommit, mergedCommit }, ship.message, () => check())
      : mergedCommit
    let approved = store.updateTask(task.id, {
      deliveryStatus: 'approved',
      reviewedAt: Date.now(),
      mergeConflict: undefined,
      deliveryError: undefined,
      ...(ship ? { shippedCommit: finalCommit, shippedHead: sourceCommit, shippedBranch: targetBranch, pushedCommit: undefined } : {})
    })
    if (!approved) throw new Error('Task was deleted')
    recordSystemEvent(task.id, ship
      ? `Shipped to ${targetBranch} as ${finalCommit.slice(0, 8)}: ${subjectLine(ship.message)}`
      : mergeEvent)
    send('task:updated', approved)

    let pushError: unknown
    if (requestedAction === 'merge_and_push') {
      try {
        await gitDelivery.push(project.path, { ...pushPreview!, targetBranch, targetCommit: finalCommit }, ship ? finalCommit : sourceCommit, () => {
          check(approved)
          requireApprovedTask(task.id)
        })
        recordSystemEvent(task.id, `Pushed ${targetBranch} at ${finalCommit} to origin.`)
        approved = (ship ? store.updateTask(task.id, { pushedCommit: finalCommit }) : undefined) ?? approved
        send('task:updated', approved)
      } catch (error) {
        pushError = error
        recordSystemEvent(task.id, `The task was merged locally, but ${targetBranch} could not be pushed to origin: ${error instanceof Error ? error.message : String(error)}`, 'delivery', 'error')
      }
    }

    if (pushError) throw pushError
    return approved
  }

  const getReviewableMergePreview = async (taskId: string, checkoutPath?: string, targetBranch?: string): Promise<TaskMergePreview> => {
    const { project, branchName, headCommit } = requireReviewableTask(taskId)
    await requireProjectDeliveryAvailable(project, taskId)
    const preview = await gitDelivery.getMergePreview(checkoutPath ?? project.path, branchName, targetBranch)
    if (preview.sourceCommit !== headCommit) {
      throw new Error('The task branch changed after review. Refresh or restore its finalized commit before merging.')
    }
    return preview
  }

  ipc.handle('tasks:merge-preview', async (taskId: string): Promise<TaskMergePreview> => {
    return getReviewableMergePreview(taskId)
  })

  ipc.handle('tasks:approve', async (input): Promise<Task> => {
    const { taskId, preview } = input
    return withTaskOperation(store, taskId, 'merge', async (check) => {
      const { task, project, branchName, headCommit } = requireReviewableTask(taskId)
      await requireProjectDeliveryAvailable(project, taskId)
      if (preview.sourceCommit !== headCommit) throw new Error('The task branch changed after review. Refresh the merge details.')
      const guard = () => {
        check()
        requireReviewableTask(taskId)
      }
      await captureCheckpoint({ store, gitDelivery }, task, 'Before shipping')
      guard()
      const result = await gitDelivery.merge(project.path, branchName, preview, guard)
      guard()
      if (result.status === 'conflicted') return pauseMerge(task, preview, result, 'merge')
      return finishMerge(task, project, result.commit, preview.targetBranch, headCommit, 'merge', undefined,
        `Merged ${branchName} into ${preview.targetBranch} with git merge, bringing in ${preview.commitCount} commit${preview.commitCount === 1 ? '' : 's'}.`, check)
    })
  })

  ipc.handle('tasks:merge-and-push-preview', async (taskId: string): Promise<TaskMergeAndPushPreview> => {
    const { project } = requireReviewableTask(taskId)
    const mergePreview = await getReviewableMergePreview(taskId)
    const pushPreview = await gitDelivery.getPushPreview(project.path, mergePreview.targetBranch)
    if (pushPreview.targetCommit !== mergePreview.targetCommit) {
      throw new Error('The target branch changed while loading the delivery details. Refresh and try again.')
    }
    return {
      ...mergePreview,
      remote: pushPreview.remote,
      remoteTargetCommit: pushPreview.remoteTargetCommit,
      remoteUrlHash: pushPreview.remoteUrlHash
    }
  })

  ipc.handle('tasks:merge-and-push', async (input): Promise<Task> => {
    const { taskId, preview } = input
    return withTaskOperation(store, taskId, 'merge', async (check) => {
      const { task, project, branchName, headCommit } = requireReviewableTask(taskId)
      await requireProjectDeliveryAvailable(project, taskId)
      if (preview.sourceCommit !== headCommit) throw new Error('The task branch changed after review. Refresh the delivery details.')
      const reviewableGuard = () => {
        check()
        requireReviewableTask(taskId)
      }
      await captureCheckpoint({ store, gitDelivery }, task, 'Before shipping')
      reviewableGuard()
      const result = await gitDelivery.merge(project.path, branchName, preview, reviewableGuard)
      reviewableGuard()
      if (result.status === 'conflicted') {
        return pauseMerge(task, preview, result, 'merge_and_push', {
          targetBranch: preview.targetBranch,
          targetCommit: preview.targetCommit,
          remote: preview.remote,
          remoteTargetCommit: preview.remoteTargetCommit,
          remoteUrlHash: preview.remoteUrlHash
        })
      }
      return finishMerge(task, project, result.commit, preview.targetBranch, headCommit, 'merge_and_push', {
        targetBranch: preview.targetBranch,
        targetCommit: preview.targetCommit,
        remote: preview.remote,
        remoteTargetCommit: preview.remoteTargetCommit,
        remoteUrlHash: preview.remoteUrlHash
      }, `Merged ${branchName} into ${preview.targetBranch} with git merge, bringing in ${preview.commitCount} commit${preview.commitCount === 1 ? '' : 's'}.`, check)
    })
  })

  ipc.handle('tasks:merge-conflict', (input): Promise<TaskMergeConflictSnapshot> =>
    withTaskOperation(store, input.taskId, 'merge', async (check) => {
      const { conflict } = requireMergeConflictTask(input.taskId, input.conflictId)
      check()
      const snapshot = await gitDelivery.getMergeConflict(conflict.repositoryRoot, conflict)
      requireMergeConflictTask(input.taskId, input.conflictId)
      check()
      return snapshot
    }))

  ipc.handle('tasks:merge-conflict-save', (input): Promise<TaskMergeConflictSnapshot> =>
    withTaskOperation(store, input.taskId, 'merge', async (check) => {
      const { conflict } = requireMergeConflictTask(input.taskId, input.conflictId)
      const guard = () => {
        check()
        requireMergeConflictTask(input.taskId, input.conflictId)
      }
      const snapshot = await gitDelivery.saveMergeConflictFile(
        conflict.repositoryRoot, conflict, input.path, input.contents, input.expectedContentsHash, guard
      )
      guard()
      return snapshot
    }))

  ipc.handle('tasks:merge-conflict-complete', (input): Promise<Task> =>
    withTaskOperation(store, input.taskId, 'merge', async (check) => {
      const { task, project, conflict } = requireMergeConflictTask(input.taskId, input.conflictId)
      const guard = () => {
        check()
        requireMergeConflictTask(input.taskId, input.conflictId)
      }
      try {
        const mergedCommit = await gitDelivery.completeMergeConflict(conflict.repositoryRoot, conflict, guard)
        guard()
        return await finishMerge(task, at(project, conflict.repositoryRoot), mergedCommit, conflict.targetBranch, conflict.sourceCommit,
          conflict.requestedAction, conflict.pushPreview,
          `Completed the paused merge of ${conflict.sourceBranch} into ${conflict.targetBranch} at ${mergedCommit}.`, check, shipOf(conflict))
      } finally {
        await settleShipCheckout(task.id)
      }
    }))

  const repairMergeConflictWithAgent = (taskId: string, conflictId: string, auto = false): Promise<Task> =>
    withTaskOperation(store, taskId, 'merge-repair', async (check) => {
      const { task, project, conflict } = requireMergeConflictTask(taskId, conflictId)
      const guard = () => {
        check()
        requireMergeConflictState(taskId, conflictId)
      }
      const giveUp = async (reason: string): Promise<Task> => {
        try {
          await gitDelivery.abortMergeConflict(conflict.repositoryRoot, conflict, () => requireMergeConflictState(taskId, conflictId))
        } catch (error) {
          recordSystemEvent(task.id, `${reason} Could not abort the merge into ${conflict.targetBranch}: ${error instanceof Error ? error.message : String(error)}`, 'delivery', 'error')
          const latest = store.getTask(task.id)
          if (!latest) throw new Error('Task was deleted')
          send('task:updated', latest)
          return latest
        }
        const reviewable = store.updateTask(task.id, {
          deliveryStatus: 'reviewable',
          mergeConflict: undefined,
          reviewedAt: undefined,
          deliveryError: `${reason} The merge into ${conflict.targetBranch} was aborted, so ship again to retry.`
        })
        if (!reviewable) throw new Error('Task was deleted')
        recordSystemEvent(task.id, `${reason} Aborted the merge into ${conflict.targetBranch}. The task is ready to ship again.`, 'delivery', 'error')
        send('task:updated', reviewable)
        return reviewable
      }
      try {
        if (auto) {
          try {
            return await repairConflict(task, project, conflict, guard, check, true)
          } catch (error) {
            const latest = store.getTask(task.id)
            if (!latest || latest.deliveryStatus !== 'merge_conflict' || latest.mergeConflict?.id !== conflict.id) throw error
            return await giveUp(`Could not resolve the merge conflicts: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        return await repairConflict(task, project, conflict, guard, check, false)
      } finally {
        await settleShipCheckout(task.id)
      }
    })

  const repairConflict = async (
    task: Task, owner: Project, conflict: TaskMergeConflict, guard: () => void, check: (expected?: Task) => Task, auto: boolean
  ): Promise<Task> => {
    const project = at(owner, conflict.repositoryRoot)
    const snapshot = await gitDelivery.getMergeConflict(project.path, conflict)
    guard()
    const unresolvedFiles = snapshot.files.map((file) => file.path)
    if (!unresolvedFiles.length && !auto) throw new Error('No unresolved files remain. Complete the paused merge instead.')
    if (!unresolvedFiles.length) {
      const mergedCommit = await gitDelivery.completeMergeConflict(project.path, conflict, guard)
      guard()
      return finishMerge(task, project, mergedCommit, conflict.targetBranch, conflict.sourceCommit,
        conflict.requestedAction, conflict.pushPreview,
        `Completed the paused merge of ${conflict.sourceBranch} into ${conflict.targetBranch} at ${mergedCommit}.`, check, shipOf(conflict))
    }
    const prompt = mergeConflictRepairPrompt(conflict, unresolvedFiles)
    const agent = getAgent(task.agentId)
    recordSystemEvent(task.id, `Starting ${agent?.label ?? task.agentLabel} to repair ${unresolvedFiles.length} merge conflict${unresolvedFiles.length === 1 ? '' : 's'} in ${conflict.targetBranch}.`)
    send('task:updated', task)
    let exit
    try {
      exit = await runSessionTurn(task.id, { cwd: project.path, prompt, beforeDispatch: guard })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (auto) throw new Error(message === 'Task operation was cancelled' ? 'The agent was stopped before it started.' : `The agent could not start: ${message}`)
      if (message === 'Task operation was cancelled') {
        recordSystemEvent(task.id, `Agent merge repair was cancelled before starting. The merge into ${conflict.targetBranch} remains paused.`)
        const current = store.getTask(task.id)
        if (!current) throw new Error('Task was deleted')
        send('task:updated', current)
        return current
      }
      recordSystemEvent(task.id, `Could not start agent merge repair: ${message}`, 'delivery', 'error')
      const current = store.getTask(task.id)
      if (current) send('task:updated', current)
      throw error
    }
    const current = store.getTask(task.id)
    if (!current) throw new Error('Task was deleted')
    if (auto && exit.cancelled) throw new Error('The agent was stopped.')
    if (auto && exit.code !== 0) throw new Error(exit.error ?? 'The agent failed.')
    if (exit.cancelled) {
      recordSystemEvent(task.id, `Agent merge repair was cancelled. The merge into ${conflict.targetBranch} remains paused.`)
      send('task:updated', current)
      return current
    }
    if (exit.code !== 0) {
      recordSystemEvent(task.id, `Agent merge repair failed${exit.error ? `: ${exit.error}` : '.'} The merge into ${conflict.targetBranch} remains paused.`, 'delivery', 'error')
      send('task:updated', current)
      return current
    }
    try {
      guard()
      const mergedCommit = await gitDelivery.completeMergeConflict(project.path, conflict, guard)
      guard()
      return finishMerge(task, project, mergedCommit, conflict.targetBranch, conflict.sourceCommit,
        conflict.requestedAction, conflict.pushPreview,
        `Agent completed the paused merge of ${conflict.sourceBranch} into ${conflict.targetBranch} at ${mergedCommit}.`, check, shipOf(conflict))
    } catch (error) {
      const latest = store.getTask(task.id)
      const said = exit.result?.output?.trim()
      if (auto && said) throw new Error(`The agent left the merge unfinished and said:\n${said}`)
      if (auto || !latest || latest.deliveryStatus !== 'merge_conflict' || latest.mergeConflict?.id !== conflict.id) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (message === 'Task operation was cancelled') {
        recordSystemEvent(task.id, `Agent merge repair was cancelled. The merge into ${conflict.targetBranch} remains paused.`)
      } else {
        recordSystemEvent(task.id, `Agent merge repair is incomplete: ${message} The merge into ${conflict.targetBranch} remains paused.`, 'delivery', 'error')
      }
      send('task:updated', latest)
      return latest
    }
  }

  ipc.handle('tasks:merge-conflict-fix-agent', (input): Promise<Task> =>
    repairMergeConflictWithAgent(input.taskId, input.conflictId))

  ipc.handle('tasks:merge-conflict-abort', (input): Promise<Task> =>
    withTaskOperation(store, input.taskId, 'merge', async (check) => {
      const { task, conflict } = requireMergeConflictTask(input.taskId, input.conflictId)
      const guard = () => {
        check()
        requireMergeConflictTask(input.taskId, input.conflictId)
      }
      await gitDelivery.abortMergeConflict(conflict.repositoryRoot, conflict, guard)
      guard()
      const reviewable = store.updateTask(task.id, {
        deliveryStatus: 'reviewable',
        mergeConflict: undefined,
        reviewedAt: undefined,
        deliveryError: undefined
      })
      if (!reviewable) throw new Error('Task was deleted')
      await settleShipCheckout(task.id)
      recordSystemEvent(task.id, `Aborted the paused merge into ${conflict.targetBranch}. The task is ready to ship again.`)
      send('task:updated', reviewable)
      return reviewable
    }))

  ipc.handle('tasks:push-preview', async (taskId: string): Promise<TaskPushPreview> => {
    return reportFailure(taskId, 'Could not push', async () => {
      const { project, headCommit, targetBranch } = requireApprovedTask(taskId)
      return gitDelivery.getPushPreview(project.path, targetBranch, headCommit)
    })
  })

  ipc.handle('tasks:push', async (input): Promise<Task> => {
    const { taskId, preview } = input
    return reportFailure(taskId, `Could not push ${preview.targetBranch} to origin`, () => withTaskOperation(store, taskId, 'push', async (check) => {
      const { project, headCommit, targetBranch } = requireApprovedTask(taskId)
      if (targetBranch && preview.targetBranch !== targetBranch) {
        throw new Error(`This task was shipped to ${targetBranch}, not ${preview.targetBranch}. Refresh and try again.`)
      }
      await gitDelivery.push(project.path, preview, headCommit, () => {
        check()
        requireApprovedTask(taskId)
      })
      const task = store.updateTask(taskId, { pushedCommit: headCommit }) ?? requireApprovedTask(taskId).task
      recordSystemEvent(taskId, `Pushed ${preview.targetBranch} at ${preview.targetCommit} to origin.`)
      send('task:updated', task)
      return task
    }))
  })

  ipc.handle('tasks:draft-commit-message', async ({ taskId, message }): Promise<string> => {
    return withTaskOperation(store, taskId, 'draft', async (check) => {
      const current = store.getTask(taskId)
      if (!current) throw new Error('Task not found')
      requireBudget(store, current)
      let diff: TaskDiff
      let task: Task
      if (isLocalTask(current)) {
        const local = requireLocalTask(taskId)
        task = local.task
        diff = await gitDelivery.getWorkingTreeDiff(local.project.path, task.reviewPaths!)
      } else {
        const reviewable = requireReviewableTask(taskId)
        task = reviewable.task
        const base = task.baseCommit ?? (await gitDelivery.getMergePreview(reviewable.project.path, reviewable.branchName, await shipTargetBranch(gitDelivery, reviewable.project))).targetCommit
        diff = await gitDelivery.getDiff(reviewable.project.path, base, reviewable.headCommit)
      }
      check()
      const workspace = resolveTaskWorkspace(store, task.id)
      return await draftCommitMessage(agentProcesses, workspace, task, diff, message, store.getTaskExecution(taskId)?.reasoningEffort)
    })
  })

  const reconcileOverlappingLocalTasks = async (committed: Task, project: Project, headCommit: string): Promise<void> => {
    const committedPaths = new Set(committed.reviewPaths)
    const siblings = store.getTasks(committed.workspaceId).filter((task) => task.id !== committed.id &&
      task.projectId === committed.projectId && isLocalTask(task) &&
      task.deliveryStatus === 'reviewable' && task.reviewPaths?.some((path) => committedPaths.has(path)))
    for (const sibling of siblings) {
      try {
        const diff = await gitDelivery.getWorkingTreeDiff(project.path, sibling.reviewPaths!)
        if (store.getTask(sibling.id)?.deliveryStatus !== 'reviewable') continue
        const updated = diff.patch
          ? store.updateTask(sibling.id, {
            reviewPaths: diff.paths,
            filesChanged: diff.filesChanged,
            additions: diff.additions,
            deletions: diff.deletions
          })
          : store.updateTask(sibling.id, {
            deliveryStatus: 'approved',
            headCommit,
            pushedCommit: undefined,
            reviewedAt: Date.now(),
            deliveryError: undefined
          })
        if (!updated) continue
        if (!diff.patch) recordSystemEvent(sibling.id, `Changes were committed with "${committed.title}" as ${headCommit.slice(0, 8)}.`)
        send('task:updated', updated)
      } catch {
        continue
      }
    }
  }

  const refreshLocalTasks = async (task: Task, project: Project): Promise<void> => {
    const locals = store.getTasks(task.workspaceId).filter((item) => item.projectId === task.projectId &&
      isLocalTask(item) && item.deliveryStatus === 'reviewable' && item.reviewPaths?.length)
    for (const local of locals) {
      try {
        const diff = await gitDelivery.getWorkingTreeDiff(project.path, local.reviewPaths!)
        if (!diff.patch || store.getTask(local.id)?.deliveryStatus !== 'reviewable') continue
        const updated = store.updateTask(local.id, {
          reviewPaths: diff.paths,
          filesChanged: diff.filesChanged,
          additions: diff.additions,
          deletions: diff.deletions
        })
        if (updated) send('task:updated', updated)
      } catch {
        continue
      }
    }
  }

  ipc.handle('tasks:sync-status', async (taskId: string): Promise<BranchSyncStatus> => {
    const { project } = requireLocalTask(taskId)
    return gitDelivery.getSyncStatus(project.path)
  })

  ipc.handle('tasks:pull', async ({ taskId, branch, localCommit, remoteCommit }): Promise<BranchSyncStatus> => {
    return withTaskOperation(store, taskId, 'pull', async (check) => {
      const { task, project } = requireLocalTask(taskId)
      const status = await gitDelivery.pull(project.path, { branch, localCommit, remoteCommit }, () => {
        check()
        requireLocalTask(taskId)
      })
      recordSystemEvent(task.id, `Pulled ${branch} from origin, fast-forwarding ${localCommit.slice(0, 8)} to ${remoteCommit.slice(0, 8)}.`)
      await refreshLocalTasks(task, project)
      return status
    })
  })

  const commitLocalTask = async (
    taskId: string,
    push: boolean,
    resolveMessage: (task: Task, project: Project, pull?: ShipPull) => Promise<string>,
    check: (expected?: Task) => Task,
    shipped: boolean
  ): Promise<Task> => {
    const { task, project } = requireLocalTask(taskId)
    const requireSynced = async (): Promise<BranchSyncStatus | undefined> => {
      if (!push) return undefined
      const sync = await gitDelivery.getSyncStatus(project.path)
      check()
      if (sync.behind > 0 && sync.remoteCommit && shipped && !sync.ahead && !sync.overlappingPaths.length) {
        await gitDelivery.pull(project.path, { branch: sync.branch, localCommit: sync.localCommit, remoteCommit: sync.remoteCommit }, () => {
          check()
          requireLocalTask(taskId)
        })
        recordSystemEvent(task.id, `Pulled ${sync.branch} from origin before shipping, fast-forwarding ${sync.localCommit.slice(0, 8)} to ${sync.remoteCommit.slice(0, 8)}.`)
        return undefined
      }
      return sync.behind > 0 ? sync : undefined
    }
    const behind = await requireSynced()
    if (behind && !(shipped && agentCanShip(task))) {
      throw new Error(`origin/${behind.branch} has ${behind.behind} new commit${behind.behind === 1 ? '' : 's'}. Pull before committing and pushing.`)
    }
    const message = await resolveMessage(task, project, behind && { sync: behind, keepUncommitted: true })
    check()
    requireLocalTask(taskId)
    const stillBehind = behind && await requireSynced()
    if (stillBehind) {
      throw new Error(`origin/${stillBehind.branch} has ${stillBehind.behind} new commit${stillBehind.behind === 1 ? '' : 's'}. Pull before committing and pushing.`)
    }
    const headCommit = await gitDelivery.commitPaths(project.path, task.reviewPaths!, message)
    check()
    const committed = store.updateTask(task.id, {
      deliveryStatus: 'approved',
      headCommit,
      pushedCommit: undefined,
      reviewedAt: Date.now(),
      deliveryError: undefined,
      ...(shipped ? { shippedCommit: headCommit } : {})
    })
    if (!committed) throw new Error('Task was deleted')
    recordSystemEvent(task.id, shipped
      ? `Shipped ${task.reviewPaths!.length} task file${task.reviewPaths!.length === 1 ? '' : 's'} as ${headCommit.slice(0, 8)}: ${subjectLine(message)}`
      : `Committed ${task.reviewPaths!.length} task file${task.reviewPaths!.length === 1 ? '' : 's'} as ${headCommit.slice(0, 8)}.`)
    send('task:updated', committed)
    await reconcileOverlappingLocalTasks(committed, project, headCommit)
    if (!push) return committed
    const preview = await gitDelivery.getPushPreview(project.path, undefined, headCommit)
    await gitDelivery.push(project.path, preview, headCommit, () => {
      check(committed)
      requireApprovedTask(task.id)
    })
    recordSystemEvent(task.id, `Pushed ${preview.targetBranch} at ${headCommit} to origin.`)
    const pushed = store.updateTask(task.id, { pushedCommit: headCommit })
    if (!pushed) throw new Error('Task was deleted')
    send('task:updated', pushed)
    return pushed
  }

  ipc.handle('tasks:commit-local', async ({ taskId, push, message }): Promise<Task> => {
    return withTaskOperation(store, taskId, 'commit', (check) =>
      commitLocalTask(taskId, push, async (task) => message?.trim() || task.title, check, false))
  })

  const shipTimeout = (pull?: ShipPull): number => pull ? SESSION_SHIP_PULL_TIMEOUT_MS : SESSION_COMMIT_MESSAGE_TIMEOUT_MS

  const draftCommitMessageInSession = async (task: Task, project: Project, diff: TaskDiff, check: () => void, pull?: ShipPull): Promise<string> => {
    let abandoned = false
    let timer: NodeJS.Timeout | undefined
    recordSystemEvent(task.id, `Anvil (ship):\n${shipInstructions(pull)}`)
    const exit = runSessionTurn(task.id, {
      cwd: project.path,
      prompt: shipPrompt(diff.patch, pull),
      beforeDispatch: () => {
        if (abandoned) throw new Error('Commit message draft timed out')
        check()
      }
    })
    try {
      const info = await Promise.race([
        exit,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Commit message draft timed out')), shipTimeout(pull))
          timer.unref()
        })
      ])
      if (info.code !== 0) throw new Error(info.error ?? 'The agent could not write a commit message')
      const message = commitMessageFromShipReply(info.result?.output ?? '')
      if (message) return message
    } catch (error) {
      abandoned = true
      if (agentProcesses.isRunning(task.id)) agentProcesses.cancel(task.id)
      await exit.catch(() => undefined)
      throw error
    } finally {
      clearTimeout(timer)
    }
    return draftCommitMessage(agentProcesses, resolveTaskWorkspace(store, task.id), task, diff, '', store.getTaskExecution(task.id)?.reasoningEffort)
  }

  const shipsInSession = (task: Task): boolean => {
    const agent = getAgent(task.agentId)
    return Boolean(task.sessionId && agent && agentCapabilities(agent).resume)
  }

  const agentCanShip = (task: Task): boolean => Boolean(getAgent(task.agentId))

  const shipMessage = async (task: Task, project: Project, diff: () => Promise<TaskDiff>, check: () => void, requested?: string, pull?: ShipPull): Promise<string> => {
    const message = requested?.trim()
    const inSession = shipsInSession(task) || Boolean(pull && agentCanShip(task))
    if (message && !(pull && inSession)) return message
    const workspace = resolveTaskWorkspace(store, task.id)
    const draft = await draftCommitMessageOrTitle(async () => {
      requireBudget(store, task)
      return inSession
        ? draftCommitMessageInSession(task, project, await diff(), check, pull)
        : draftCommitMessage(agentProcesses, workspace, task, await diff(), '', store.getTaskExecution(task.id)?.reasoningEffort)
    }, task, inSession ? shipTimeout(pull) + 30_000 : undefined)
    if (message) return message
    if (!draft.generated) recordSystemEvent(task.id, `${task.agentLabel} could not write a commit message, so the task title was used.`)
    return draft.message
  }

  const pullTargetBeforeShip = async (task: Task, project: Project, check: () => void, allowDiverged = false): Promise<BranchSyncStatus | undefined> => {
    const sync = await gitDelivery.getSyncStatus(project.path)
    check()
    if (!sync.remoteCommit || !sync.behind) return undefined
    if (sync.ahead) {
      if (allowDiverged) return sync
      throw new Error(`${sync.branch} and origin/${sync.branch} have diverged. Reconcile them before shipping.`)
    }
    await gitDelivery.pull(project.path, { branch: sync.branch, localCommit: sync.localCommit, remoteCommit: sync.remoteCommit }, check)
    recordSystemEvent(task.id, `Pulled ${sync.branch} from origin before shipping, fast-forwarding ${sync.localCommit.slice(0, 8)} to ${sync.remoteCommit.slice(0, 8)}.`)
    return undefined
  }

  const recordShipFailure = (taskId: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error)
    if (/^(This task is already busy|A message is already being sent|Task not found|Task was deleted)/.test(message)) return
    const task = store.getTask(taskId)
    if (!task) return
    recordSystemEvent(taskId, `Could not ship: ${message}`, 'delivery', 'error')
    if (task.deliveryStatus !== 'reviewable') return
    const updated = store.updateTask(taskId, { deliveryError: `Could not ship: ${message}` })
    if (updated) send('task:updated', updated)
  }

  const shipTask: ShipTask = async (taskId, options = {}) => {
    let shipped: Task
    try {
      shipped = await shipTaskOnce(taskId, options)
    } catch (error) {
      recordShipFailure(taskId, error)
      throw error
    }
    const conflict = shipped.deliveryStatus === 'merge_conflict' ? shipped.mergeConflict : undefined
    if (!conflict) return shipped
    void repairMergeConflictWithAgent(taskId, conflict.id, true).catch(() => {})
    return shipped
  }

  const resumeMergeConflicts = (): void => {
    for (const task of store.getTasks()) {
      if (task.deliveryStatus !== 'merge_conflict' || !task.mergeConflict) continue
      void repairMergeConflictWithAgent(task.id, task.mergeConflict.id, true).catch((error: unknown) => {
        recordSystemEvent(task.id, `Could not resume resolving the merge conflicts: ${error instanceof Error ? error.message : String(error)}`, 'delivery', 'error')
      })
    }
  }

  const shipTaskOnce: ShipTask = async (taskId, { push, message } = {}) => {
    return withTaskOperation(store, taskId, 'ship', async (check) => {
      const current = store.getTask(taskId)
      if (!current) throw new Error('Task not found')
      const owner = store.getProjects(current.workspaceId).find((item) => item.id === current.projectId)
      if (!owner) throw new Error('Project not found')
      await captureCheckpoint({ store, gitDelivery }, current, 'Before shipping')
      check()
      const pushNow = push ?? true
      if (isLocalTask(current)) {
        return commitLocalTask(taskId, pushNow, (task, local, pull) =>
          shipMessage(task, local, () => gitDelivery.getWorkingTreeDiff(local.path, task.reviewPaths!), check, message, pull), check, true)
      }
      requireReviewableTask(taskId)
      return withProjectShip(owner.id, async () => {
        const syncCheck = () => {
          check()
          requireReviewableTask(taskId)
        }
        check()
        const { task, project, branchName, headCommit } = requireReviewableTask(taskId)
        await requireProjectDeliveryAvailable(project, taskId)
        const targetBranch = await shipTargetBranch(gitDelivery, project)
        if (targetBranch === branchName) {
          throw new Error(`The ship target is this task's own branch, ${branchName}. Choose another target branch in the project settings.`)
        }
        try {
          const checkout = await gitDelivery.prepareShipCheckout(project.path, taskId, targetBranch, syncCheck)
          const target = at(project, checkout.cwd)
          const home = at(project, checkout.syncCwd)
          const diverged = pushNow ? await pullTargetBeforeShip(task, home, syncCheck, checkout.syncCwd === checkout.cwd && agentCanShip(task)) : undefined
          const subject = await shipMessage(task, target, async () => {
            const base = task.baseCommit ?? (await gitDelivery.getMergePreview(checkout.path, branchName, targetBranch)).targetCommit
            return gitDelivery.getDiff(project.path, base, headCommit)
          }, check, message, diverged && { sync: diverged, keepUncommitted: false })
          check()
          if (diverged) await pullTargetBeforeShip(task, home, syncCheck)
          const preview = await getReviewableMergePreview(taskId, checkout.path, targetBranch)
          const pushPreview = pushNow ? await gitDelivery.getPushPreview(checkout.path, preview.targetBranch) : undefined
          if (pushPreview && pushPreview.targetCommit !== preview.targetCommit) {
            throw new Error('The target branch changed while preparing to ship. Try again.')
          }
          syncCheck()
          const result = await gitDelivery.merge(checkout.path, branchName, preview, syncCheck)
          syncCheck()
          const action = pushNow ? 'merge_and_push' as const : 'merge' as const
          if (result.status === 'conflicted') return pauseMerge(task, preview, result, action, pushPreview, subject)
          return await finishMerge(task, target, result.commit, preview.targetBranch, headCommit, action, pushPreview,
            `Merged ${branchName} into ${preview.targetBranch}.`, check, { targetCommit: preview.targetCommit, message: subject })
        } finally {
          await settleShipCheckout(taskId)
        }
      })
    })
  }

  ipc.handle('tasks:ship', ({ taskId, push, message }): Promise<Task> => shipTask(taskId, { push, message }))

  ipc.handle('tasks:undo-ship', async (taskId: string): Promise<Task> => {
    return reportFailure(taskId, 'Could not undo the ship', () => withTaskOperation(store, taskId, 'ship', async (check) => {
      requireFinishedTask(taskId)
      const task = store.getTask(taskId)
      if (!task) throw new Error('Task not found')
      if (task.deliveryStatus !== 'approved' || !task.shippedCommit) throw new Error('This task has no ship to undo')
      if (task.settledAt !== undefined) throw new Error('This task is archived and its ship cannot be undone')
      if (task.pushedCommit === task.shippedCommit) {
        throw new Error('This ship was already pushed to origin. Revert it with a new commit instead.')
      }
      const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
      if (!project) throw new Error('Project not found')
      const dependents = store.getTasks(task.workspaceId).filter((other) => other.id !== task.id &&
        other.projectId === task.projectId && other.baseCommit === task.shippedCommit)
      if (dependents.length) {
        throw new Error(`${dependents.length} task${dependents.length === 1 ? ' was' : 's were'} started from this ship, so it cannot be undone.`)
      }
      const local = isLocalTask(task)
      const { branch, restoredCommit } = await gitDelivery.undoShippedCommit(project.path, task.shippedCommit, local ? task.reviewPaths ?? [] : undefined, () => check(), local ? undefined : task.shippedBranch)
      const reopened = store.updateTask(task.id, {
        deliveryStatus: 'reviewable',
        shippedCommit: undefined,
        shippedHead: undefined,
        shippedBranch: undefined,
        pushedCommit: undefined,
        reviewedAt: undefined,
        deliveryError: undefined,
        ...(local ? { headCommit: undefined } : {})
      })
      if (!reopened) throw new Error('Task was deleted')
      recordSystemEvent(task.id, `Undid the ship: moved ${branch} back to ${restoredCommit.slice(0, 8)}. The task is ready to ship again.`)
      send('task:updated', reopened)
      return reopened
    }))
  })

  ipc.handle('comments:list', (taskId: string) => store.getComments(taskId))

  ipc.handle(
    'comments:add',
    (input) => {
      if (!store.getTask(input.taskId)) throw new Error('Task not found')
      const body = input.body.trim()
      store.addComment({
        id: randomUUID(),
        taskId: input.taskId,
        file: input.file,
        side: input.side,
        lineNumber: input.lineNumber,
        body,
        createdAt: Date.now(),
        sentAt: null
      })
      return store.getComments(input.taskId)
    }
  )

  ipc.handle('comments:remove', (input) => {
    if (!store.getTask(input.taskId)) throw new Error('Task not found')
    if (!store.getComments(input.taskId).some((comment) => comment.id === input.id)) {
      throw new Error('Comment does not belong to this task')
    }
    store.removeComment(input.id)
    return store.getComments(input.taskId)
  })

  ipc.handle('comments:send', async (taskId: string) => {
    return withTaskOperation(store, taskId, 'review', async (check) => {
      requireFinishedTask(taskId)
      const pending = store.getComments(taskId).filter((comment) => comment.sentAt === null)
      if (!pending.length) throw new Error('There are no comments to send')
      const running = await resumeTaskTurn({ store, agentProcesses, gitDelivery, send }, {
        recordSystemEvent,
        check,
        validate: (task) => {
          requireFinishedTask(taskId)
          if (!task.branchName) throw new Error('This task has no branch to review')
        },
        prompt: () => reviewPrompt(pending)
      })
      const sent = store.markCommentsSent(taskId, Date.now(), pending.map((comment) => comment.id))
      recordSystemEvent(taskId, `Sent ${sent.length} review ${sent.length === 1 ? 'comment' : 'comments'} back to ${getAgent(running.agentId)!.label}.`)
      return { task: running, comments: store.getComments(taskId) }
    })
  })
  return { shipTask, resumeMergeConflicts }
}
