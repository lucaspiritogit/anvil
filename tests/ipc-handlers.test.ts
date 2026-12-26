import { onTestCleanup } from './test-cleanup'
import { WallpaperLibrary } from '../apps/server/src/wallpapers'
import { rendererEvent, rendererIpc } from './renderer-fixture'
import { test, expect, vi } from 'vitest'
import { pngWithDimensions } from './image-fixtures'
import { TaskImageStorage } from '../apps/server/src/task-image-storage'
import { taskImages } from './task-image-fixture'
import { MERGE_CONFLICT_MAX_FILE_BYTES, TASK_IMAGE_LIMITS } from '@anvil/protocol/types'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { taskState } from './task-state'
import type { AgentProcessManager as RealAgentProcessManager } from '../apps/server/src/agents/process-manager'
import { mergeConflictRepairPrompt } from '../apps/server/src/agents/task-prompts'
import type { GitDeliveryManager as RealGitDeliveryManager } from '../apps/server/src/git'
import { registerAgentHandlers } from '../apps/server/src/handlers/agents'
import { createAgentUpdates } from '../apps/server/src/agents/agent-updates'
import { registerGitHubHandlers } from '../apps/server/src/handlers/github'
import { GitHubClient } from '../apps/server/src/github-client'
import { GitHubCredentials } from '../apps/server/src/github-credentials'
import { registerProjectHandlers } from '../apps/server/src/handlers/projects'
import { registerReviewHandlers } from '../apps/server/src/handlers/review'
import { registerTaskHandlers } from '../apps/server/src/handlers/tasks'
import { registerSteeringHandlers } from '../apps/server/src/handlers/steering'
import { registerWorkspaceHandlers } from '../apps/server/src/handlers/workspaces'
import { registerSettingsHandlers } from '../apps/server/src/handlers/settings'
import { createTaskCompletion } from '../apps/server/src/tasks/completion'
import { registerTaskEvents } from '../apps/server/src/tasks/events'
import { registerTaskExecution } from '../apps/server/src/tasks/task-execution'
import { titleFor } from '../apps/server/src/tasks/task-title'
import { Store } from '../apps/server/src/store'
import { TaskIssues } from '../apps/server/src/tasks/task-issues'
import type { Project, ProjectFileList, Task, TaskComment, TaskEvent } from '@anvil/protocol/types'
import { AgentProcessManager, GitDeliveryManager, handlers, testHome } from './issue-tracker-doubles'

function setupIpc(cloneRepository?: (url: string, destination: string) => Promise<void>) {
  const databaseFile = join(testHome, `ipc-${randomUUID()}`, 'config.json')
  const store = new Store(databaseFile, { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  onTestCleanup(() => store.close())
  const tasks = { get: (id: string) => store.getTask(id), has: (id: string) => !!store.getTask(id) }
  const trackers = { get: (id: string) => taskState(store, id) }
  const events: TaskEvent[] = []
  const notifications: { channel: string; payload: unknown }[] = []
  const project: Project = {
    id: 'project', name: 'Project', path: testHome, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
  }
  store.addProject(project)
  const agentProcesses = new AgentProcessManager(databaseFile)
  onTestCleanup(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await agentProcesses.close()
  })
  const gitDelivery = new GitDeliveryManager()
  const mergeCalls: unknown[][] = []
  const mergeConflictCalls: { operation: string; args: unknown[] }[] = []
  const pushCalls: unknown[][] = []
  const commitPathCalls: unknown[][] = []
  const pullCalls: unknown[][] = []
  const mergeState = {
    behind: 0,
    conflict: false,
    validationFailure: false,
    finish: undefined as (() => void) | undefined,
    files: [{
      path: 'src/conflicted.ts', status: 'both_modified' as const, stages: [1, 2, 3] as (1 | 2 | 3)[], support: 'text' as const,
      contents: '<<<<<<< HEAD\ntarget\n=======\nsource\n>>>>>>> task\n', contentsHash: '1'.repeat(64)
    }]
  }
  onTestCleanup(() => { mergeState.finish?.() })
  const delivery = Object.assign(gitDelivery, {
    async getPullRequestPreview() {
      return { sourceBranch: 'task', targetBranch: 'main', sourceCommit: 'a'.repeat(40), targetCommit: 'b'.repeat(40), remoteTargetCommit: 'c'.repeat(40), repository: 'developer/project', remote: 'origin', commitCount: 2 }
    },
    async pushPullRequestBranch(...args: unknown[]) { pushCalls.push(args) },
    async merge(...args: unknown[]) {
      mergeCalls.push(args)
      if (mergeState.conflict) return {
        status: 'conflicted', repositoryRoot: testHome, mergeHeadCommit: GitDeliveryManager.currentHeadCommit(),
        conflictedFiles: ['src/conflicted.ts']
      }
      await new Promise<void>((resolve) => { mergeState.finish = resolve })
      return { status: 'merged', commit: 'd'.repeat(40) }
    },
    async validateMergeConflict(_path: string, conflict: Task['mergeConflict']) {
      if (mergeState.validationFailure) throw new Error('The paused merge no longer matches this task.')
      return conflict?.conflictedFiles ?? []
    },
    async getMergeConflict(...args: unknown[]) {
      mergeConflictCalls.push({ operation: 'load', args })
      const conflict = args[1] as NonNullable<Task['mergeConflict']>
      return { id: conflict.id, taskId: conflict.taskId, sourceBranch: conflict.sourceBranch, targetBranch: conflict.targetBranch, requestedAction: conflict.requestedAction, files: mergeState.files, canComplete: mergeState.files.length === 0 }
    },
    async saveMergeConflictFile(...args: unknown[]) {
      mergeConflictCalls.push({ operation: 'save', args })
      const conflict = args[1] as NonNullable<Task['mergeConflict']>
      const contents = args[3] as string
      mergeState.files = contents.includes('<<<<<<<') ? [{ ...mergeState.files[0], contents, contentsHash: '2'.repeat(64) }] : []
      return { id: conflict.id, taskId: conflict.taskId, sourceBranch: conflict.sourceBranch, targetBranch: conflict.targetBranch, requestedAction: conflict.requestedAction, files: mergeState.files, canComplete: mergeState.files.length === 0 }
    },
    async completeMergeConflict(...args: unknown[]) {
      mergeConflictCalls.push({ operation: 'complete', args })
      if (mergeState.files.length) throw new Error('Resolve all merge conflicts before completing the merge')
      return 'e'.repeat(40)
    },
    async abortMergeConflict(...args: unknown[]) {
      mergeConflictCalls.push({ operation: 'abort', args })
    },
    async getPushPreview(_path: string, targetBranch: string) {
      return {
        targetBranch, targetCommit: 'b'.repeat(40), remote: 'origin',
        remoteTargetCommit: 'c'.repeat(40), remoteUrlHash: 'f'.repeat(64)
      }
    },
    async push(...args: unknown[]) { pushCalls.push(args) },
    async getSyncStatus() {
      return { branch: 'main', localCommit: 'b'.repeat(40), remoteCommit: 'c'.repeat(40), ahead: 0, behind: mergeState.behind, overlappingPaths: [] }
    },
    async pull(...args: unknown[]) {
      pullCalls.push(args)
      mergeState.behind = 0
    },
    async squashMergedCommit() { return '8'.repeat(40) },
    async commitPaths(...args: unknown[]) {
      commitPathCalls.push(args)
      return '9'.repeat(40)
    }
  })
  const context = {
    store,
    agentProcesses: agentProcesses as unknown as RealAgentProcessManager,
    gitDelivery: delivery as unknown as RealGitDeliveryManager,
    send: (channel: string, payload: unknown) => {
      notifications.push({ channel, payload })
      if (channel === 'task:event') events.push(payload as TaskEvent)
    }
  }
  const taskEvents = registerTaskEvents(context)
  const completion = createTaskCompletion(context, taskEvents.recordSystemEvent)
  const execution = registerTaskExecution({ ...context, recordSystemEvent: taskEvents.recordSystemEvent }, completion)
  const reviewContext = { ...context, ...execution, recordSystemEvent: taskEvents.recordSystemEvent, requireFinishedTask: execution.requireFinishedTask }
  registerTaskHandlers(rendererIpc, { ...context, ...taskEvents, ...execution })
  registerSteeringHandlers(rendererIpc, { ...context, ...taskEvents, ...execution })
  registerReviewHandlers(rendererIpc, reviewContext)
  const credentials = new GitHubCredentials(join(testHome, 'github-token.enc'), {
    isEncryptionAvailable: () => true,
    encryptString: () => Buffer.from('encrypted'),
    decryptString: () => 'test-token'
  })
  const client = new GitHubClient(async (url, options) => {
    if (String(url).endsWith('/user')) return Response.json({ type: 'User', login: 'developer' })
    if (options?.method !== 'POST') return Response.json([])
    const body = JSON.parse(options.body as string)
    return Response.json({ number: 7, html_url: 'https://github.com/developer/project/pull/7', title: body.title, body: body.body, user: { login: 'developer' }, head: { ref: body.head }, base: { ref: body.base } }, { status: 201 })
  })
  let prRefreshes = 0
  let credentialRefreshes = 0
  registerGitHubHandlers(rendererIpc, {
    ...reviewContext, credentials, client,
    refreshPullRequests: () => { prRefreshes += 1 },
    githubCredentialsChanged: () => { credentialRefreshes += 1 }
  })
  registerWorkspaceHandlers(rendererIpc, store, context.send)
  registerSettingsHandlers(rendererIpc, context.store, new WallpaperLibrary(testHome))
  registerAgentHandlers(rendererIpc, store, createAgentUpdates({ run: async () => null }))
  registerProjectHandlers(rendererIpc, { ...context, stopTask: execution.stopTask, deferTaskCleanup: execution.deferTaskCleanup, skipTaskCleanup: execution.skipTaskCleanup,
    ...(cloneRepository ? { cloneRepository } : {}) })
  const call = (name: string, input?: unknown): any => handlers.get(name)!(rendererEvent, name === 'settings:set' ? { workspaceId: 'default', patch: input } : input)
  const tick = async (): Promise<void> => {
    for (let index = 0; index < 8; index++) await new Promise((resolve) => setImmediate(resolve))
  }

  return {
    databaseFile, taskEvents, store, tasks, trackers, events, notifications, project, agentProcesses,
    gitDelivery, delivery, mergeCalls, mergeConflictCalls, pushCalls, pullCalls, commitPathCalls, mergeState,
    credentials, client, call, tick,
    get prRefreshes() { return prRefreshes },
    get credentialRefreshes() { return credentialRefreshes }
  }
}

test('runs every issue unattended and finishes ready to ship', async () => {
  const { store, trackers, events, project, agentProcesses, call, tick } = setupIpc()
  const task: Task = await call('tasks:start', {
    projectId: project.id,
    agentId: 'codex',
    prompt: 'Complete this task unattended'
  })
  await tick()
  const issue = {
    key: 'first', title: 'First change', description: 'Make the first change', labels: [],
    priority: 'medium' as const, dependencies: [], checklist: ['Verify change'], validation: 'Run focused test'
  }
  agentProcesses.plan(task.id, [issue, { ...issue, key: 'second', title: 'Second change', dependencies: ['first'] }])
  await tick()

  const firstIssueId = store.getTaskExecution(task.id)!.currentIssueId!
  agentProcesses.finishTurn(task.id, 'First change ready for review')
  await tick()

  expect(trackers.get(task.id)!.items.find((item) => item.id === firstIssueId)?.status).toBe('complete')
  expect(store.getTaskExecution(task.id)).toMatchObject({ phase: 'working' })
  const secondIssueId = store.getTaskExecution(task.id)!.currentIssueId!
  expect(secondIssueId).not.toBe(firstIssueId)
  expect(agentProcesses.isRunning(task.id)).toBe(true)

  agentProcesses.finishTurn(task.id, 'Second change ready for review')
  await tick()

  expect(trackers.get(task.id)!.items.find((item) => item.id === secondIssueId)?.status).toBe('complete')
  expect(store.getTaskExecution(task.id)?.phase).toBe('complete')
  expect(store.getTask(task.id)).toMatchObject({
    status: 'succeeded',
    deliveryStatus: 'reviewable'
  })
  expect(events.filter((event) => event.text.includes('Completed issue'))).toHaveLength(2)

  const commentedTask: Task = await call('tasks:start', {
    projectId: project.id,
    agentId: 'codex',
    prompt: 'Keep going when notes are pending'
  })
  await tick()
  agentProcesses.plan(commentedTask.id, [issue])
  await tick()
  const commentedIssueId = store.getTaskExecution(commentedTask.id)!.currentIssueId!
  store.addComment({
    id: randomUUID(),
    taskId: commentedTask.id,
    file: 'src/change.ts',
    side: 'additions',
    lineNumber: 1,
    body: 'Review this before continuing',
    createdAt: Date.now(),
    sentAt: null
  })
  agentProcesses.finishTurn(commentedTask.id, 'Commented change ready for review')
  await tick()

  expect(store.getTaskExecution(commentedTask.id)?.phase).toBe('complete')
  expect(trackers.get(commentedTask.id)!.items.find((item) => item.id === commentedIssueId)?.status).toBe('complete')
  expect(store.getComments(commentedTask.id).filter((comment) => comment.sentAt === null)).toHaveLength(1)
})

test('persists task ownership before preparation and retains it when selection changes', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  onTestCleanup(() => release())
  const { store, call, project, tick, agentProcesses, delivery } = setupIpc()
  const prepareBranch = delivery.prepareBranch.bind(delivery)
  vi.spyOn(delivery, 'prepareBranch').mockImplementation(async (...input) => {
    await gate
    return prepareBranch(...input)
  })
  const work = store.createWorkspace('Work')
  const personal = store.createWorkspace('Personal')
  store.addProject(project, work.id)
  store.selectWorkspace(work.id)
  const pending = call('tasks:start', { workspaceId: work.id, projectId: project.id, agentId: 'codex', prompt: 'Work task' })
  expect(store.getTasks(work.id)).toHaveLength(1)
  expect(agentProcesses.starts).toHaveLength(0)
  store.selectWorkspace(personal.id)
  expect(call('tasks:list')).toEqual([])
  await expect(call('tasks:start', { workspaceId: work.id, projectId: project.id, agentId: 'codex', prompt: 'Stale request' })).rejects.toThrow(/Workspace changed/)
  expect(store.getTasks()).toHaveLength(1)
  release()
  const task: Task = await pending
  await tick()
  expect(task.workspaceId).toBe(work.id)
  expect(agentProcesses.starts[0].workspace.workspaceId).toBe(work.id)
  agentProcesses.emit('usage', { taskId: task.id, inputTokens: 2, outputTokens: 1, cachedTokens: 0, totalTokens: 3, costUsd: null })
  expect(store.getTask(task.id)?.totalTokens).toBe(3)
  expect(call('tasks:list')).toEqual([])
  store.addProject(project, work.id)
  store.selectWorkspace(work.id)
  expect(call('tasks:list').map((entry: Task) => entry.id)).toEqual([task.id])
})

test('requires isolated Work tasks and routes their selected base', async () => {
  const { store, call, project, tick, gitDelivery } = setupIpc()
  const prepare = vi.spyOn(gitDelivery, 'prepareBranch')
  const resolveBase = vi.spyOn(gitDelivery, 'resolveWorktreeBase')

  expect(() => call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Invalid', checkoutMode: 'shared' }))
    .toThrow(/checkoutMode/)
  await expect(call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Invalid', checkoutMode: 'local', startBase: 'origin/main' }))
    .rejects.toThrow(/Local checkout tasks cannot choose a worktree start base/)

  const based: Task = await call('tasks:start', {
    projectId: project.id, agentId: 'codex', prompt: 'Use remote base', startBase: 'origin/main'
  })
  await tick()
  expect(resolveBase).toHaveBeenCalledWith(project.path, 'origin/main')
  expect(prepare).toHaveBeenCalledWith(project.path, based.id, expect.any(Function), {
    commit: 'base-origin/main', branch: 'origin/main'
  })
  expect(store.getTask(based.id)).toMatchObject({ checkoutMode: 'worktree', startBase: 'origin/main', baseBranch: 'origin/main' })
})

test('rejects malformed IPC requests before accessing dependencies or files', async () => {
  const { store, delivery, agentProcesses, credentials, client, call, project } = setupIpc()
  // Any dependency access means a malformed request escaped the IPC contract.
  const touched: string[] = []
  const restore: (() => void)[] = []
  const watch = (name: string, target: object): void => {
    const record = target as Record<string, unknown>
    const keys = new Set([...Object.getOwnPropertyNames(target), ...Object.getOwnPropertyNames(Object.getPrototypeOf(target))])
    for (const key of keys) {
      if (key === 'constructor' || typeof record[key] !== 'function') continue
      const original = record[key]
      const own = Object.hasOwn(record, key)
      record[key] = () => { touched.push(`${name}.${key}`); throw new Error('Unexpected dependency access') }
      restore.push(() => { if (own) record[key] = original; else delete record[key] })
    }
  }
  const files = (): [string, string][] => readdirSync(testHome, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => { const path = join(entry.parentPath, entry.name); return [path, readFileSync(path).toString('base64')] })
  const beforeFiles = files()
  for (const [name, target] of Object.entries({ store, delivery, agentProcesses, credentials, client })) watch(name, target)
  const warnings: unknown[][] = []
  const warn = console.warn
  console.warn = (...args) => { warnings.push(args) }
  const invalidRequest = async (channel: string, payload: unknown): Promise<void> => {
    await expect(async () => call(channel, payload), channel).rejects.toThrow(/Invalid IPC request/)
  }
  const update = { id: project.id, monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false }
  const comment = { taskId: 'task', file: 'src/file.ts', side: 'additions', lineNumber: 1, body: 'Review' }
  const validPreview = { sourceBranch: 'task', targetBranch: 'main', sourceCommit: 'a'.repeat(40), targetCommit: 'b'.repeat(40), commitCount: 1 }
  try {
    for (const channel of handlers.keys()) {
      for (const payload of [null, [], 42, true]) await invalidRequest(channel, payload)
    }
    for (const key of ['path', 'name', 'createdAt', 'gitPlatform', '__proto__']) {
      await invalidRequest('projects:update', { ...update, [key]: '/outside' })
    }
    for (const value of [NaN, Infinity, -Infinity, -1, '2']) {
      await invalidRequest('projects:update', { ...update, monthlyTokenLimit: value })
      await invalidRequest('projects:update', { ...update, monthlyCostLimitUsd: value })
    }
    await invalidRequest('projects:update', { ...update, monthlyTokenLimit: 1.5 })
    await invalidRequest('projects:update', { ...update, finishOnPush: 1 })
    for (const payload of [
      {}, { projectId: '../project' }, { projectId: '/outside' }, { projectId: '' },
      { projectId: project.id, path: '/outside' }, { projectId: project.id, query: '../outside' },
      { projectId: project.id, limit: 1_000_000 }
    ]) await invalidRequest('projects:files', payload)
    for (const channel of ['projects:remove', 'projects:reveal', 'projects:git-init', 'tasks:delete', 'tasks:cancel', 'tasks:issues', 'comments:send']) {
      for (const id of ['', ' ', '../project', 'x'.repeat(129)]) await invalidRequest(channel, id)
    }
    for (const patch of [{ taskId: 'task', issueId: '' }, { taskId: 'task', issueId: 42 }, { taskId: 'task', issueId: 'ok', extra: 1 }]) {
      await invalidRequest('tasks:issue-diff', patch)
    }
    for (const patch of [{ taskId: '' }, { taskId: 'task', push: 'yes' }, { taskId: 'task', message: 42 }, { taskId: 'task', extra: 1 }]) {
      await invalidRequest('tasks:ship', patch)
    }
    for (const patch of [{ side: 'left' }, { lineNumber: 0 }, { lineNumber: NaN }, { lineNumber: 1.5 }, { file: '/etc/passwd' }, { file: '../outside' }, { file: 'a/../b' }, { file: 'C:\\outside' }, { file: '' }, { body: ' ' }, { body: 'x'.repeat(20_001) }]) {
      await invalidRequest('comments:add', { ...comment, ...patch })
    }
    for (const patch of [{ defaultAgentId: null }, { keybindings: [] }, { keybindings: { toggleSidebar: 'x' } }, { diffThemes: { dark: 'bad theme', light: 'github-light' } }, { unexpected: true }]) await invalidRequest('settings:set', patch)
    for (const patch of [{ prompt: ' ' }, { prompt: 'x'.repeat(100_001) }, { style: 'chat' }, { model: [] }, { reasoningEffort: 42 }]) await invalidRequest('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Task', ...patch })
    await invalidRequest('tasks:issues', { taskId: 'task', projectPath: '/outside', parentIssueId: 'other' })
    await invalidRequest('tasks:steer', { taskId: 'task', message: ' ' })
    for (const patch of [{ commitCount: NaN }, { commitCount: -1 }, { sourceCommit: '--exec' }, { targetBranch: '-f' }]) await invalidRequest('tasks:approve', { taskId: 'task', preview: { ...validPreview, ...patch } })
    await invalidRequest('github:open-pr', { taskId: 'task', preview: null, title: 'Title', description: '' })
    await invalidRequest('github:draft-pr-field', { taskId: 'task', field: 'command', title: '', description: '' })
    await invalidRequest('tasks:draft-commit-message', { taskId: 'task', message: 42 })
    await invalidRequest('tasks:commit-local', { taskId: 'task', push: 'yes' })
    await invalidRequest('github:set-token', 'x'.repeat(1025))
    expect(touched, 'Invalid requests cannot reach store, terminal, Git, credentials, filesystem openers or agents').toStrictEqual([])
    expect(files(), 'Invalid requests leave filesystem contents unchanged').toStrictEqual(beforeFiles)
  } finally {
    console.warn = warn
    for (const reset of restore) reset()
  }
})

test('updates projects, validates task references and selects supported agents and settings', async () => {
  const { store, project, call } = setupIpc()
  const update = { id: project.id, monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false }
  const comment = { taskId: 'task', file: 'src/file.ts', side: 'additions', lineNumber: 1, body: 'Review' }
  const projectSettings = { ...update, monthlyTokenLimit: 5000, monthlyCostLimitUsd: 12.5, finishOnPush: true }
  expect(call('projects:update', projectSettings)).toStrictEqual({ ...project, ...projectSettings })
  expect(call('projects:update', { id: project.id, monthlyTokenLimit: null })).toStrictEqual({ ...project, ...projectSettings, monthlyTokenLimit: null })
  expect(call('projects:update', { id: project.id, finishOnPush: false })).toStrictEqual({ ...project, ...projectSettings, monthlyTokenLimit: null, finishOnPush: false })
  // Defense in depth: even a non-IPC caller cannot smuggle extra database columns.
  store.updateProject(project.id, { ...update, id: 'replacement', path: '/outside', name: 'Changed', createdAt: 99 } as typeof update)
  expect(store.getProjects()).toStrictEqual([project])
  expect(await call('projects:reveal', project.id)).toBe(project.path)
  expect(() => call('projects:reveal', 'missing')).toThrow(/Project not found/)
  expect(() => call('comments:add', { ...comment, taskId: 'missing' })).toThrow(/Task not found/)

  expect(titleFor('  First line\nSecond line')).toBe('First line')
  expect(titleFor(' \n ')).toBe('Untitled task')
  expect(titleFor('a'.repeat(72))).toBe('a'.repeat(72))
  expect(titleFor('a'.repeat(73))).toBe(`${'a'.repeat(69)}...`)
  expect(call('projects:list')).toStrictEqual([project])
  expect(call('agents:list').map((agent: { id: string }) => agent.id)).toStrictEqual(['codex', 'openrouter', 'claude', 'antigravity'])
  for (const options of [{ checkoutMode: 'worktree' }, { kind: 'session' }]) {
    await expect(call('tasks:start', { projectId: project.id, agentId: 'antigravity', prompt: 'Test', ...options })).rejects.toThrow(/local text tasks only/)
  }
  expect(() => call('agents:models', { agentId: 'missing' })).toThrow(/Unknown agent/)
  expect(() => call('agents:models', { agentId: 'opencode' })).toThrow(/Unknown agent/)
  await expect(call('tasks:start', { projectId: project.id, agentId: 'opencode', prompt: 'Unsupported agent' })).rejects.toThrow(/Unknown agent/)
  store.setSettings({ defaultAgentId: 'opencode', defaultModel: 'old-model' })
  const fallbackSettings = call('settings:get')
  expect(fallbackSettings.defaultAgentId).toBe('codex')
  expect(fallbackSettings.defaultModel).toBe('')
  expect(call('agents:list')[0].defaultModel).toBeUndefined()
  expect(call('settings:set', { caffeineMode: false }).defaultAgentId).toBe('codex')
  const codexSettings = call('settings:set', { defaultAgentId: 'codex', defaultModel: 'selected-model' })
  expect(codexSettings.defaultAgentId).toBe('codex')
  expect(codexSettings.defaultModel).toBe('selected-model')
})

test('browses server folders and adds an existing folder in place', async () => {
  const { call } = setupIpc()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-browse-')))
  onTestCleanup(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'Zulu'))
  mkdirSync(join(root, 'alpha', '.git'), { recursive: true })
  mkdirSync(join(root, '.hidden'))
  writeFileSync(join(root, 'file.txt'), 'not a directory')
  await expect(call('projects:browse', { path: 'relative/path' })).rejects.toThrow(/must be absolute/)
  await expect(call('projects:browse', { path: join(root, 'file.txt') })).rejects.toThrow(/must be a directory/)
  await expect(call('projects:browse', { path: root })).resolves.toEqual({
    path: root,
    parent: join(root, '..'),
    directories: [
      { name: 'alpha', path: join(root, 'alpha'), repository: true },
      { name: 'Zulu', path: join(root, 'Zulu'), repository: false }
    ],
    truncated: false
  })
  const project: Project = await call('projects:add', { path: join(root, 'alpha', '..', 'alpha') })
  expect(project).toMatchObject({ name: 'alpha', path: join(root, 'alpha') })
  expect(existsSync(join(root, 'alpha', '.git'))).toBe(true)
})

test('clones HTTPS repositories into the selected workspace', async () => {
  const clones: { url: string; destination: string }[] = []
  const { store, call } = setupIpc(async (url, destination) => {
    clones.push({ url, destination })
    writeFileSync(join(destination, 'README.md'), '# Cloned')
  })
  const workspace = await call('workspaces:create', 'Remote projects')
  await call('workspaces:select', workspace.id)
  const project: Project = await call('projects:clone', { url: 'https://github.com/acme/remote-app.git' })
  const destination = join(store.getWorkspaceDirectory(workspace.id), 'projects', 'remote-app')
  expect(project).toMatchObject({ name: 'remote-app', path: destination })
  expect(clones).toEqual([{ url: 'https://github.com/acme/remote-app.git', destination }])
  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe('# Cloned')
  expect(store.getProjects(workspace.id)).toContainEqual(project)
})

test('rejects unsafe clone URLs and removes failed clone destinations', async () => {
  const calls: string[] = []
  const { store, call } = setupIpc(async (_url, destination) => {
    calls.push(destination)
    writeFileSync(join(destination, 'partial'), 'partial clone')
    throw new Error('Clone unavailable')
  })
  for (const url of [
    'http://github.com/acme/repo.git',
    'https://token@github.com/acme/repo.git',
    'https://github.com/acme/repo.git?ref=main',
    'file:///tmp/repo',
    'not a URL'
  ]) await expect(call('projects:clone', { url })).rejects.toThrow(/HTTPS Git repository URL/)
  expect(calls).toEqual([])
  const destination = join(store.getWorkspaceDirectory('default'), 'projects', 'repo')
  await expect(call('projects:clone', { url: 'https://github.com/acme/repo.git' })).rejects.toThrow('Clone unavailable')
  expect(calls).toEqual([destination])
  expect(existsSync(destination)).toBe(false)
  expect(store.getProjects()).toStrictEqual([expect.objectContaining({ id: 'project' })])
})

test('runs local checkout tasks directly without issue plans', async () => {
  const { store, project, agentProcesses, delivery, call, tick, commitPathCalls } = setupIpc()
  const prepareBranch = vi.spyOn(delivery, 'prepareBranch')
  const getWorkingTreeDiff = vi.spyOn(delivery, 'getWorkingTreeDiff')

  const local: Task = await call('tasks:start', {
    checkoutMode: 'local', projectId: project.id, agentId: 'codex', prompt: 'Explain the current architecture or make a focused change'
  })
  await tick()
  expect(store.getTask(local.id)).toMatchObject({ checkoutMode: 'local', cwd: project.path, deliveryStatus: 'unavailable' })
  expect(call('tasks:issues', local.id)).toBeNull()
  expect(agentProcesses.starts.at(-1)).toMatchObject({
    taskId: local.id, cwd: project.path, issueTracker: false
  })
  expect(agentProcesses.starts.at(-1).prompt).toContain('Answer or complete the request directly')
  expect(prepareBranch).not.toHaveBeenCalled()
  agentProcesses.emit('session', { taskId: local.id, sessionId: 'local-session' })
  agentProcesses.finishTurn(local.id, 'Architecture answer')
  await tick()
  expect(store.getTask(local.id)?.status).toBe('succeeded')
  expect(store.getTask(local.id)?.deliveryStatus).toBe('no_changes')
  expect(store.getTaskExecution(local.id)?.phase).toBe('complete')

  await call('tasks:steer', { taskId: local.id, message: 'Make the focused change' })
  expect(agentProcesses.starts.at(-1)).toMatchObject({
    taskId: local.id, cwd: project.path, issueTracker: false, resumeSessionId: 'local-session'
  })
  expect(store.getTask(local.id)?.branchName).toBeUndefined()
  const parallelQuick: Task = await call('tasks:start', {
    checkoutMode: 'local', projectId: project.id, agentId: 'codex', prompt: 'Run another local task'
  })
  await tick()
  expect(store.getTask(parallelQuick.id)).toMatchObject({ cwd: project.path, checkoutMode: 'local', status: 'running' })
  await expect(call('projects:checkout', { projectId: project.id, branchName: 'main' })).rejects.toThrow('active task using this project checkout')
  agentProcesses.finishTurn(local.id, 'Focused change complete', 0, ['src/local.ts'])
  await tick()
  expect(store.getTask(local.id)).toMatchObject({
    status: 'succeeded', deliveryStatus: 'reviewable', reviewPaths: ['src/local.ts'],
    filesChanged: 1, additions: 1, deletions: 1
  })
  expect(getWorkingTreeDiff).toHaveBeenLastCalledWith(project.path, ['src/local.ts'])
  expect((await call('tasks:diff', local.id)).patch).toContain('src/local.ts')
  expect(prepareBranch).not.toHaveBeenCalled()
  await expect(async () => call('tasks:commit-local', { taskId: local.id, push: false, message: ' ' })).rejects.toThrow(/Invalid IPC request/)
  const committed: Task = await call('tasks:commit-local', { taskId: local.id, push: false, message: 'test: scoped local commit' })
  expect(commitPathCalls).toEqual([[project.path, ['src/local.ts'], 'test: scoped local commit']])
  expect(committed).toMatchObject({ deliveryStatus: 'approved', headCommit: '9'.repeat(40) })
  call('tasks:settle', local.id)
  expect(store.getTask(local.id)?.settledAt).toBeTypeOf('number')
})

test('starts sessions in the current checkout and links tasks only to an existing parent', async () => {
  const { store, project, agentProcesses, call, tick } = setupIpc()
  const start = (input: Record<string, unknown>) => call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Plan the release', ...input })

  const session: Task = await start({ kind: 'session' })
  await tick()
  expect(store.getTask(session.id)).toMatchObject({ kind: 'session', checkoutMode: 'local', cwd: project.path, status: 'running' })
  expect(store.getTask(session.id)).not.toHaveProperty('branchName')
  expect(agentProcesses.starts.at(-1)).toMatchObject({ taskId: session.id, cwd: project.path, issueTracker: false })
  expect(store.getTask((await start({ kind: 'session', checkoutMode: 'local' })).id)).toMatchObject({ kind: 'session', checkoutMode: 'local' })

  await expect(start({ kind: 'session', checkoutMode: 'worktree' })).rejects.toThrow('Sessions run in the current checkout')
  await expect(start({ kind: 'session', crew: { pattern: 'single', workflow: { roles: {}, maxRounds: 1 } } })).rejects.toThrow('Sessions cannot run a crew')
  await expect(start({ parentTaskId: 'missing' })).rejects.toThrow('Parent task not found')
  expect(() => start({ kind: 'chat' })).toThrow(/kind/)
  expect(() => start({ parentTaskId: 'not a task id' })).toThrow(/parentTaskId/)
  expect(store.getTasks().filter((task) => task.kind === 'session')).toHaveLength(2)

  const child: Task = await start({ parentTaskId: session.id, prompt: 'Fix the parser' })
  await tick()
  expect(store.getTask(child.id)).toMatchObject({ parentTaskId: session.id, checkoutMode: 'worktree' })
  expect(store.getTask(child.id)).not.toHaveProperty('kind')
  expect(store.getTask((await start({ kind: 'task' })).id)).not.toHaveProperty('kind')
})

test('starts isolated tasks in a project without Git', async () => {
  const { store, project, agentProcesses, call, tick, gitDelivery } = setupIpc()
  GitDeliveryManager.repository = false
  const prepare = vi.spyOn(gitDelivery, 'prepareBranch')
  const task: Task = await call('tasks:start', {
    checkoutMode: 'worktree', projectId: project.id, agentId: 'codex', prompt: 'Create a new app'
  })
  await tick()
  expect(prepare).toHaveBeenCalledWith(project.path, task.id, expect.any(Function), undefined)
  expect(store.getTask(task.id)).toMatchObject({ status: 'running', deliveryStatus: 'working', branchName: 'task' })
  expect(agentProcesses.starts[0]).toMatchObject({ taskId: task.id, issueTracker: true })
  GitDeliveryManager.repository = true
})

test('retries a task that failed before creating its first branch', async () => {
  const { store, project, call, tick, gitDelivery } = setupIpc()
  GitDeliveryManager.repository = false
  const prepare = vi.spyOn(gitDelivery, 'prepareBranch').mockRejectedValueOnce(new Error('Preparation interrupted'))
  const task: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Create an app' })
  await tick()
  expect(store.getTask(task.id)).toMatchObject({ status: 'pending', deliveryStatus: 'failed' })
  await call('tasks:steer', { taskId: task.id, message: 'Try again' })
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(store.getTask(task.id)).toMatchObject({ status: 'running', deliveryStatus: 'working', branchName: 'task' })
  GitDeliveryManager.repository = true
})

test('executes issues, reviews, handles credentials and PRs, approves and guards deletion', async () => {
  const comment = { taskId: 'task', file: 'src/file.ts', side: 'additions', lineNumber: 1, body: 'Review' }
  const fixture = setupIpc()
  const { taskEvents, store, tasks, events, notifications, project, agentProcesses, gitDelivery, mergeCalls, mergeConflictCalls, pushCalls, pullCalls, mergeState, call, tick } = fixture
  const task: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', model: 'chosen-model', reasoningEffort: 'high', prompt: 'Task title\nDetails' })
  await tick()
  expect(task.title).toBe('Task title')
  expect(agentProcesses.starts.length).toBe(1)
  await expect(call('tasks:approve', { taskId: task.id, preview: await gitDelivery.getMergePreview(testHome, 'task') })).rejects.toThrow(/not finished/)
  await expect(call('tasks:merge-preview', task.id)).rejects.toThrow(/not finished/)
  await expect(call('github:pr-preview', task.id)).rejects.toThrow(/not finished/)
  expect(() => call('github:open-pr-url', 'file:///etc/passwd')).toThrow(/Invalid GitHub PR URL/)
  const issue = { key: 'first', title: 'Change', description: 'One change', labels: [], priority: 'medium' as const, dependencies: [], checklist: ['Test'], validation: 'Run test' }
  agentProcesses.plan(task.id, [issue, { ...issue, key: 'second', dependencies: ['first'] }])
  await tick()
  expect(agentProcesses.starts.length).toBe(2)
  expect(agentProcesses.starts[1].reasoningEffort, 'Implementation inherits the original task effort').toBe('high')
  expect(store.getTaskExecution(task.id)?.reasoningEffort).toBe('high')
  agentProcesses.emit('session', { taskId: task.id, sessionId: 'session' })
  agentProcesses.emit('usage', { taskId: task.id, inputTokens: 5, outputTokens: 2, cachedTokens: 0, totalTokens: 7, costUsd: 0.1 })
  agentProcesses.emit('usage', { taskId: task.id, inputTokens: 6, outputTokens: 2, cachedTokens: 0, totalTokens: 8, costUsd: 0.2 })
  agentProcesses.completeIssue(task.id)
  await tick()
  expect(agentProcesses.starts.length).toBe(3)
  expect(tasks.get(task.id)?.status).toBe('running')
  expect(tasks.get(task.id)?.totalTokens, 'Usage events are snapshots within one process').toBe(8)
  agentProcesses.emit('usage', { taskId: task.id, inputTokens: 2, outputTokens: 1, cachedTokens: 0, totalTokens: 3, costUsd: null })
  agentProcesses.completeIssue(task.id)
  await tick()
  expect(tasks.get(task.id)?.deliveryStatus).toBe('reviewable')
  expect(tasks.get(task.id)?.totalTokens, 'Usage accumulates across sequential processes').toBe(11)
  expect(tasks.get(task.id)?.costUsd).toBe(0.2)
  expect(tasks.get(task.id)?.headCommit).toMatch(/^[0-9a-f]{40}$/)
  expect((await call('tasks:diff', task.id)).patch).toBe(`base..${tasks.get(task.id)?.headCommit}`)

  expect(() => call('comments:add', { taskId: task.id, body: ' ' })).toThrow(/Invalid IPC request/)
  const draft: TaskComment[] = call('comments:add', { taskId: task.id, file: 'file.ts', side: 'additions', lineNumber: 9, body: ' Fix this ' })
  expect(draft[0].body).toBe('Fix this')
  const otherTask = { ...task, id: 'other-task' }
  store.addTask(otherTask)
  expect(() => call('comments:remove', { taskId: otherTask.id, id: draft[0].id })).toThrow(/does not belong/)
  expect(store.getComments(task.id)).toStrictEqual(draft)
  const otherDraft = call('comments:add', { ...comment, taskId: otherTask.id })
  expect(call('comments:remove', { taskId: otherTask.id, id: otherDraft[0].id })).toStrictEqual([])
  expect(store.getComments(task.id)).toStrictEqual(draft)
  store.deleteTaskCascade(otherTask.id)
  const followup = await call('comments:send', task.id)
  await tick()
  expect(followup.task.status).toBe('running')
  expect(followup.comments[0].sentAt).toBeTruthy()
  expect(agentProcesses.starts.at(-1).resumeSessionId).toBe('session')
  expect(agentProcesses.starts.at(-1).reasoningEffort).toBe('high')
  agentProcesses.finishTurn(task.id)
  await tick()
  expect(tasks.get(task.id)?.deliveryStatus, 'Review follow-ups finalize without replanning').toBe('reviewable')
  await expect(call('comments:send', task.id)).rejects.toThrow(/no comments/)
  expect(await call('github:credential-status')).toStrictEqual({ configured: false })
  expect(await call('github:set-token', 'test-token')).toStrictEqual({ configured: true, source: 'settings' })
  expect(JSON.stringify(store.getSettings()), 'Tokens stay out of ordinary settings').not.toContain('test-token')
  const prPreview = await call('github:pr-preview', task.id)
  expect(prPreview.account).toBe('developer')
  const taskUpdatesBeforePullRequest = notifications.filter((notification) => notification.channel === 'task:updated').length
  const pullRequest = await call('github:open-pr', { taskId: task.id, preview: prPreview, title: 'User PR title', description: 'User PR description' })
  expect(fixture.prRefreshes, 'Opening a PR schedules a status refresh').toBe(1)
  expect(store.getPullRequestsToRefresh().some((link) => link.taskId === task.id && link.number === 7), 'Persist the task association before refreshing').toBeTruthy()
  expect(pullRequest.number).toBe(7)
  expect(pullRequest.title).toBe('User PR title')
  expect(pullRequest.description).toBe('User PR description')
  expect(pushCalls.map((args) => args.slice(0, 2))).toStrictEqual([[testHome, prPreview]])
  expect(tasks.get(task.id)?.deliveryStatus, 'Opening a PR does not approve locally').toBe('reviewable')
  const pullRequestUpdates = notifications.filter((notification) => notification.channel === 'task:updated').slice(taskUpdatesBeforePullRequest)
  expect(pullRequestUpdates).toHaveLength(1)
  expect(pullRequestUpdates[0].payload).toMatchObject({
    id: task.id,
    pullRequest: { number: 7, url: 'https://github.com/developer/project/pull/7' }
  })
  expect(events.some((event) => event.text.includes(pullRequest.url))).toBeTruthy()
  const beforeCredentialRemoval = fixture.credentialRefreshes
  expect(await call('github:remove-token')).toStrictEqual({ configured: false })
  expect(fixture.credentialRefreshes, 'Removing credentials invalidates polling responses').toBe(beforeCredentialRemoval + 1)

  const preview = await call('tasks:merge-preview', task.id)
  expect(preview.sourceBranch).toBe('task')
  expect(preview.targetBranch).toBe('main')
  expect(preview.commitCount).toBe(1)
  mergeState.conflict = true
  const conflicted: Task = await call('tasks:approve', { taskId: task.id, preview })
  expect(conflicted.deliveryStatus).toBe('merge_conflict')
  expect(conflicted.mergeConflict).toMatchObject({
    taskId: task.id,
    workspaceId: task.workspaceId,
    projectId: task.projectId,
    repositoryRoot: testHome,
    sourceBranch: 'task',
    targetBranch: 'main',
    sourceCommit: preview.sourceCommit,
    targetCommit: preview.targetCommit,
    mergeHeadCommit: preview.sourceCommit,
    conflictedFiles: ['src/conflicted.ts'],
    requestedAction: 'merge'
  })
  expect(tasks.get(task.id)?.reviewedAt).toBe(undefined)
  expect(events.at(-1)?.text).toBe('Merge paused: 1 file conflict with main.')
  const conflictId = conflicted.mergeConflict!.id
  const snapshot = await call('tasks:merge-conflict', { taskId: task.id, conflictId })
  expect(snapshot).toMatchObject({ id: conflictId, taskId: task.id, targetBranch: 'main', canComplete: false })
  expect(snapshot.files[0]).toMatchObject({ path: 'src/conflicted.ts', status: 'both_modified', support: 'text' })
  expect(() => call('tasks:merge-conflict-fix-agent', { taskId: task.id, conflictId, extra: true })).toThrow(/Invalid IPC request/)
  const executionBeforeRepair = store.getTaskExecution(task.id)
  const failedRepair = call('tasks:merge-conflict-fix-agent', { taskId: task.id, conflictId })
  await tick()
  expect(agentProcesses.starts.at(-1)).toMatchObject({
    taskId: task.id,
    cwd: project.path,
    projectPath: project.path,
    model: 'chosen-model',
    reasoningEffort: 'high',
    resumeSessionId: 'session',
    issueTracker: false,
    prompt: mergeConflictRepairPrompt(conflicted.mergeConflict!, ['src/conflicted.ts'])
  })
  expect(agentProcesses.starts.at(-1)).not.toHaveProperty('issueId')
  await expect(call('tasks:merge-conflict-save', {
    taskId: task.id, conflictId, path: 'src/conflicted.ts', contents: 'resolved', expectedContentsHash: '1'.repeat(64)
  })).rejects.toThrow(/busy with merge-repair/)
  agentProcesses.finishTurn(task.id, 'Repair incomplete', 1)
  expect(await failedRepair).toMatchObject({ deliveryStatus: 'merge_conflict' })
  expect(store.getTaskExecution(task.id)).toStrictEqual(executionBeforeRepair)
  expect(events.at(-1)?.text).toContain('remains paused')

  const cancelledRepair = call('tasks:merge-conflict-fix-agent', { taskId: task.id, conflictId })
  await tick()
  expect(await call('tasks:cancel', task.id)).toBe(true)
  expect(await cancelledRepair).toMatchObject({ deliveryStatus: 'merge_conflict' })
  expect(tasks.get(task.id)?.status).toBe('succeeded')
  expect(events.at(-1)?.text).toContain('was cancelled')

  vi.spyOn(agentProcesses, 'startResumed').mockRejectedValueOnce(new Error('Repair dispatch failed'))
  await expect(call('tasks:merge-conflict-fix-agent', { taskId: task.id, conflictId })).rejects.toThrow('Repair dispatch failed')
  expect(tasks.get(task.id)?.deliveryStatus).toBe('merge_conflict')
  expect(events.at(-1)?.text).toContain('Could not start agent merge repair')
  expect(() => call('tasks:merge-conflict-save', {
    taskId: task.id, conflictId, path: '../outside.ts', contents: 'resolved', expectedContentsHash: '1'.repeat(64)
  })).toThrow(/Invalid IPC request/)
  expect(() => call('tasks:merge-conflict-save', {
    taskId: task.id, conflictId, path: 'src/conflicted.ts', contents: 'x'.repeat(MERGE_CONFLICT_MAX_FILE_BYTES + 1), expectedContentsHash: '1'.repeat(64)
  })).toThrow(/Invalid IPC request/)
  expect(() => call('tasks:merge-conflict-save', {
    taskId: task.id, conflictId, path: 'src/conflicted.ts', contents: 'resolved', expectedContentsHash: '1'.repeat(40)
  })).toThrow(/Invalid IPC request/)
  await expect(call('tasks:merge-conflict-complete', { taskId: task.id, conflictId })).rejects.toThrow(/Resolve all merge conflicts/)
  const stillConflicted = await call('tasks:merge-conflict-save', {
    taskId: task.id, conflictId, path: 'src/conflicted.ts', contents: '<<<<<<< HEAD\nnew target\n=======\nsource\n>>>>>>> task\n', expectedContentsHash: '1'.repeat(64)
  })
  expect(stillConflicted).toMatchObject({ canComplete: false, files: [{ contentsHash: '2'.repeat(64) }] })
  await expect(call('tasks:delete', task.id)).rejects.toThrow(/Abort the paused merge/)
  await expect(call('projects:remove', project.id)).rejects.toThrow(/Abort the paused task merge/)
  await expect(call('projects:checkout', { projectId: project.id, branchName: 'other' })).rejects.toThrow(/paused task merge/)
  expect(() => call('tasks:settle', task.id)).toThrow(/successful, reviewed/)
  const competitor = store.addTask({
    ...tasks.get(task.id)!, id: 'competing-task', branchName: 'competing-task',
    deliveryStatus: 'reviewable', mergeConflict: undefined
  })
  const competitorExecution = new TaskIssues(store).initialize(competitor.id, project.path)
  store.saveTaskExecution({ ...competitorExecution, phase: 'complete' })
  await expect(call('tasks:merge-preview', competitor.id)).rejects.toThrow(/Another task owns a paused merge/)
  mergeState.validationFailure = true
  await expect(call('tasks:merge-preview', competitor.id)).rejects.toThrow(/no longer matches/)
  mergeState.validationFailure = false
  store.deleteTaskCascade(competitor.id)
  const aborted: Task = await call('tasks:merge-conflict-abort', { taskId: task.id, conflictId })
  expect(aborted).toMatchObject({ deliveryStatus: 'reviewable', reviewedAt: undefined })
  expect(aborted.mergeConflict).toBeUndefined()
  expect(events.at(-1)?.text).toMatch(/Aborted the paused merge into main/)
  await expect(call('tasks:merge-conflict', { taskId: task.id, conflictId })).rejects.toThrow(/session changed/)
  const mergeAndPushPreview = await call('tasks:merge-and-push-preview', task.id)
  const pushConflict: Task = await call('tasks:merge-and-push', { taskId: task.id, preview: mergeAndPushPreview })
  expect(pushConflict.mergeConflict).toMatchObject({
    requestedAction: 'merge_and_push',
    pushPreview: {
      targetBranch: 'main',
      targetCommit: preview.targetCommit,
      remote: 'origin',
      remoteTargetCommit: 'c'.repeat(40),
      remoteUrlHash: 'f'.repeat(64)
    }
  })
  const pushConflictId = pushConflict.mergeConflict!.id
  await expect(call('tasks:merge-conflict-save', {
    taskId: task.id, conflictId: 'stale-session', path: 'src/conflicted.ts', contents: 'resolved\n', expectedContentsHash: '2'.repeat(64)
  })).rejects.toThrow(/session changed/)
  const resolved = await call('tasks:merge-conflict-save', {
    taskId: task.id, conflictId: pushConflictId, path: 'src/conflicted.ts', contents: 'resolved\n', expectedContentsHash: '2'.repeat(64)
  })
  expect(resolved).toMatchObject({ canComplete: true, files: [] })
  const manuallyApproved: Task = await call('tasks:merge-conflict-complete', { taskId: task.id, conflictId: pushConflictId })
  expect(manuallyApproved).toMatchObject({ deliveryStatus: 'approved', mergeConflict: undefined })
  expect(pushCalls.at(-1)?.slice(0, 3)).toStrictEqual([
    testHome,
    expect.objectContaining({ targetBranch: 'main', targetCommit: 'e'.repeat(40), remoteTargetCommit: 'c'.repeat(40) }),
    preview.sourceCommit
  ])
  expect(events.some((event) => event.text.includes(`Completed the paused merge of task into main at ${'e'.repeat(40)}`))).toBeTruthy()
  expect(mergeConflictCalls.map((call) => call.operation)).toStrictEqual([
    'load', 'load', 'load', 'load', 'complete', 'save', 'abort', 'save', 'complete'
  ])
  store.updateTask(task.id, { deliveryStatus: 'reviewable', mergeConflict: undefined })
  mergeState.files = [{
    path: 'src/conflicted.ts', status: 'both_modified', stages: [1, 2, 3], support: 'text',
    contents: '<<<<<<< HEAD\ntarget\n=======\nsource\n>>>>>>> task\n', contentsHash: '3'.repeat(64)
  }]
  const agentConflict: Task = await call('tasks:approve', { taskId: task.id, preview })
  const agentRepair = call('tasks:merge-conflict-fix-agent', { taskId: task.id, conflictId: agentConflict.mergeConflict!.id })
  await tick()
  mergeState.files = []
  agentProcesses.finishTurn(task.id, 'Merge repaired')
  const agentApproved: Task = await agentRepair
  expect(agentApproved).toMatchObject({ deliveryStatus: 'approved', mergeConflict: undefined })
  expect(store.getTaskExecution(task.id)).toStrictEqual(executionBeforeRepair)
  expect(events.some((event) => event.text.includes('Agent completed the paused merge of task into main'))).toBeTruthy()
  store.updateTask(task.id, { deliveryStatus: 'reviewable', mergeConflict: undefined, reviewedAt: undefined })
  mergeState.behind = 2
  mergeState.files = [{
    path: 'src/conflicted.ts', status: 'both_modified', stages: [1, 2, 3], support: 'text',
    contents: '<<<<<<< HEAD\ntarget\n=======\nsource\n>>>>>>> task\n', contentsHash: '4'.repeat(64)
  }]
  const startsBeforeShip = agentProcesses.starts.length
  const shipConflict: Task = await call('tasks:ship', { taskId: task.id, message: 'fix: ship it' })
  expect(shipConflict).toMatchObject({ deliveryStatus: 'merge_conflict', mergeConflict: { requestedAction: 'merge_and_push', shipMessage: 'fix: ship it' } })
  expect(pullCalls.at(-1)?.slice(0, 2), 'Ship pulls the target from origin before merging').toStrictEqual([
    project.path, { branch: 'main', localCommit: 'b'.repeat(40), remoteCommit: 'c'.repeat(40) }
  ])
  expect(events.some((event) => event.text.startsWith('Pulled main from origin before shipping'))).toBeTruthy()
  await tick()
  expect(agentProcesses.starts, 'Ship hands conflicts to the agent').toHaveLength(startsBeforeShip + 1)
  expect(agentProcesses.starts.at(-1).prompt).toBe(mergeConflictRepairPrompt(shipConflict.mergeConflict!, ['src/conflicted.ts']))
  expect(agentProcesses.starts.at(-1).prompt).toContain('Anvil pushes "main" to origin once the merge is complete.')
  const pushesBeforeRepair = pushCalls.length
  mergeState.files = []
  agentProcesses.finishTurn(task.id, 'Merge repaired')
  await tick()
  expect(tasks.get(task.id)).toMatchObject({ deliveryStatus: 'approved', shippedCommit: '8'.repeat(40) })
  expect(tasks.get(task.id)?.mergeConflict).toBeUndefined()
  expect(pushCalls, 'Anvil pushes after the agent repairs the merge').toHaveLength(pushesBeforeRepair + 1)
  store.updateTask(task.id, { deliveryStatus: 'reviewable', mergeConflict: undefined, reviewedAt: undefined })
  mergeState.files = [{
    path: 'src/conflicted.ts', status: 'both_modified', stages: [1, 2, 3], support: 'text',
    contents: '<<<<<<< HEAD\ntarget\n=======\nsource\n>>>>>>> task\n', contentsHash: '5'.repeat(64)
  }]
  const abortsBeforeFailedShip = mergeConflictCalls.filter((call) => call.operation === 'abort').length
  const failedShip: Task = await call('tasks:ship', { taskId: task.id, message: 'fix: ship it again' })
  expect(failedShip.deliveryStatus).toBe('merge_conflict')
  await tick()
  agentProcesses.finishTurn(task.id, 'Could not repair', 1)
  await tick()
  expect(tasks.get(task.id), 'A failed automatic repair never leaves the merge paused').toMatchObject({ deliveryStatus: 'reviewable' })
  expect(tasks.get(task.id)?.mergeConflict).toBeUndefined()
  expect(tasks.get(task.id)?.deliveryError).toMatch(/Could not resolve the merge conflicts.*ship again to retry/)
  expect(mergeConflictCalls.filter((call) => call.operation === 'abort')).toHaveLength(abortsBeforeFailedShip + 1)
  store.updateTask(task.id, { deliveryStatus: 'reviewable', mergeConflict: undefined, reviewedAt: undefined, deliveryError: undefined })
  mergeState.conflict = false
  const pendingApproval = call('tasks:approve', { taskId: task.id, preview })
  expect(tasks.get(task.id)?.deliveryStatus, 'Approval waits for Git to finish').toBe('reviewable')
  await expect(call('tasks:approve', { taskId: task.id, preview })).rejects.toThrow(/already busy/)
  await expect(call('tasks:delete', task.id)).rejects.toThrow(/merge attempt to finish/)
  await expect(call('projects:remove', project.id)).rejects.toThrow(/merge attempt to finish/)
  mergeState.finish!()
  const approved: Task = await pendingApproval
  expect(mergeCalls.map((args) => args.slice(0, 3))).toStrictEqual([
    [testHome, 'task', preview],
    [testHome, 'task', mergeAndPushPreview],
    [testHome, 'task', preview],
    [testHome, 'task', preview],
    [testHome, 'task', preview],
    [testHome, 'task', preview]
  ])
  expect(approved.deliveryStatus).toBe('approved')
  expect(approved.reviewedAt).toBeTruthy()
  await expect(call('tasks:merge-preview', task.id)).rejects.toThrow(/not awaiting review/)

  const startsBeforeFollowUp = agentProcesses.starts.length
  const pendingFollowUp = call('tasks:steer', { taskId: task.id, message: 'One more change' })
  call('tasks:delete', task.id)
  await expect(pendingFollowUp).rejects.toThrow(/Task was deleted/)
  await tick()
  expect(agentProcesses.starts.length, 'Deletion during reopen prevents a late agent start').toBe(startsBeforeFollowUp)
  const eventCount = events.length
  agentProcesses.emit('event', { id: randomUUID(), taskId: task.id, text: 'late output' })
  agentProcesses.emit('usage', { taskId: task.id, totalTokens: 100 })
  agentProcesses.emit('session', { taskId: task.id, sessionId: 'late' })
  taskEvents.recordSystemEvent(task.id, 'late system event')
  expect(events.length).toBe(eventCount)
  expect(tasks.has(task.id)).toBe(false)
})

test('blocks failed planning, cancels preparation and between issues, and forwards native effort', async () => {
  const { store, tasks, trackers, project, agentProcesses, call, tick } = setupIpc()
  const issue = { key: 'first', title: 'Change', description: 'One change', labels: [], priority: 'medium' as const, dependencies: [], checklist: ['Test'], validation: 'Run test' }
  const invalid: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Invalid plan' })
  await tick()
  agentProcesses.finishTurn(invalid.id, 'Planning failed.', 1)
  await tick()
  expect(tasks.get(invalid.id)?.status).toBe('pending')
  expect(trackers.get(invalid.id)?.phase).toBe('blocked')

  const cancelled: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Cancel between issues' })
  await tick()
  agentProcesses.plan(cancelled.id, [issue, { ...issue, key: 'second', dependencies: ['first'] }])
  await tick()
  const startsBeforeCancel = agentProcesses.starts.length
  agentProcesses.completeIssue(cancelled.id)
  expect(call('tasks:cancel', cancelled.id)).toBe(true)
  await tick()
  expect(agentProcesses.starts.length).toBe(startsBeforeCancel)
  expect(tasks.get(cancelled.id)?.status).toBe('cancelled')
  expect(trackers.get(cancelled.id)?.phase).toBe('blocked')
  const pendingStart = call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Cancel preparation' })
  const preparing = store.getTasks().find((entry) => entry.title === 'Cancel preparation')!
  expect(call('tasks:cancel', preparing.id)).toBe(true)
  await pendingStart
  await tick()
  expect(store.getTask(preparing.id)?.status).toBe('cancelled')
  expect(store.getTask(preparing.id)?.branchName, 'Cancelled preparation must not create a branch').toBe(undefined)
  expect(agentProcesses.isRunning(preparing.id)).toBe(false)
  const nativeEffortTask: Task = await call('tasks:start', {
    projectId: project.id, agentId: 'codex', prompt: 'Use native reasoning effort',
    model: 'openrouter/deepseek/deepseek-v4', reasoningEffort: 'max'
  })
  await tick()
  expect(agentProcesses.starts.at(-1).taskId).toBe(nativeEffortTask.id)
  expect(agentProcesses.starts.at(-1).reasoningEffort).toBe('max')
  call('tasks:cancel', nativeEffortTask.id)
  await tick()
  GitDeliveryManager.repository = false
  const nonGitEffortTask: Task = await call('tasks:start', {
    checkoutMode: 'local', projectId: project.id, agentId: 'codex', prompt: 'Use reasoning without Git',
    model: 'reasoner', reasoningEffort: 'native-max'
  })
  await tick()
  expect(agentProcesses.starts.at(-1).taskId).toBe(nonGitEffortTask.id)
  expect(agentProcesses.starts.at(-1).reasoningEffort).toBe('native-max')
  call('tasks:cancel', nonGitEffortTask.id)
  await tick()
  GitDeliveryManager.repository = true
})

test('branch selection resolves only registered project paths', async () => {
  const { call, project, delivery } = setupIpc()
  const calls: unknown[][] = []
  const branches = { currentBranch: 'main', branches: [{ name: 'main', checkedOut: true }, { name: 'feature', checkedOut: false }] }
  Object.assign(delivery, {
    branches: async (...args: unknown[]) => { calls.push(args); return branches },
    switchProjectBranch: async (...args: unknown[]) => { calls.push(args); return { ...branches, currentBranch: 'feature' } }
  })
  expect(await call('projects:branches', project.id)).toEqual(branches)
  expect((await call('projects:checkout', { projectId: project.id, branchName: 'feature' })).currentBranch).toBe('feature')
  expect(calls).toEqual([[project.path], [project.path, 'feature']])
  await expect(call('projects:checkout', { projectId: 'missing', branchName: 'main' })).rejects.toThrow('Project not found')
})

test('validates image payloads before task, tracker or worktree creation', async () => {
  const { call, project, store, delivery, agentProcesses } = setupIpc()
  const images = await taskImages()
  const image = images[0]
  const hugeDimensions = new Uint8Array(pngWithDimensions(4001, 4000))
  const addTask = vi.spyOn(store, 'addTask')
  const prepare = vi.spyOn(delivery, 'prepareBranch')
  const saveExecution = vi.spyOn(store, 'saveTaskExecution')
  const originalFiles = readdirSync(testHome, { recursive: true })
  for (const invalid of [
    null, {}, [null], new Array(1), [{ ...image, filename: '../image.png' }],
    [{ ...image, filename: '' }], [{ ...image, extra: true }], [{ ...image, mimeType: 'image/svg+xml' }],
    [{ ...image, bytes: [1, 2] }], [{ ...image, bytes: image.bytes.buffer }],
    [{ ...image, bytes: new Uint8Array() }], [{ ...image, bytes: new Uint8Array([1, 2, 3]) }],
    [{ ...image, mimeType: 'image/jpeg' }], [{ ...image, bytes: image.bytes.slice(0, 45) }],
    [{ ...image, bytes: hugeDimensions }],
    [{ ...image, bytes: new Uint8Array(TASK_IMAGE_LIMITS.perImageBytes + 1) }],
    Array.from({ length: TASK_IMAGE_LIMITS.count + 1 }, () => image),
    Array.from({ length: 3 }, () => ({ ...image, bytes: new Uint8Array(TASK_IMAGE_LIMITS.perImageBytes) }))
  ]) {
    await expect(async () => call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Inspect image', images: invalid })).rejects.toThrow(/Invalid.*image|Invalid.*images/)
  }
  expect(addTask).not.toHaveBeenCalled()
  expect(saveExecution).not.toHaveBeenCalled()
  expect(prepare).not.toHaveBeenCalled()
  expect(agentProcesses.starts).toHaveLength(0)
  expect(readdirSync(testHome, { recursive: true })).toEqual(originalFiles)
})

test('keeps image bytes separate through both startup paths', async () => {
  const { call, project, store, tick, agentProcesses } = setupIpc()
  const images = await taskImages()
  const originalRepository = GitDeliveryManager.repository
  try {
    for (const repository of [true, false]) {
      GitDeliveryManager.repository = repository
      const task: Task = await call('tasks:start', { checkoutMode: repository ? 'worktree' : 'local', projectId: project.id, agentId: 'codex', prompt: 'Inspect image', images })
      await tick()
      const dispatched = agentProcesses.starts.find((start) => start.taskId === task.id)
      expect(dispatched.images).toEqual(images)
      expect(store.taskImages.read(task.id)).toEqual(images)
      expect(dispatched.images[0].bytes).not.toBe(images[0].bytes)
      expect(task.prompt).toBe('Inspect image')
      expect(task.deliveryStatus).toBe('preparing')
      expect(store.getTask(task.id)?.deliveryStatus).toBe(repository ? 'working' : 'unavailable')
      expect(JSON.stringify(store.getTask(task.id))).not.toContain('bytes')
      expect(JSON.stringify(store.readEvents(task.id))).not.toContain(Buffer.from(images[0].bytes).toString('base64'))
      call('tasks:delete', task.id)
      await tick()
      expect(store.getTask(task.id)).toBeUndefined()
      expect(store.taskImages.read(task.id)).toBeUndefined()
      expect(agentProcesses.isRunning(task.id)).toBe(false)
    }
  } finally {
    GitDeliveryManager.repository = originalRepository
  }
})

test('keeps the original task workspace when selection changes during image validation', async () => {
  const { call, project, store, tick } = setupIpc()
  const original = store.getActiveWorkspace()
  const work = store.createWorkspace('Work')
  const images = await taskImages()
  store.addProject(project, work.id)
  store.selectWorkspace(work.id)
  const starting: Promise<Task> = call('tasks:start', {
    projectId: project.id, agentId: 'codex', prompt: 'Inspect image', images
  })
  store.selectWorkspace(original.id)
  const task = await starting
  await tick()
  expect(task.workspaceId).toBe(work.id)
  expect(store.getTask(task.id)?.workspaceId).toBe(work.id)
  expect(store.getTasks(original.id)).toEqual([])
})

test('starts an image-only task but rejects an entirely empty draft before creating a task', async () => {
  const { call, project, store, tick, agentProcesses } = setupIpc()
  const images = await taskImages()
  const addTask = vi.spyOn(store, 'addTask')
  for (const prompt of ['', '  \n']) {
    for (const attachments of [undefined, []]) {
      await expect(async () => call('tasks:start', { projectId: project.id, agentId: 'codex', prompt, images: attachments })).rejects.toThrow('requires a prompt or an image')
    }
  }
  expect(addTask).not.toHaveBeenCalled()
  const task: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: '', images })
  await tick()
  expect(task.prompt).toBe('')
  expect(agentProcesses.starts.find((start) => start.taskId === task.id).images).toEqual(images)
})

test('releases image preparation on cancellation, deletion and checkout failures without dispatch', async () => {
  const images = await taskImages()
  for (const action of ['tasks:cancel', 'tasks:delete', 'failure']) {
    let prepared!: () => void
    const entered = new Promise<void>((resolve) => { prepared = resolve })
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const { call, project, store, tick, agentProcesses, delivery, notifications } = setupIpc()
    const prepareBranch = delivery.prepareBranch.bind(delivery)
    vi.spyOn(delivery, 'prepareBranch').mockImplementation(async (...input) => {
      prepared()
      await pending
      if (action === 'failure') throw new Error('Checkout unavailable')
      return prepareBranch(...input)
    })
    onTestCleanup(() => finish())
    const releaseWorktree = vi.spyOn(delivery, 'releaseWorktree')
    const accepted: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Inspect image', images })
    expect(accepted.deliveryStatus).toBe('preparing')
    expect(notifications).toContainEqual({ channel: 'task:updated', payload: accepted })
    await entered
    const task = store.getTasks().find((task) => task.prompt === 'Inspect image')!
    expect(agentProcesses.starts).toHaveLength(0)
    if (action !== 'failure') call(action, task.id)
    finish()
    await tick()
    expect(agentProcesses.starts).toHaveLength(0)
    expect(store.taskImages.read(task.id)).toBeUndefined()
    if (action === 'tasks:delete') {
      expect(store.getTask(task.id)).toBeUndefined()
      expect(releaseWorktree).toHaveBeenCalledWith(task.id)
    } else {
      if (action === 'failure') {
        expect(store.getTask(task.id)?.error).toBe('Checkout unavailable')
        expect(store.getTask(task.id)?.deliveryStatus).toBe('failed')
      } else {
        expect(store.getTask(task.id)?.status).toBe('cancelled')
      }
      expect(notifications).toContainEqual({ channel: 'task:updated', payload: store.getTask(task.id) })
    }
  }
})

test('retains task image originals across storage restart and removes cancelled or deleted owners', async () => {
  const root = join(testHome, `images-${randomUUID()}`)
  const images = await taskImages()
  const storage = new TaskImageStorage(root)
  storage.save('recoverable', images)
  storage.save('cancelled', images)
  const restarted = new TaskImageStorage(root)
  restarted.prune(new Set(['recoverable']))
  expect(restarted.read('recoverable')).toEqual(images)
  expect(restarted.read('cancelled')).toBeUndefined()
  restarted.remove('recoverable')
  expect(readdirSync(root)).toEqual([])
  expect(() => restarted.save('../escape', images)).toThrow('Invalid task image owner')
})

test('resumes interrupted planning with original images and clears them on cancellation', async () => {
  const { call, project, store, tick, agentProcesses } = setupIpc()
  const images = await taskImages()
  const task: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Inspect image', images })
  await tick()
  agentProcesses.finishTurn(task.id, 'Interrupted', 1)
  await tick()
  expect(store.taskImages.read(task.id)).toEqual(images)
  await call('tasks:steer', { taskId: task.id, message: 'Continue with the images' })
  expect(agentProcesses.starts.at(-1).images).toEqual(images)
  call('tasks:cancel', task.id)
  await tick()
  expect(store.taskImages.read(task.id)).toBeUndefined()
  await call('tasks:steer', { taskId: task.id, message: 'Continue' })
  expect(agentProcesses.starts.at(-1).images).toBeUndefined()
  expect(agentProcesses.starts.at(-1).prompt).toContain('The original images attached to this task are no longer available.')
})


test('reloads original image bytes when the app restarts during planning', async () => {
  const { call, project, store, databaseFile, tick } = setupIpc()
  const images = await taskImages()
  const task: Task = await call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Inspect image', images })
  await tick()
  const reopened = new Store(databaseFile, { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  onTestCleanup(() => reopened.close())
  expect(reopened.getTask(task.id)?.status).toBe('pending')
  expect(reopened.getTaskExecution(task.id)?.hasImages).toBe(true)
  expect(reopened.taskImages.read(task.id)).toEqual(images)
  reopened.removeProject(project.id)
  expect(store.taskImages.read(task.id)).toBeUndefined()
})

test('stores arbitrary file attachments outside the repo, routes valid raster images inline, and cleans up on cancel and delete', async () => {
  const { call, project, store, databaseFile, tick, agentProcesses } = setupIpc()
  const [png] = await taskImages()
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10H0z"/></svg>')
  const jsonBytes = new TextEncoder().encode('{"hello":"world"}')
  const attachments = [
    { filename: 'logo.svg', mimeType: 'image/svg+xml', bytes: svgBytes },
    { filename: 'config.json', mimeType: 'application/json', bytes: jsonBytes },
    { filename: png.filename, mimeType: png.mimeType, bytes: png.bytes }
  ]

  const task: Task = await call('tasks:start', {
    projectId: project.id,
    agentId: 'codex',
    prompt: 'Use these files',
    attachments
  })
  await tick()

  const stored = store.taskAttachments.read(task.id)
  expect(stored?.map((entry) => entry.filename)).toEqual(['logo.svg', 'config.json', png.filename])
  expect(readFileSync(stored![0].path, 'utf8')).toContain('<path d="M0 0h10v10H0z"/>')

  const dispatched = agentProcesses.starts.find((start) => start.taskId === task.id)
  expect(stored![0].path).toContain(join('task-attachments', task.id, 'logo.svg'))
  for (const file of stored!) expect(dispatched.prompt).toContain(JSON.stringify(file.path))
  expect(dispatched.images).toEqual([png])
  expect(task.prompt).toBe('Use these files')
  expect(JSON.stringify(store.readEvents(task.id))).not.toContain(Buffer.from(svgBytes).toString('base64'))

  const reopened = new Store(databaseFile, { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  onTestCleanup(() => reopened.close())
  expect(reopened.getTaskExecution(task.id)?.hasAttachments).toBe(true)
  expect(reopened.taskAttachments.read(task.id)).toEqual(stored)

  const svgOnlyTask: Task = await call('tasks:start', {
    projectId: project.id,
    agentId: 'codex',
    prompt: '',
    attachments: [{ filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: svgBytes }]
  })
  await tick()
  const svgOnlyDispatched = agentProcesses.starts.find((start) => start.taskId === svgOnlyTask.id)
  expect(svgOnlyDispatched.images).toBeUndefined()
  expect(svgOnlyDispatched.prompt).toContain('icon.svg')

  call('tasks:cancel', svgOnlyTask.id)
  await tick()
  expect(store.taskAttachments.read(svgOnlyTask.id)).toBeUndefined()

  call('tasks:delete', task.id)
  await tick()
  expect(store.taskAttachments.read(task.id)).toBeUndefined()
})

test('project file IPC returns paths only with registered identity and fresh results', async () => {
  const { call, store, project } = setupIpc()
  const root = mkdtempSync(join(testHome, 'project-files-'))
  onTestCleanup(() => rmSync(root, { recursive: true, force: true }))
  const selected = { ...project, id: 'selected-files', path: root }
  store.addProject(selected)
  writeFileSync(join(root, 'space name.txt'), 'private contents')
  const result: ProjectFileList = await call('projects:files', { projectId: selected.id })
  expect(result).toEqual({
    projectId: selected.id, paths: ['space name.txt'], source: 'directory',
    truncated: false, warnings: [], error: null
  })
  expect(JSON.stringify(result)).not.toContain('private contents')
  expect(JSON.stringify(result)).not.toContain(root)
  writeFileSync(join(root, 'new.txt'), 'new contents')
  expect((await call('projects:files', { projectId: selected.id })).paths).toEqual(['new.txt', 'space name.txt'])
  rmSync(root, { recursive: true })
  expect((await call('projects:files', { projectId: selected.id })).error.code).toBe('unavailable')
  store.removeProject(selected.id)
  expect(await call('projects:files', { projectId: selected.id })).toEqual({
    projectId: selected.id, paths: [], source: null, truncated: false, warnings: [],
    error: { code: 'project-not-found', message: 'Project not found.' }
  })
})

test('project file IPC discards results when the selected project is removed during lookup', async () => {
  const { call, store, project } = setupIpc()
  const root = mkdtempSync(join(testHome, 'project-files-'))
  onTestCleanup(() => rmSync(root, { recursive: true, force: true }))
  const selected = { ...project, id: 'removed-files', path: root }
  store.addProject(selected)
  writeFileSync(join(root, 'file.txt'), 'contents')
  const pending = call('projects:files', { projectId: selected.id })
  store.removeProject(selected.id)
  expect(await pending).toMatchObject({
    projectId: selected.id, paths: [], error: { code: 'project-not-found' }
  })
})

test('file references keep contents out of prompts and reject disappeared files before creation', async () => {
  const { store, project, call, agentProcesses, gitDelivery, tick } = setupIpc()
  vi.spyOn(gitDelivery, 'prepareBranch').mockResolvedValue({ cwd: join(project.path, 'task-worktree'), baseCommit: 'base', branchName: 'task', baseBranch: 'main' })
  const path = `reference ${randomUUID()} 日本語.txt`
  const filename = join(project.path, path)
  const secret = 'FILE_CONTENT_MUST_NOT_BE_INJECTED_8d271'
  writeFileSync(filename, secret)
  onTestCleanup(() => { rmSync(filename, { force: true }); GitDeliveryManager.repository = true })
  for (const repository of [true, false]) {
    GitDeliveryManager.repository = repository
    const task: Task = await call('tasks:start', {
      checkoutMode: repository ? 'worktree' : 'local', projectId: project.id, agentId: 'codex', prompt: `Inspect @${JSON.stringify(path)}`, fileReferences: [path]
    })
    await tick()
    const start = agentProcesses.starts.at(-1)
    expect(start.taskId).toBe(task.id)
    expect(start.prompt).not.toContain(secret)
    expect(task.prompt).not.toContain(secret)
    if (repository) expect(start.cwd).not.toBe(project.path)
    else expect(start.cwd).toBe(project.path)
    call('tasks:cancel', task.id)
    await tick()
  }
  const count = store.getTasks().length
  rmSync(filename)
  await expect(call('tasks:start', {
    projectId: project.id, agentId: 'codex', prompt: 'Missing reference', fileReferences: [path]
  })).rejects.toThrow('Referenced file is missing or unavailable')
  await expect(call('tasks:start', {
    projectId: project.id, agentId: 'codex', prompt: 'Invalid reference', fileReferences: ['../outside.txt']
  })).rejects.toThrow('Invalid project file reference')
  expect(store.getTasks()).toHaveLength(count)
})


test('partial project preferences target the captured workspace after switching', () => {
  const { store, call, project } = setupIpc()
  const original = store.getActiveWorkspace()
  const other = store.createWorkspace('Other')
  store.addProject(project, other.id)
  store.selectWorkspace(other.id)
  expect(call('projects:update', { workspaceId: original.id, id: project.id, monthlyTokenLimit: 123 })).toMatchObject({ monthlyTokenLimit: 123 })
  expect(store.getProjects(original.id)[0]).toMatchObject({ monthlyTokenLimit: 123, monthlyCostLimitUsd: null, finishOnPush: false })
  expect(store.getProjects(other.id)[0]).toMatchObject({ monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false })
})

test('defers a session factory until its sibling succeeds, then shares decisions and the exact base', async () => {
  const { store, project, agentProcesses, call, tick } = setupIpc()
  const start = (input: Record<string, unknown>) => call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Work', ...input })
  const session: Task = await start({ kind: 'session', runTitle: 'Build', prompt: '' })
  const source: Task = await start({ parentTaskId: session.id, factoryId: 'builder', runTitle: 'Contract' })
  await tick()
  const other: Task = await start({ kind: 'session', runTitle: 'Other', prompt: '' })
  await expect(start({ parentTaskId: other.id, dependsOn: [source.id] })).rejects.toThrow('Choose a prerequisite')
  const worker: Task = await start({ parentTaskId: session.id, dependsOn: [source.id], expectedFiles: ['view.ts'] })
  await tick()
  expect(store.getTask(worker.id)).toMatchObject({ deliveryStatus: 'preparing', deliveryError: 'Waiting for Contract', expectedFiles: ['view.ts'] })
  expect(agentProcesses.starts.some(entry => entry.taskId === worker.id)).toBe(false)
  store.updateTask(source.id, { status: 'pending', deliveryStatus: 'agent_failed', error: 'Try again' })
  await tick()
  expect(store.getTask(worker.id)?.deliveryError).toContain('Blocked by Contract')
  store.updateTask(session.id, { sessionNotes: 'Keep the legacy API' })
  const commit = 'a'.repeat(40)
  store.updateTask(source.id, { status: 'succeeded', deliveryStatus: 'reviewable', error: undefined, headCommit: commit })
  await tick()
  expect(store.getTask(worker.id)).toMatchObject({ deliveryStatus: 'working', baseCommit: commit, factoryRun: { dependencyHeads: { [source.id]: commit } } })
  expect(agentProcesses.starts.filter(entry => entry.taskId === worker.id)).toHaveLength(1)
  expect(agentProcesses.starts.at(-1)?.prompt).toContain('Keep the legacy API')
  expect(store.getTaskExecution(worker.id)?.factory?.sharedContext).toContain('Contract')
})

test('a delegated Codex edit without tools or changed files stays on its stage for retry', async () => {
  const { store, project, agentProcesses, call, tick } = setupIpc()
  const start = (input: Record<string, unknown>) => call('tasks:start', { projectId: project.id, agentId: 'codex', prompt: 'Add test', ...input })
  const session: Task = await start({ kind: 'session', runTitle: 'Build', prompt: '' })
  const child: Task = await start({ parentTaskId: session.id, factoryId: 'builder', expectedFiles: ['test.cjs'] })
  await tick()
  agentProcesses.emit('turn-start', { taskId: child.id })
  agentProcesses.finishTurn(child.id, 'I cannot inspect the files')
  await tick()
  expect(store.getTask(child.id)).toMatchObject({ status: 'pending', factoryRun: { stage: 'work' }, error: expect.stringContaining('no tool calls') })
})
