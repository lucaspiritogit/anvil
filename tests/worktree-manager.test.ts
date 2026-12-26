import { expect, test, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Project, Task, WorktreeEntry } from '@anvil/protocol/types'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import { onTestCleanup } from './test-cleanup'
import { AgentProcessManager } from './issue-tracker-doubles'
import type { AgentProcessManager as RealAgentProcessManager } from '../apps/server/src/agents/process-manager'
import { GitDeliveryManager } from '../apps/server/src/git'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { registerReviewHandlers } from '../apps/server/src/handlers/review'
import { cleanupDue, cleanWorktree, registerWorktrees } from '../apps/server/src/handlers/worktree-manager'
import { Store } from '../apps/server/src/store'
import { resumeTaskTurn } from '../apps/server/src/tasks/resume'
import { withTaskOperation } from '../apps/server/src/tasks/operations'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

type CleanOptions = Partial<Omit<IpcRequests['projects:cleanWorktree'], 'projectId' | 'taskId'>>

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-worktree-manager-')))
  onTestCleanup(() => rmSync(root, { recursive: true, force: true }))
  const store = new Store(join(root, 'config.json'), { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  onTestCleanup(() => store.close())
  const workspaceId = store.getActiveWorkspace().id
  const worktrees = join(store.getWorkspaceDirectory(workspaceId), 'worktrees')
  const gitDelivery = new GitDeliveryManager(worktrees)
  const agents = new AgentProcessManager()
  onTestCleanup(() => agents.close())
  const context = { store, gitDelivery, agentProcesses: agents as unknown as RealAgentProcessManager, send: vi.fn() }
  const registry = createHandlerRegistry()
  registerWorktrees(registry, context)
  const addProject = (id: string): Project => {
    const path = join(root, id)
    mkdirSync(path)
    git(path, 'init', '-b', 'main')
    git(path, 'config', 'user.name', 'Anvil test')
    git(path, 'config', 'user.email', 'anvil-test@example.invalid')
    git(path, 'config', 'core.autocrlf', 'false')
    writeFileSync(join(path, 'source.txt'), 'base\n')
    git(path, 'add', '.')
    git(path, 'commit', '-m', 'Base')
    const project: Project = { id, name: id, path, createdAt: 0, monthlyTokenLimit: null, monthlyCostLimitUsd: null,
      finishOnPush: false, shipPushes: false, gitPlatform: 'github' }
    store.addProject(project)
    return project
  }
  const project = addProject('project')
  const addTask = async (id: string, overrides: Partial<Task> = {}): Promise<Task> => {
    const checkout = await gitDelivery.prepareBranch(project.path, id)
    writeFileSync(join(checkout.cwd, 'work.txt'), 'work\n')
    git(checkout.cwd, 'add', '.')
    git(checkout.cwd, 'commit', '-m', 'Work')
    return store.addTask({
      id, projectId: project.id, agentId: 'codex', agentLabel: 'Codex', checkoutMode: 'worktree', prompt: 'Change', title: `Task ${id}`,
      cwd: checkout.cwd, branchName: checkout.branchName, baseBranch: checkout.baseBranch, baseCommit: checkout.baseCommit,
      headCommit: git(checkout.cwd, 'rev-parse', 'HEAD'), status: 'succeeded', deliveryStatus: 'reviewable', startedAt: 0,
      filesChanged: 1, additions: 1, deletions: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
      ...overrides
    })
  }
  const list = async (projectId = project.id) => await registry.invoke('projects:worktrees', projectId) as WorktreeEntry[]
  const row = async (taskId: string) => (await list()).find(entry => entry.taskId === taskId)!
  const clean = async (entry: WorktreeEntry, options: CleanOptions = {}) => {
    await registry.invoke('projects:cleanWorktree', { projectId: project.id, taskId: entry.taskId, branch: entry.branch, ...options })
  }
  const force = (entry: WorktreeEntry) => clean(entry, {
    accept: ['uncommitted', 'awaiting'], fingerprint: entry.fingerprint || '0'.repeat(64)
  })
  const branchExists = (branch: string) => git(project.path, 'branch', '--list', branch) !== ''
  return { root, store, workspaceId, worktrees, gitDelivery, agents, context, registry, project, addProject, addTask, list, row, clean, force, branchExists }
}

test.each<[string, Partial<Task>, string]>([
  ['running', { status: 'running' }, 'The task is running'],
  ['pending', { status: 'pending' }, 'The task is pending'],
  ['finalizing', { deliveryStatus: 'finalizing' }, 'finalizing'],
  ['checking', { checks: { status: 'running', command: 'test', startedAt: 0, output: '' } }, 'Checks are running'],
  ['conflicted', { deliveryStatus: 'merge_conflict', mergeConflict: { id: 'conflict', taskId: 'task', workspaceId: 'default', projectId: 'project',
    repositoryRoot: '/', sourceBranch: 'task', targetBranch: 'main', sourceCommit: '1', targetCommit: '2', mergeHeadCommit: '3',
    conflictedFiles: ['source.txt'], requestedAction: 'merge', createdAt: 0 } }, 'merge conflict'],
  ['switched', { branchName: 'another-branch' }, 'does not match its task branch']
])('refuses to force a %s task', async (_name, patch, reason) => {
  const f = setup()
  const task = await f.addTask('task', patch)
  writeFileSync(join(task.cwd, 'dirty.txt'), 'dirty')
  const entry = await f.row('task')
  expect(entry.blocker).toContain(reason)
  expect(entry.state).toBe(patch.status === 'running' ? 'running' : 'blocked')
  await expect(f.force(entry)).rejects.toThrow(reason)
  expect(existsSync(join(task.cwd, 'dirty.txt'))).toBe(true)
})

test('refuses to force an awaiting task with an active agent or crew worker', async () => {
  const f = setup()
  const task = await f.addTask('task')
  for (const key of ['task', 'task:worker']) {
    f.agents.active.add(key)
    const entry = await f.row('task')
    expect(entry).toMatchObject({ state: 'running', blocker: 'An agent is running', softBlockers: ['awaiting'] })
    await expect(f.force(entry)).rejects.toThrow('An agent is running')
    f.agents.active.delete(key)
  }
  expect(existsSync(task.cwd)).toBe(true)
})

test('refuses to force while another operation holds the task', async () => {
  const f = setup()
  const task = await f.addTask('task')
  await withTaskOperation(f.store, 'task', 'ship', async () => {
    const entry = await f.row('task')
    expect(entry).toMatchObject({ state: 'blocked', blocker: 'Another task operation is in progress' })
    await expect(f.force(entry)).rejects.toThrow('already busy with ship')
  })
  expect(existsSync(task.cwd)).toBe(true)
})

test('refuses to force locked, detached, linked and missing worktrees', async () => {
  const f = setup()
  const locked = await f.addTask('locked')
  git(f.project.path, 'worktree', 'lock', locked.cwd)
  const detached = await f.addTask('detached')
  git(detached.cwd, 'checkout', '--detach')
  const linked = await f.addTask('linked')
  const moved = join(f.root, 'moved')
  execFileSync('mv', [linked.cwd, moved])
  symlinkSync(moved, linked.cwd, 'junction')
  const missing = await f.addTask('missing')
  rmSync(missing.cwd, { recursive: true })
  for (const [id, reason] of [['locked', 'The worktree is locked'], ['detached', 'not on a branch'],
    ['linked', 'links to another directory'], ['missing', 'The worktree folder is missing']]) {
    const entry = await f.row(id)
    expect(entry.state).toBe('blocked')
    expect(entry.blocker).toContain(reason)
    await expect(f.clean(entry, { branch: entry.branch || 'main', accept: ['uncommitted', 'awaiting'], fingerprint: '0'.repeat(64) })).rejects.toThrow(reason)
  }
  await expect(async () => f.registry.invoke('projects:worktreeSize', { projectId: 'project', taskId: 'linked' })).rejects.toThrow('links to another directory')
  await expect(async () => f.registry.invoke('projects:worktreeSize', { projectId: 'project', taskId: 'missing' })).rejects.toThrow('The worktree folder is missing')
  expect(existsSync(locked.cwd)).toBe(true)
  expect(existsSync(join(moved, 'work.txt'))).toBe(true)
})

test('reports every soft blocker and removes only after each one is accepted', async () => {
  const f = setup()
  const task = await f.addTask('task')
  mkdirSync(join(task.cwd, 'new'))
  writeFileSync(join(task.cwd, 'new', 'one.txt'), 'one')
  writeFileSync(join(task.cwd, 'new', 'two.txt'), 'two')
  const entry = await f.row('task')
  expect(entry).toMatchObject({ title: 'Task task', orphan: false, state: 'uncommitted', softBlockers: ['awaiting', 'uncommitted'], uncommittedFiles: 2 })
  expect(entry.blocker).toBeUndefined()
  const { fingerprint } = entry
  await expect(f.clean(entry)).rejects.toThrow('Awaiting merge or archive. Uncommitted files')
  await expect(f.clean(entry, { accept: ['awaiting'], fingerprint })).rejects.toThrow(/^Uncommitted files$/)
  await expect(f.clean(entry, { accept: ['uncommitted'], fingerprint })).rejects.toThrow(/^Awaiting merge or archive$/)
  await expect(f.clean(entry, { accept: ['uncommitted', 'awaiting'] })).rejects.toThrow('Refresh the worktree list')
  expect(existsSync(task.cwd)).toBe(true)
  await f.force(entry)
  expect(existsSync(task.cwd)).toBe(false)
  expect(f.branchExists(entry.branch)).toBe(true)
  expect(await f.list()).toEqual([])
})

test('removes a clean awaiting task with only awaiting accepted', async () => {
  const f = setup()
  const task = await f.addTask('task')
  const entry = await f.row('task')
  expect(entry).toMatchObject({ state: 'clean', softBlockers: ['awaiting'], uncommittedFiles: 0 })
  await f.clean(entry, { accept: ['awaiting'], fingerprint: entry.fingerprint })
  expect(existsSync(task.cwd)).toBe(false)
  expect(f.branchExists(entry.branch)).toBe(true)
})

test('refuses when edits, staging, commits or the branch changed after listing', async () => {
  const f = setup()
  const task = await f.addTask('task')
  const file = join(task.cwd, 'source.txt')
  const refused = async (change: () => void) => {
    const entry = await f.row('task')
    change()
    await expect(f.force(entry)).rejects.toThrow('Checkout changed. Refresh and retry.')
  }
  writeFileSync(file, 'edit one\n')
  utimesSync(file, 1, 1)
  await refused(() => { writeFileSync(file, 'edit two\n'); utimesSync(file, 1, 1) })
  await refused(() => { git(task.cwd, 'add', '.') })
  await refused(() => { writeFileSync(join(task.cwd, 'late.txt'), 'late') })
  await refused(() => { git(task.cwd, 'add', '.'); git(task.cwd, 'commit', '-m', 'Late') })
  await expect(f.clean({ ...await f.row('task'), branch: 'stale' }, { accept: ['awaiting'], fingerprint: (await f.row('task')).fingerprint }))
    .rejects.toThrow('Checkout changed. Refresh and retry.')
  expect(existsSync(task.cwd)).toBe(true)
})

test('removes clean orphans, requires acceptance for dirty ones and keeps their branches', async () => {
  const f = setup()
  const tidy = await f.gitDelivery.prepareBranch(f.project.path, 'tidy')
  const dirty = await f.gitDelivery.prepareBranch(f.project.path, 'dirty')
  writeFileSync(join(dirty.cwd, 'dirty.txt'), 'dirty')
  expect(await f.row('tidy')).toMatchObject({ orphan: true, state: 'clean', softBlockers: [] })
  await f.clean(await f.row('tidy'))
  const entry = await f.row('dirty')
  expect(entry).toMatchObject({ orphan: true, state: 'uncommitted', softBlockers: ['uncommitted'] })
  await expect(f.clean(entry)).rejects.toThrow('Uncommitted files')
  await f.clean(entry, { accept: ['uncommitted'], fingerprint: entry.fingerprint })
  for (const checkout of [tidy, dirty]) {
    expect(existsSync(checkout.cwd)).toBe(false)
    expect(f.branchExists(checkout.branchName)).toBe(true)
  }
})

test('never removes manual, crew or ship checkouts and ignores worktrees outside its folder', async () => {
  const f = setup()
  await f.addTask('task')
  const manual = join(f.worktrees, 'manual')
  git(f.project.path, 'worktree', 'add', '-b', 'manual', manual)
  git(f.project.path, 'worktree', 'add', '-b', 'outside', join(f.root, 'outside'))
  const worker = await f.gitDelivery.addWorkerWorktree(f.project.path, 'task', 'builder', 'main')
  git(f.project.path, 'branch', 'release')
  const ship = await f.gitDelivery.prepareShipCheckout(f.project.path, 'task', 'release')
  const inspection = await f.gitDelivery.addInspectionWorktree(f.project.path, 'task', 'reviewer', 'main')
  const entries = await f.list()
  expect(entries.map(entry => entry.taskId).sort()).toEqual(['manual', 'task', 'task-builder', 'task-reviewer', 'task-ship'])
  for (const entry of entries.filter(entry => entry.taskId !== 'task')) {
    const reason = entry.taskId === 'task-reviewer' ? 'not on a branch' : 'Ownership unverified'
    expect(entry.blocker).toContain(reason)
    await expect(f.clean(entry, { branch: entry.branch || 'main', accept: ['uncommitted', 'awaiting'], fingerprint: '0'.repeat(64) })).rejects.toThrow(reason)
  }
  await expect(f.clean({ ...entries[0], taskId: 'outside', branch: 'outside' })).rejects.toThrow('Worktree unavailable')
  for (const path of [manual, worker.path, ship.path, inspection.path, join(f.root, 'outside')]) expect(existsSync(path)).toBe(true)
})

test('reports broken projects without affecting a working one', async () => {
  const f = setup()
  await f.addTask('task')
  const gone = f.addProject('gone')
  rmSync(gone.path, { recursive: true })
  const broken = f.addProject('broken')
  rmSync(join(broken.path, '.git', 'HEAD'))
  const plain = f.addProject('plain')
  rmSync(join(plain.path, '.git'), { recursive: true })
  const results = await Promise.allSettled(['gone', 'broken', 'plain', 'project'].map(id => f.list(id)))
  expect(results[0]).toMatchObject({ status: 'rejected', reason: { message: `The project folder is missing: ${gone.path}` } })
  expect(results[1]).toMatchObject({ status: 'rejected', reason: { message: `Git cannot read the project repository: ${broken.path}` } })
  expect(results[2]).toMatchObject({ status: 'fulfilled', value: [] })
  expect(results[3]).toMatchObject({ status: 'fulfilled', value: [{ taskId: 'task' }] })
  await expect(async () => f.registry.invoke('projects:cleanWorktree', { projectId: 'gone', taskId: 'task', branch: 'x' })).rejects.toThrow('The project folder is missing')
  rmSync(join(f.project.path, '.git'), { recursive: true })
  await expect(f.list()).rejects.toThrow('Git cannot read the project repository')
})

test('sizes one managed worktree by task ID and rejects invalid requests', async () => {
  const f = setup()
  const task = await f.addTask('task')
  const measure = async () => await f.registry.invoke('projects:worktreeSize', { projectId: 'project', taskId: 'task' }) as number
  const before = await measure()
  mkdirSync(join(task.cwd, 'nested'))
  writeFileSync(join(task.cwd, 'nested', 'large.bin'), Buffer.alloc(5000))
  expect(await measure() - before).toBe(5000)
  expect(await f.row('task')).not.toHaveProperty('bytes')
  await expect(async () => f.registry.invoke('projects:worktreeSize', { projectId: 'project', taskId: 'unknown' })).rejects.toThrow('Worktree unavailable')
  const request = { projectId: 'project', taskId: 'task', branch: 'main' }
  for (const [channel, input] of [
    ['projects:worktreeSize', { projectId: 'project', taskId: '../project' }],
    ['projects:worktreeSize', { projectId: 'project', taskId: 'task', path: '/tmp' }],
    ['projects:worktreeSize', 'task'],
    ['projects:cleanWorktree', { ...request, accept: ['locked'] }],
    ['projects:cleanWorktree', { ...request, accept: 'uncommitted' }],
    ['projects:cleanWorktree', { ...request, fingerprint: 'short' }],
    ['projects:cleanWorktree', { ...request, force: true }]
  ] as const) await expect(async () => f.registry.invoke(channel, input), JSON.stringify(input)).rejects.toThrow('Invalid IPC request')
  await expect(async () => f.registry.invoke('projects:cleanWorktree', { ...request, accept: [] })).rejects.toThrow('Awaiting merge or archive')
})

test('automatic cleanup removes settled clean checkouts and never forces', async () => {
  const f = setup()
  const project = { ...f.project, worktreeProfile: { cleanup: 'merged' as const, retainDays: 1 } }
  const task = await f.addTask('task', { deliveryStatus: 'approved', reviewedAt: 100 })
  expect(cleanupDue(project, { ...task, status: 'running' }, 86400100)).toBe(false)
  expect(cleanupDue(project, task, 86400099)).toBe(false)
  expect(cleanupDue(project, task, 86400100)).toBe(true)
  const automatic = () => cleanWorktree(f.context, f.project, f.workspaceId, { taskId: 'task', branch: task.branchName! })
  writeFileSync(join(task.cwd, 'local.txt'), 'keep')
  await expect(automatic()).rejects.toThrow('Uncommitted files')
  rmSync(join(task.cwd, 'local.txt'))
  await automatic()
  expect(existsSync(task.cwd)).toBe(false)
  expect(f.branchExists(task.branchName!)).toBe(true)
})

test('a force-deleted task can still be resumed from its branch', async () => {
  const f = setup()
  const task = await f.addTask('task', { sessionId: 'saved-session' })
  f.store.saveTaskExecution({ taskId: 'task', projectPath: f.project.path, parentIssueId: '', phase: 'complete', issueIds: [], currentIssueId: null, error: null })
  writeFileSync(join(task.cwd, 'dirty.txt'), 'dirty')
  await f.force(await f.row('task'))
  expect((await f.gitDelivery.getDiff(f.project.path, task.baseCommit!, task.headCommit!)).patch).toContain('work.txt')
  const resumed = await resumeTaskTurn(f.context, { check: () => f.store.getTask('task')!, validate: () => {}, prompt: () => 'Continue' })
  expect(resumed).toMatchObject({ status: 'running', cwd: task.cwd, branchName: task.branchName })
  expect(git(task.cwd, 'rev-parse', 'HEAD')).toBe(task.headCommit)
  expect(existsSync(join(task.cwd, 'dirty.txt'))).toBe(false)
  expect((await f.row('task')).blocker).toBe('The task is running')
})

test('a force-deleted task can still be shipped without its uncommitted files', async () => {
  const f = setup()
  const task = await f.addTask('task')
  registerReviewHandlers(f.registry, { ...f.context, recordSystemEvent: () => {}, requireFinishedTask: () => {},
    runSessionTurn: async () => { throw Error('Unexpected session turn') } })
  writeFileSync(join(task.cwd, 'dirty.txt'), 'dirty')
  await f.force(await f.row('task'))
  await f.registry.invoke('tasks:ship', { taskId: 'task', push: false, message: 'feat: ship work' })
  expect(f.store.getTask('task')?.deliveryStatus).toBe('approved')
  expect(git(f.project.path, 'ls-tree', '--name-only', 'main').split('\n')).toEqual(['source.txt', 'work.txt'])
})
