import { rendererEvent, rendererIpc } from './renderer-fixture'
import { expect, test } from 'vitest'
import { onTestCleanup } from './test-cleanup'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { imageFixture } from './image-fixtures'
import type { AgentProcessManager as RealAgentProcessManager } from '../apps/server/src/agents/process-manager'
import type { GitDeliveryManager as RealGitDeliveryManager } from '../apps/server/src/git'
import { BUILTIN_AGENTS, getAgent } from '../apps/server/src/agents/registry'
import { registerTaskHandlers } from '../apps/server/src/handlers/tasks'
import { registerReviewHandlers } from '../apps/server/src/handlers/review'
import { STEER_FALLBACK_NOTICE, registerSteeringHandlers } from '../apps/server/src/handlers/steering'
import { createTaskMemory } from '../apps/server/src/memory/task-memory'
import { createTaskCompletion } from '../apps/server/src/tasks/completion'
import { registerTaskEvents } from '../apps/server/src/tasks/events'
import { registerTaskExecution } from '../apps/server/src/tasks/task-execution'
import { TaskIssues } from '../apps/server/src/tasks/task-issues'
import { Store } from '../apps/server/src/store'
import type { Task } from '@anvil/protocol/types'
import { AgentProcessManager, GitDeliveryManager, handlers, testHome } from './issue-tracker-doubles'

test('serializes steering and comments through resume, completion and recovery', async () => {
  const databasePath = join(testHome, 'config.json')
  const options = { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') }
  const store = new Store(databasePath, options)
  {
    store.addProject({
      id: 'project', name: 'Project', path: testHome, createdAt: 0,
      monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
    })
    const agentProcesses = new AgentProcessManager()
    onTestCleanup(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await agentProcesses.close()
    })
    const gitDelivery = new GitDeliveryManager()
    const context = {
      store, agentProcesses: agentProcesses as unknown as RealAgentProcessManager,
      gitDelivery: gitDelivery as unknown as RealGitDeliveryManager, send: () => {}
    }
    const taskEvents = registerTaskEvents(context)
    const memory = createTaskMemory(context)
    const execution = registerTaskExecution({ ...context, recordSystemEvent: taskEvents.recordSystemEvent }, createTaskCompletion(context, taskEvents.recordSystemEvent, memory))
    registerTaskHandlers(rendererIpc, { ...context, ...taskEvents, ...execution, promptWithProjectMemory: memory.promptWithProjectMemory })
    registerSteeringHandlers(rendererIpc, { ...context, ...taskEvents, ...execution })
    registerReviewHandlers(rendererIpc, { ...context, ...taskEvents, ...execution })
    const call = (name: string, input?: unknown): any => handlers.get(name)!(rendererEvent, input)
    const steer = (taskId: string, message = 'Check the empty state'): Promise<void> => call('tasks:steer', { taskId, message })
    const queued = (taskId: string): string[] => (store.getTask(taskId)?.promptQueue ?? []).map((item) => item.message)
    const clearQueue = (taskId: string): void => {
      for (const item of store.getTask(taskId)?.promptQueue ?? []) call('tasks:queue:remove', { taskId, id: item.id })
    }
    const notices = (taskId: string): number => store.readEvents(taskId).filter((event) => event.text === STEER_FALLBACK_NOTICE).length
    const tick = async (): Promise<void> => {
      for (let index = 0; index < 8; index++) await new Promise((resolve) => setImmediate(resolve))
    }
    expect(getAgent('codex')?.supportsSteering).toBe(true)
    expect(getAgent('antigravity')?.supportsSteering).toBe(true)
    expect(getAgent('claude')?.supportsSteering).toBe(true)
    expect(() => call('tasks:steer', null)).toThrow(/Invalid IPC request/)
    expect(() => call('tasks:steer', { taskId: 'task', message: 42 })).toThrow(/Invalid IPC request/)
    await expect(steer('missing')).rejects.toThrow(/Task not found/)
    const work = store.createWorkspace('Work')
    store.addProject(store.getProjects('default')[0], work.id)
    store.selectWorkspace(work.id)
    const task: Task = await call('tasks:start', {
      projectId: 'project', agentId: 'codex', prompt: 'Original task', model: 'original-model', reasoningEffort: 'high'
    })
    await tick()
    const personal = store.createWorkspace('Personal')
    store.selectWorkspace(personal.id)
    expect(call('tasks:list')).toEqual([])
    expect(agentProcesses.starts[0].workspace.workspaceId).toBe(work.id)
    expect(() => steer(task.id, '  ')).toThrow(/Invalid IPC request/)
    await steer(task.id)
    expect(queued(task.id), 'Input before the session exists waits for the turn').toEqual(['Check the empty state'])
    expect(notices(task.id)).toBe(1)
    clearQueue(task.id)
    expect(store.getTask(task.id)?.promptQueue).toBeUndefined()
    agentProcesses.emit('session', { taskId: task.id, sessionId: 'old-session' })
    agentProcesses.emit('session', { taskId: task.id, sessionId: 'latest-session' })
    await steer(task.id, '  Check the empty state  ')
    expect(agentProcesses.steering).toStrictEqual([{ taskId: task.id, sessionId: 'latest-session', message: 'Check the empty state' }])
    expect(agentProcesses.starts.length, 'Live steering must not start or cancel an execution').toBe(1)
    expect(store.getTask(task.id)?.prompt).toBe('Original task')
    expect(store.readEvents(task.id).some((event) => event.text === 'You (steered):\nCheck the empty state')).toBeTruthy()

    const shot = store.taskMedia.save(task.id, { eventId: 'shot-event', source: 'browser_screenshot', bytes: imageFixture() })
    expect(() => call('tasks:steer', { taskId: task.id, message: 'Look', media: ['nope'] })).toThrow(/Invalid IPC request/)
    await expect(call('tasks:steer', { taskId: task.id, message: 'Look', media: ['a'.repeat(64)] })).rejects.toThrow(/does not belong to the task/)
    await call('tasks:steer', { taskId: task.id, message: 'The header is misaligned', media: [shot.id] })
    const withShot = agentProcesses.steering.at(-1)!.message
    expect(withShot).toMatch(/^The header is misaligned\n\nAttached screenshot from earlier in this task/)
    const shotPath = /^- (.+\.png) \(browser_screenshot, \d+x\d+\)$/m.exec(withShot)?.[1]
    expect(shotPath && existsSync(shotPath), 'The agent receives a readable copy of the screenshot').toBe(true)
    await call('tasks:steer', { taskId: task.id, message: 'Queued with a screenshot', mode: 'queue', media: [shot.id] })
    expect(store.getTask(task.id)?.promptQueue).toMatchObject([{ message: 'Queued with a screenshot', media: [shot.id] }])
    const queuedShot = store.getTask(task.id)!.promptQueue![0]
    await call('tasks:queue:steer', { taskId: task.id, id: queuedShot.id })
    expect(agentProcesses.steering.at(-1)!.message).toBe(withShot.replace('The header is misaligned', 'Queued with a screenshot'))
    expect(store.getTask(task.id)?.promptQueue).toBeUndefined()
    agentProcesses.steering.splice(1)

    const originalSteer = agentProcesses.steer.bind(agentProcesses)
    agentProcesses.steer = async () => { throw new Error('Agent rejected steering') }
    const eventsBeforeRejection = store.readEvents(task.id).length
    await steer(task.id, 'Rejected input')
    expect(queued(task.id)).toEqual(['Rejected input'])
    expect(store.readEvents(task.id).length, 'Rejected input is queued, not reported as sent').toBe(eventsBeforeRejection + 1)
    agentProcesses.steer = originalSteer
    agentProcesses.active.delete(task.id)
    await steer(task.id, 'Between turns')
    expect(queued(task.id)).toEqual(['Rejected input', 'Between turns'])
    clearQueue(task.id)
    agentProcesses.active.add(task.id)
    agentProcesses.emit('usage', { taskId: task.id, inputTokens: 10, outputTokens: 5, cachedTokens: 0, totalTokens: 15, costUsd: null })
    agentProcesses.finishTurn(task.id)
    await tick()
    const finished = store.getTask(task.id)!
    expect(finished.status).toBe('succeeded')
    expect(store.getTaskExecution(task.id)?.phase).toBe('complete')

    const legacyAgent = { id: 'legacy-cli', label: 'Legacy CLI', description: 'Legacy CLI agent', command: 'legacy', args: [] }
    BUILTIN_AGENTS.push(legacyAgent)
    store.addTask({ ...finished, id: 'unsupported', agentId: 'legacy-cli', status: 'running', deliveryStatus: 'working' })
    await steer('unsupported')
    expect(queued('unsupported')).toEqual(['Check the empty state'])
    BUILTIN_AGENTS.splice(BUILTIN_AGENTS.indexOf(legacyAgent), 1)
    store.updateTask('unsupported', { status: 'failed', deliveryStatus: 'agent_failed' })
    store.updateTask(task.id, { deliveryStatus: 'finalizing' })
    await expect(steer(task.id)).rejects.toThrow(/not finished/)
    store.updateTask(task.id, { deliveryStatus: 'reviewable' })

    const originalReopen = gitDelivery.checkoutBranch.bind(gitDelivery)
    let releaseReopen: (() => void) | undefined
    const pendingReopens: Promise<unknown>[] = []
    const trackReopen = <T,>(promise: Promise<T>): Promise<T> => {
      pendingReopens.push(promise)
      void promise.catch(() => {}) // Cleanup observes rejection if an earlier assertion fails.
      return promise
    }
    onTestCleanup(async () => {
      releaseReopen?.()
      await Promise.allSettled(pendingReopens)
    })
    gitDelivery.checkoutBranch = async () => {
      await new Promise<void>((resolve) => { releaseReopen = resolve })
      return originalReopen()
    }
    store.addComment({ id: 'review-note', taskId: task.id, body: 'Fix this', file: 'a.ts', side: 'additions', lineNumber: 1, createdAt: 0, sentAt: null })
    const reviewSend = trackReopen(call('comments:send', task.id))
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      await expect(Promise.race([
        call('comments:send', task.id),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Duplicate send waited for reopen')), 50)
        })
      ])).rejects.toThrow(/already/)
    } finally {
      clearTimeout(timeout)
    }
    await expect(steer(task.id)).rejects.toThrow(/already/)
    releaseReopen!()
    await reviewSend
    await tick()
    agentProcesses.finishTurn(task.id)
    await tick()
    const continuation = trackReopen(steer(task.id, 'Use the saved settings'))
    await steer(task.id, 'Second message')
    expect(queued(task.id), 'A message sent while another is dispatching waits').toEqual(['Second message'])
    clearQueue(task.id)
    // The UI sends no session or settings. Main must use the latest stored values,
    // even when a session update arrives while a worktree is being reopened.
    store.updateTask(task.id, { sessionId: 'newest-session' })
    store.setSettings({ defaultAgentId: 'antigravity', defaultModel: 'unrelated-default' })
    releaseReopen!()
    await continuation
    const resumed = agentProcesses.starts.at(-1)
    expect(resumed.taskId).toBe(task.id)
    expect(resumed.agent.id).toBe('codex')
    expect(resumed.model).toBe('original-model')
    expect(resumed.reasoningEffort).toBe('high')
    expect(resumed.resumeSessionId).toBe('newest-session')
    expect(resumed.projectPath).toBe(testHome)
    expect(resumed.cwd).toBe(testHome)
    expect(resumed.resumeFallbackPrompt, 'Completed-task follow-ups must not silently lose conversation history').toBe(undefined)
    expect(store.getTaskExecution(task.id)?.phase, 'Follow-ups do not replan the task').toBe('complete')
    agentProcesses.emit('usage', { taskId: task.id, inputTokens: 3, outputTokens: 2, cachedTokens: 0, totalTokens: 5, costUsd: null })
    agentProcesses.finishTurn(task.id)
    await tick()
    expect(store.getTask(task.id)?.deliveryStatus).toBe('reviewable')
    expect(store.getTask(task.id)?.headCommit, 'Follow-ups refresh the final task diff').not.toBe(finished.headCommit)
    expect(store.getTask(task.id)?.totalTokens).toBe(20)
    expect(store.getTask(task.id)?.baseCommit).toBe(finished.baseCommit)

    // Reproduce a task left mid-finalization when Anvil closes itself.
    store.addTask({ ...finished, id: 'interrupted', status: 'cancelled', deliveryStatus: 'finalizing', error: 'Task cancelled.' })
    store.saveTaskExecution({ ...new TaskIssues(store).initialize('interrupted', testHome), phase: 'blocked' })
    const recovered = new Store(databasePath, options)
    onTestCleanup(() => recovered.close())
    expect(recovered.getTask('interrupted')).toBeUndefined()
    recovered.selectWorkspace(work.id)
    expect(recovered.getTask('interrupted')?.status).toBe('pending')
    expect(recovered.getTask('interrupted')?.deliveryStatus).toBe('agent_failed')
    recovered.selectWorkspace(personal.id)
    recovered.close()
    gitDelivery.checkoutBranch = originalReopen
    await steer('interrupted', 'Fix the already running error')
    expect(agentProcesses.starts.at(-1).resumeSessionId).toBe(finished.sessionId)
    expect(agentProcesses.starts.at(-1).prompt).toBe(agentProcesses.starts.at(-1).resumeFallbackPrompt)
    agentProcesses.finishTurn('interrupted')
    await tick()

    store.addTask({ ...finished, id: 'unfinished', prompt: 'Preserve current issue', status: 'pending', deliveryStatus: 'agent_failed' })
    const unfinished = new TaskIssues(store).initialize('unfinished', testHome)
    const tracker = store.issueTracker('project', work.id)
    const [completed, interrupted] = tracker.createMany(['completed', 'interrupted'].map((key) => ({
      key, parentId: unfinished.parentIssueId, title: key, description: key, checklist: ['Check'], validation: 'Test'
    })))
    tracker.start(completed.id)
    tracker.complete(completed.id)
    tracker.start(interrupted.id)
    store.saveTaskExecution({
      ...unfinished, phase: 'blocked', issueIds: [completed.id, interrupted.id], currentIssueId: interrupted.id
    })
    tracker.block(interrupted.id)
    const blockedState = store.getTaskExecution('unfinished')!
    const startBeforeRecovery = agentProcesses.start.bind(agentProcesses)
    agentProcesses.start = () => { throw new Error('Recovery executor unavailable') }
    await expect(steer('unfinished', 'Keep going')).rejects.toThrow(/Recovery executor unavailable/)
    expect(store.getTaskExecution('unfinished')).toEqual(blockedState)
    expect(tracker.get(interrupted.id).status).toBe('blocked')
    agentProcesses.start = startBeforeRecovery
    await steer('unfinished', 'Keep going')
    const recovery = agentProcesses.starts.at(-1)
    expect(recovery.workspace.workspaceId).toBe(work.id)
    expect(recovery.resumeSessionId, 'Always attempt the original conversation first').toBe(finished.sessionId)
    expect(recovery.resumeFallbackPrompt).toBe(recovery.prompt)
    expect(recovery.issueId).toBe(interrupted.id)
    expect(store.getTaskExecution('unfinished')).toMatchObject({
      phase: 'recovering', issueIds: [completed.id, interrupted.id], currentIssueId: interrupted.id
    })
    expect(tracker.get(interrupted.id).status).toBe('working')
    expect(store.getTask('unfinished')?.baseCommit).toBe(finished.baseCommit)
    agentProcesses.emit('session', { taskId: 'unfinished', sessionId: 'replacement-session' })
    expect(store.getTask('unfinished')?.sessionId, 'A replacement session becomes the next resume handle').toBe('replacement-session')
    agentProcesses.active.delete('unfinished')

    store.addTask({ ...finished, id: 'deleted' })
    store.saveTaskExecution({ ...new TaskIssues(store).initialize('deleted', testHome), phase: 'complete' })
    const startsBeforeDeletion = agentProcesses.starts.length
    const deletedSend = trackReopen(steer('deleted'))
    call('tasks:delete', 'deleted')
    releaseReopen!()
    await expect(deletedSend).rejects.toThrow(/Task was deleted/)
    expect(agentProcesses.starts.length).toBe(startsBeforeDeletion)

    gitDelivery.checkoutBranch = async () => { throw new Error('Reopen failed') }
    await expect(steer(task.id)).rejects.toThrow(/Reopen failed/)
    expect(store.getTask(task.id)?.status).toBe('succeeded')
    gitDelivery.checkoutBranch = originalReopen
    const originalStart = agentProcesses.start.bind(agentProcesses)
    agentProcesses.start = () => { throw new Error('Executor unavailable') }
    await expect(steer(task.id)).rejects.toThrow(/Executor unavailable/)
    expect(store.getTask(task.id)?.status, 'A failed start restores the finished task').toBe('succeeded')
    await expect(call('tasks:steer', { taskId: task.id, message: 'Switch', model: 'next-model', reasoningEffort: 'low' })).rejects.toThrow(/Executor unavailable/)
    expect(store.getTask(task.id)?.model, 'A failed resume restores the previous model').toBe('original-model')
    expect(store.getTask(task.id)?.reasoningEffort).toBe('high')
    expect(store.getTaskExecution(task.id)?.reasoningEffort, 'A failed resume restores the previous effort').toBe('high')
    agentProcesses.start = originalStart
    expect(() => call('tasks:steer', { taskId: task.id, message: 'Switch', reasoningEffort: 'not valid' })).toThrow(/Invalid IPC request/)
    await call('tasks:steer', { taskId: task.id, message: 'Switch', model: 'next-model', reasoningEffort: 'low' })
    expect(agentProcesses.starts.at(-1)).toMatchObject({ taskId: task.id, model: 'next-model', reasoningEffort: 'low' })
    expect(agentProcesses.starts.at(-1).agent.id, 'The provider never changes').toBe('codex')
    expect(store.getTask(task.id)).toMatchObject({ status: 'running', model: 'next-model', reasoningEffort: 'low' })
    agentProcesses.finishTurn(task.id)
    await tick()
    await steer(task.id, 'Keep the new settings')
    expect(agentProcesses.starts.at(-1), 'Later turns keep the changed settings').toMatchObject({ model: 'next-model', reasoningEffort: 'low' })
    agentProcesses.finishTurn(task.id)
    await tick()

    store.addTask({ ...finished, id: 'settled', prompt: 'Settled task', settledAt: 1 })
    await expect(steer('settled')).rejects.toThrow(/archived and cannot receive new instructions/)
    expect(store.getTask('settled')?.status, 'A settled task stays closed').toBe('succeeded')
  }
  store.close()
  const restarted = new Store(databasePath, options)
  try {
    const work = restarted.getWorkspaces().find((workspace) => workspace.name === 'Work')!
    const task = restarted.getTasks(work.id).find((task) => task.prompt === 'Original task' && task.id !== 'unsupported')!
    expect(task.workspaceId).not.toBe(restarted.getActiveWorkspace().id)
    expect(task.model).toBe('next-model')
    expect(task.reasoningEffort).toBe('low')
    expect(task.sessionId).toBe('newest-session')
    expect(restarted.getTaskExecution(task.id)?.reasoningEffort, 'Reasoning settings survive restart').toBe('low')
  } finally {
    restarted.close()
  }
})
