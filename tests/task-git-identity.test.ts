import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import { ClaudeCodeClient } from '../apps/server/src/agents/claude-code'
import type { ClaudeCodeConnectionOptions } from '../apps/server/src/agents/claude-code-connection'
import { claudeWorkspaceEnvironment } from '../apps/server/src/agents/claude-workspace'
import { CodexAppServerClient } from '../apps/server/src/agents/codex-app-server'
import { resolveTaskWorkspace, resolveWorkspaceExecution, type WorkspaceExecutionContext } from '../apps/server/src/agents/workspace-execution'
import { Store } from '../apps/server/src/store'
import { testHome } from './issue-tracker-doubles'
import { onTestCleanup } from './test-cleanup'

const migrationsFolder = resolve('apps/server/src/db/migrations')
const author = 'Right Author <right@example.test>'

beforeEach(() => {
  const config = join(testHome, `global-${randomUUID()}`)
  writeFileSync(config, '[user]\n\tname = Right Author\n\temail = right@example.test\n[credential]\n\thelper = private-helper\n[include]\n\tpath = /nonexistent/include\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', config)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
})

function fixture() {
  const database = join(testHome, randomUUID(), 'config.json')
  const store = new Store(database, { migrationsFolder })
  onTestCleanup(() => store.close())
  const workspaceId = store.getActiveWorkspace().id
  const directory = store.getWorkspaceDirectory(workspaceId)
  const addTask = (id: string, projectId?: string): Task => store.addTask({ id, workspaceId, ...(projectId ? { projectId } : {}),
    agentId: 'codex', agentLabel: 'Codex', prompt: id, title: id, cwd: testHome, checkoutMode: 'local',
    status: 'succeeded', deliveryStatus: 'unavailable', startedAt: 1,
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null, filesChanged: 0, additions: 0, deletions: 0 })
  addTask('polluter')
  addTask('other')
  return { store, database, workspaceId, directory, addTask }
}

function run(env: NodeJS.ProcessEnv, cwd: string, ...args: string[]): string {
  if (!env.GIT_CONFIG_GLOBAL?.startsWith(testHome) && !env.HOME?.startsWith(testHome)) throw new Error('Refusing to use a real Git config')
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function repository(): string {
  const path = join(testHome, randomUUID())
  mkdirSync(path)
  execFileSync('git', ['init', '-q', path])
  return path
}

function commit(env: NodeJS.ProcessEnv, cwd = repository()): string {
  run(env, cwd, 'commit', '-q', '--allow-empty', '-m', 'commit')
  return run(env, cwd, 'log', '-1', '--format=%an <%ae>')
}

function pollute(env: NodeJS.ProcessEnv): void {
  run(env, testHome, 'config', '--global', 'user.name', 'Test')
  run(env, testHome, 'config', '--global', 'user.email', 'test@example.com')
}

const launches: [string, (workspace: WorkspaceExecutionContext) => NodeJS.ProcessEnv][] = [
  ['HOME', (workspace) => workspace.environment],
  ['GIT_CONFIG_GLOBAL', (workspace) => claudeWorkspaceEnvironment(workspace, 'darwin')]
]

test.each(launches)('git config --global in one task keeps the author of other tasks (%s)', (_name, environment) => {
  const { store, addTask } = fixture()
  const running = environment(resolveTaskWorkspace(store, 'other'))
  const polluter = environment(resolveTaskWorkspace(store, 'polluter'))
  pollute(polluter)
  pollute({ ...polluter, HOME: join(testHome, 'test-home') })
  expect(commit(running)).toBe(author)
  expect(commit(environment(resolveTaskWorkspace(store, 'other')))).toBe(author)
  addTask('later')
  expect(commit(environment(resolveTaskWorkspace(store, 'later')))).toBe(author)
  expect(commit(environment(resolveTaskWorkspace(store, 'polluter')))).toBe(author)
  expect(run({ ...process.env }, testHome, 'config', '--global', 'user.name')).toBe('Right Author')
})

test('writes that bypass GIT_CONFIG_GLOBAL stay out of other tasks', () => {
  const { store } = fixture()
  pollute({ ...resolveTaskWorkspace(store, 'polluter').environment, GIT_CONFIG_GLOBAL: undefined })
  expect(commit(resolveTaskWorkspace(store, 'other').environment)).toBe(author)
})

test.each(launches)('a project-level author wins and only attribution is copied (%s)', (_name, environment) => {
  const { store } = fixture()
  const env = environment(resolveTaskWorkspace(store, 'other'))
  const project = repository()
  run(env, project, 'config', 'user.name', 'Project Author')
  run(env, project, 'config', 'user.email', 'project@example.test')
  expect(commit(env, project)).toBe('Project Author <project@example.test>')
  expect(run(env, testHome, 'config', '--global', '--list', '--name-only').split('\n')).toEqual(['user.name', 'user.email'])
})

test('an upgraded workspace keeps its customized identity and copies nothing else', () => {
  const { store, directory } = fixture()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mkdirSync(join(directory, 'home'), { recursive: true })
  const shared = join(directory, 'home', '.gitconfig')
  const before = '[user]\n\tname = Work Author\n\temail = work@example.test\n[credential]\n\thelper = shared-helper\n'
  writeFileSync(shared, before)
  const env = resolveTaskWorkspace(store, 'polluter').environment
  expect(warning).toHaveBeenCalledTimes(1)
  expect(commit(env)).toBe('Work Author <work@example.test>')
  expect(() => run(env, testHome, 'config', '--global', 'credential.helper')).toThrow()
  pollute(env)
  pollute({ ...env, GIT_CONFIG_GLOBAL: undefined })
  expect(commit(resolveTaskWorkspace(store, 'other').environment)).toBe('Work Author <work@example.test>')
  expect(warning).toHaveBeenCalledTimes(1)
})

test('an upgrade that cannot run Git leaves the customized identity for the next attempt', () => {
  const { store, directory, workspaceId } = fixture()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  mkdirSync(join(directory, 'home'), { recursive: true })
  writeFileSync(join(directory, 'home', '.gitconfig'), '[user]\n\tname = Work Author\n\temail = work@example.test\n')
  expect(() => resolveWorkspaceExecution(store, workspaceId, { PATH: '/nonexistent' })).toThrow()
  expect(commit(resolveTaskWorkspace(store, 'other').environment)).toBe('Work Author <work@example.test>')
})

test('an upgraded workspace without an identity uses the global one', () => {
  const { store, directory } = fixture()
  mkdirSync(join(directory, 'home'), { recursive: true })
  writeFileSync(join(directory, 'home', '.gitconfig'), '[user]\n')
  expect(commit(resolveTaskWorkspace(store, 'other').environment)).toBe(author)
})

test('Claude and Codex clients shared by a workspace launch each turn with its own task config', async () => {
  const { store } = fixture()
  const first = resolveTaskWorkspace(store, 'polluter')
  const second = resolveTaskWorkspace(store, 'other')
  const input = { workspace: second, taskId: 'other', cwd: testHome, prompt: 'Implement the issue', model: 'test-model' }
  const connections: ClaudeCodeConnectionOptions[] = []
  const claude = new ClaudeCodeClient({ workspace: first, connection: (options) => {
    connections.push(options)
    throw new Error('stop')
  } })
  await claude.execute(input, () => {})
  expect(claudeWorkspaceEnvironment(connections[0].workspace, 'darwin').GIT_CONFIG_GLOBAL).toBe(second.environment.GIT_CONFIG_GLOBAL)

  const transcript = join(testHome, `${randomUUID()}.jsonl`)
  const codex = new CodexAppServerClient({ workspace: first, command: process.execPath,
    args: [resolve('tests/fixtures/codex-app-server.cjs'), 'success', transcript], requestTimeoutMs: 5_000 })
  onTestCleanup(() => codex.close())
  for (const resumeSessionId of [undefined, 'thread-test']) {
    const result = await codex.execute({ ...input, resumeSessionId }, () => {})
    expect(result.status, result.error).toBe('succeeded')
  }
  const threads = readFileSync(transcript, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => /^thread\/(start|resume)$/.test(entry.method))
  expect(threads.map((entry) => entry.method)).toEqual(['thread/start', 'thread/resume'])
  for (const thread of threads) {
    expect(thread.params.config['shell_environment_policy.set.GIT_CONFIG_GLOBAL']).toBe(second.environment.GIT_CONFIG_GLOBAL)
  }
})

test('removes task configs with their task, project or missing owner', () => {
  const { store, database, directory, addTask, workspaceId } = fixture()
  store.addProject({ id: 'project', name: 'Project', path: testHome, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  addTask('project-task', 'project')
  const files = ['polluter', 'other', 'project-task'].map((id) => resolveTaskWorkspace(store, id).environment.GIT_CONFIG_GLOBAL!)
  expect(new Set(files).size).toBe(3)
  store.deleteTaskCascade('polluter')
  store.removeProject('project')
  expect(files.map((file) => existsSync(file))).toEqual([false, true, false])
  const orphan = join(directory, 'task-git', 'orphan')
  mkdirSync(orphan)
  store.close()
  const restarted = new Store(database, { migrationsFolder })
  onTestCleanup(() => restarted.close())
  expect(restarted.getTasks(workspaceId)).toHaveLength(1)
  expect(existsSync(orphan)).toBe(false)
  expect(existsSync(files[1])).toBe(true)
  expect(resolveWorkspaceExecution(restarted, workspaceId).environment.GIT_CONFIG_GLOBAL).toBeUndefined()
})
