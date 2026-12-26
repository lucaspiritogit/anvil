import { DEFAULT_KEYBINDINGS } from '@anvil/protocol/keybindings'
import { expect, test } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeCrewWorkflow } from '@anvil/protocol/crews'
import { Store } from '../apps/server/src/store'
import { DEFAULT_WORKSPACE_ID, MAX_WORKSPACE_NAME_LENGTH } from '@anvil/protocol/types'
import type { Settings, Task } from '@anvil/protocol/types'
import { migrateBefore, migrationsFolder } from './migration-fixture'
import { onTestCleanup } from './test-cleanup'

function fixture(): { directory: string; database: string; open: () => Store } {
  const directory = mkdtempSync(join(tmpdir(), 'anvil-workspaces-'))
  onTestCleanup(() => rmSync(directory, { recursive: true, force: true }))
  const database = join(directory, 'config.json')
  return {
    directory,
    database,
    open: () => {
      const store = new Store(database, { migrationsFolder })
      onTestCleanup(() => store.close())
      return store
    }
  }
}

function rawDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON')
  onTestCleanup(() => { if (db.isOpen) db.close() })
  return db
}

function addProject(store: Store, id = 'project', workspaceId = store.getActiveWorkspace().id): void {
  store.addProject({
    id, name: id, path: `/test/${id}`, createdAt: 1, monthlyTokenLimit: null,
    monthlyCostLimitUsd: null, finishOnPush: true, shipPushes: false, gitPlatform: 'github'
  }, workspaceId)
}

function taskInput(id: string): Omit<Task, 'workspaceId'> {
  return {
    id, projectId: 'project', agentId: 'codex', agentLabel: 'Codex', prompt: 'Task', title: 'Task',
    cwd: '/test/project', status: 'succeeded', startedAt: 1, exitCode: null, deliveryStatus: 'reviewable',
    inputTokens: 1, outputTokens: 2, cachedTokens: 0, totalTokens: 3, costUsd: null,
    filesChanged: 0, additions: 0, deletions: 0, sessionId: 'existing-session'
  }
}

test('creates one Default workspace and starts new profiles with independent application defaults', () => {
  const { open, directory } = fixture()
  const store = open()
  const initial = store.getActiveWorkspace()
  expect(initial).toMatchObject({ id: DEFAULT_WORKSPACE_ID, name: 'Default' })
  expect(initial.createdAt).toBeGreaterThan(0)
  expect(store.getWorkspaces()).toEqual([initial])
  const defaults = store.getSettings()
  addProject(store)
  const custom: Settings = {
    autoCompactContext: false, contextCompactionThreshold: 85, shippedArchiveMinutes: 45,
    fontSize: 18, overviewBackgroundMode: 'image', overviewBackgroundColor: '#123456', overviewWallpaperId: 'test.png',
    defaultAgentId: 'codex', defaultModel: 'custom-model',
    caffeineMode: true, tailscaleHttps: true, tailscaleHttpsPort: 8443, chatLinkBrowser: 'system',
    keybindings: { ...DEFAULT_KEYBINDINGS, toggleSidebar: 'Mod+Y', focusTaskComposer: 'Mod+K', cycleThinking: 'Mod+Shift+T' },
    diffThemes: { dark: 'github-dark', light: 'github-light' },
    crewDefaults: {
      defaultWorkflow: 'preset:Careful',
      workflow: { roles: { verifier: [{ agentId: 'claude', model: 'opus' }] }, maxRounds: 2, maxParallelSessions: 3, budgetUsd: 5 },
      presets: [{ name: 'Careful', pattern: 'builder-verifier', workflow: { roles: { builder: [{ agentId: 'codex' }], verifier: [{ agentId: 'claude' }] }, maxRounds: 1, maxParallelSessions: 4 } }]
    }
  }
  expect(Object.keys(custom).sort()).toEqual(Object.keys(defaults).sort())
  store.setSettings(custom)
  store.setWorkspacePreferences({
    composer: { agentId: 'codex', modelsByAgent: { codex: 'custom-model' }, reasoningByAgentModel: { '["codex","custom-model"]': 'high' } },
    lastProjectId: 'project'
  })
  const work = store.createWorkspace('Work')
  expect(work.id).not.toBe(initial.id)
  expect(store.getActiveWorkspace()).toEqual(initial)
  store.selectWorkspace(work.id)
  expect(store.getSettings()).toEqual(defaults)
  expect(store.getWorkspacePreferences()).toEqual({
    composer: { agentId: '', modelsByAgent: {}, reasoningByAgentModel: {} }, lastProjectId: null
  })
  expect(store.getProjects()).toEqual([])
  expect(store.getProjects(initial.id)[0].finishOnPush).toBe(true)
  expect(store.getWorkspaceDirectory(work.id)).toBe(join(directory, 'workspaces', work.name))
  expect(existsSync(store.getWorkspaceDatabasePath(work.id))).toBe(true)
  expect(existsSync(join(store.getWorkspaceDirectory(work.id), 'codex', 'auth.json'))).toBe(false)
  expect(store.getSettings(initial.id)).toEqual(custom)
  expect(store.getWorkspacePreferences(initial.id).lastProjectId).toBe('project')
  const db = rawDatabase(store.getWorkspaceDatabasePath(work.id))
  expect(db.prepare('SELECT count(*) AS count FROM workspace_settings WHERE workspace_id = ?').get(work.id))
    .toEqual({ count: Object.keys(defaults).length })
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  store.close()
  const reopened = open()
  expect(reopened.getSettings(initial.id)).toEqual(custom)
  expect(reopened.getSettings(work.id)).toEqual(defaults)
})

test('persists every settings field, composer selections and selected project independently across restarts', () => {
  const { open } = fixture()
  let store = open()
  addProject(store)
  const initial = store.getActiveWorkspace()
  const work = store.createWorkspace('Work')
  addProject(store, 'project', work.id)
  const workTask = store.addTask({ ...taskInput('work-task'), workspaceId: work.id })
  store.setSettings({ defaultAgentId: 'codex', caffeineMode: true }, work.id)
  store.setWorkspacePreferences({
    composer: { agentId: 'codex', modelsByAgent: { codex: 'work-model' }, reasoningByAgentModel: { '["codex","work-model"]': 'high' } },
    lastProjectId: 'project'
  }, work.id)
  store.selectWorkspace(work.id)
  const expectedSettings = store.getSettings()
  const expectedPreferences = store.getWorkspacePreferences()
  store.close()
  store = open()
  expect(store.getWorkspaces()).toEqual([initial, work].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)))
  expect(store.getActiveWorkspace()).toEqual(work)
  expect(store.getSettings()).toEqual(expectedSettings)
  expect(store.getWorkspacePreferences()).toEqual(expectedPreferences)
  expect(store.getTask(workTask.id)?.workspaceId).toBe(work.id)
  expect(store.getTasks(initial.id)).toEqual([])
  expect(store.getSettings(initial.id).caffeineMode).toBe(false)
  expect(store.getWorkspacePreferences(initial.id).lastProjectId).toBe(null)
  store.selectWorkspace(initial.id)
  store.close()
  store = open()
  expect(store.getActiveWorkspace()).toEqual(initial)
})

test('persists checkout settings and defaults omitted task records to managed worktrees', () => {
  const { open } = fixture()
  let store = open()
  addProject(store)
  const legacy = store.addTask(taskInput('legacy-checkout'))
  const local = store.addTask({ ...taskInput('local-checkout'), checkoutMode: 'local' })
  const based = store.addTask({ ...taskInput('based-checkout'), checkoutMode: 'worktree', startBase: 'origin/main' })
  expect(legacy.checkoutMode).toBe('worktree')
  expect(local).toMatchObject({ checkoutMode: 'local' })
  expect(based).toMatchObject({ checkoutMode: 'worktree', startBase: 'origin/main' })
  store.close()

  store = open()
  expect(store.getTask(legacy.id)).toMatchObject({ checkoutMode: 'worktree' })
  expect(store.getTask(local.id)).toMatchObject({ checkoutMode: 'local' })
  expect(store.getTask(based.id)).toMatchObject({ checkoutMode: 'worktree', startBase: 'origin/main' })
})

test('persists session kind and parent links, and leaves ordinary tasks unmarked', () => {
  const { open } = fixture()
  let store = open()
  addProject(store)
  const session = store.addTask({ ...taskInput('session'), checkoutMode: 'local', kind: 'session' })
  const child = store.addTask({ ...taskInput('child'), parentTaskId: session.id })
  const plain = store.addTask({ ...taskInput('plain'), kind: 'task' })
  expect(store.updateTask(session.id, { title: 'Renamed' })).toMatchObject({ kind: 'session', title: 'Renamed' })
  store.close()

  store = open()
  expect(store.getTask(session.id)).toMatchObject({ kind: 'session', checkoutMode: 'local' })
  expect(store.getTask(child.id)).toMatchObject({ parentTaskId: session.id })
  expect(store.getTask(child.id)).not.toHaveProperty('kind')
  expect(store.getTask(plain.id)).not.toHaveProperty('kind')
  expect(store.getTask(plain.id)).not.toHaveProperty('parentTaskId')
  expect(store.getTasks().find((task) => task.id === session.id)).toMatchObject({ kind: 'session' })
  expect(store.getTasks().find((task) => task.id === child.id)).toMatchObject({ parentTaskId: session.id })
})

test('does not share mutable defaults, returned preferences or caller-owned objects', () => {
  const { open } = fixture()
  const store = open()
  const work = store.createWorkspace('Work')
  const settings = store.getSettings()
  settings.keybindings.toggleSidebar = 'Mutated'
  const preferences = store.getWorkspacePreferences()
  preferences.composer.modelsByAgent.codex = 'Mutated'
  expect(store.getSettings().keybindings.toggleSidebar).toBe('Mod+B')
  expect(store.getSettings(work.id).keybindings.toggleSidebar).toBe('Mod+B')
  expect(store.getWorkspacePreferences().composer.modelsByAgent).toEqual({})
  store.setWorkspacePreferences(preferences, work.id)
  preferences.composer.modelsByAgent.codex = 'Changed again'
  expect(store.getWorkspacePreferences(work.id).composer.modelsByAgent.codex).toBe('Mutated')
  const db = rawDatabase(store.getWorkspaceDatabasePath('default'))
  db.prepare("UPDATE workspace_settings SET value = 'broken json' WHERE key = 'keybindings'").run()
  store.getSettings().keybindings.toggleSidebar = 'Changed fallback'
  expect(store.getSettings(work.id).keybindings.toggleSidebar).toBe('Mod+B')
  db.prepare("DELETE FROM workspace_settings WHERE key = 'keybindings'").run()
  store.getSettings().keybindings.toggleSidebar = 'Changed missing default'
  expect(store.getSettings(work.id).keybindings.toggleSidebar).toBe('Mod+B')
})

test('validates bounded normalized names, duplicates and unknown workspace IDs', () => {
  const { open } = fixture()
  const store = open()
  for (const name of ['', '   ', 'x'.repeat(MAX_WORKSPACE_NAME_LENGTH + 1), 'A\nB', 'A\u0000B', 'A\u200bB']) {
    expect(() => store.createWorkspace(name)).toThrow(/Workspace name/)
  }
  const work = store.createWorkspace('  Work   account  ')
  expect(work.name).toBe('Work account')
  for (const name of ['work account', 'WORK ACCOUNT', 'Ｗork account']) {
    expect(() => store.createWorkspace(name)).toThrow(/already exists/)
  }
  expect(() => store.renameWorkspace(work.id, ' DEFAULT ')).toThrow(/already exists/)
  expect(() => store.renameWorkspace(work.id, ' ')).toThrow(/Workspace name/)
  expect(store.renameWorkspace(work.id, 'WORK ACCOUNT').id).toBe(work.id)
  expect(store.createWorkspace('x'.repeat(MAX_WORKSPACE_NAME_LENGTH)).name).toHaveLength(MAX_WORKSPACE_NAME_LENGTH)
  expect(() => store.selectWorkspace('missing')).toThrow(/not found/)
  expect(() => store.renameWorkspace('missing', 'Name')).toThrow(/not found/)
  expect(() => store.getSettings('missing')).toThrow(/not found/)
  expect(() => store.setSettings({ caffeineMode: true }, 'missing')).toThrow(/not found/)
  expect(() => store.getWorkspacePreferences('missing')).toThrow(/not found/)
  expect(() => store.getWorkspaceDirectory('../outside')).toThrow(/not found/)
  expect(store.getActiveWorkspace().id).toBe(DEFAULT_WORKSPACE_ID)
})

test('renaming moves credentials to the named folder and keeps workspace identity stable', () => {
  const { open } = fixture()
  let store = open()
  const initial = store.getActiveWorkspace()
  const directory = store.getWorkspaceDirectory(initial.id)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'auth.json'), 'test credential marker')
  const projectPath = join(directory, 'projects', 'cloned')
  mkdirSync(projectPath, { recursive: true })
  store.addProject({
    id: 'cloned', name: 'cloned', path: projectPath, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
  })
  store.renameWorkspace(initial.id, 'Personal')
  expect(store.getProjects(initial.id)[0].path).toBe(join(directory, '..', 'Personal', 'projects', 'cloned'))
  const replacement = store.createWorkspace('Default')
  store.selectWorkspace(replacement.id)
  expect(store.getWorkspaceDirectory(initial.id)).toBe(join(directory, '..', 'Personal'))
  store.close()
  store = open()
  expect(store.getWorkspaces()).toHaveLength(2)
  expect(store.getActiveWorkspace()).toEqual(replacement)
  expect(store.getWorkspaces().find((entry) => entry.id === initial.id)?.name).toBe('Personal')
  expect(readFileSync(join(store.getWorkspaceDirectory(initial.id), 'auth.json'), 'utf8')).toBe('test credential marker')
  expect(existsSync(store.getWorkspaceDatabasePath(replacement.id))).toBe(true)
  expect(existsSync(join(store.getWorkspaceDirectory(replacement.id), 'auth.json'))).toBe(false)
})

test('recovers missing or invalid active selections deterministically and persists the recovery', () => {
  const { open, directory } = fixture()
  let store = open()
  const work = store.createWorkspace('Work')
  store.selectWorkspace(work.id)
  store.close()
  const configFile = join(directory, 'config.json')
  const config = JSON.parse(readFileSync(configFile, 'utf8'))
  config.activeWorkspaceId = 'missing'
  writeFileSync(configFile, JSON.stringify(config))
  store = open()
  expect(store.getActiveWorkspace().id).toBe(DEFAULT_WORKSPACE_ID)
  expect(JSON.parse(readFileSync(configFile, 'utf8')).activeWorkspaceId).toBe(DEFAULT_WORKSPACE_ID)
  store.selectWorkspace(work.id)
  store.close()
  delete config.activeWorkspaceId
  writeFileSync(configFile, JSON.stringify(config))
  store = open()
  expect(store.getActiveWorkspace().id).toBe(DEFAULT_WORKSPACE_ID)
})

test('enforces foreign keys, immutable task ownership and independent project selection', () => {
  const { open } = fixture()
  const store = open()
  addProject(store)
  const defaultTask = store.addTask(taskInput('default-task'))
  const work = store.createWorkspace('Work')
  store.selectWorkspace(work.id)
  addProject(store)
  const workTask = store.addTask(taskInput('work-task'))
  expect(defaultTask.workspaceId).toBe(DEFAULT_WORKSPACE_ID)
  expect(workTask.workspaceId).toBe(work.id)
  expect(store.getTasks(work.id)).toEqual([workTask])
  expect(store.getTasks(DEFAULT_WORKSPACE_ID)).toEqual([defaultTask])
  expect(store.getTasks()).toHaveLength(2)
  const patch = { workspaceId: work.id, title: 'Reassigned' }
  expect(() => store.updateTask(defaultTask.id, patch)).toThrow(/ownership cannot change/)
  expect(store.updateTask(defaultTask.id, { title: 'Updated' })?.workspaceId).toBe(DEFAULT_WORKSPACE_ID)
  expect(() => store.addTask({ ...taskInput('invalid'), workspaceId: 'missing' })).toThrow(/not found/)
  const db = rawDatabase(store.getWorkspaceDatabasePath(work.id))
  expect(() => db.prepare("UPDATE tasks SET workspace_id = 'missing' WHERE id = ?").run(workTask.id)).toThrow(/FOREIGN KEY/)
  expect(() => db.prepare('UPDATE tasks SET workspace_id = NULL WHERE id = ?').run(workTask.id)).toThrow(/NOT NULL/)
  expect(() => db.prepare('DELETE FROM workspaces WHERE id = ?').run(work.id)).toThrow(/FOREIGN KEY/)
  expect(() => db.prepare("INSERT INTO workspace_settings VALUES ('missing', 'key', 'value')").run()).toThrow(/FOREIGN KEY/)
  expect(() => db.prepare("INSERT INTO workspace_preferences VALUES ('missing', '{}', NULL)").run()).toThrow(/FOREIGN KEY/)
  expect(() => store.setWorkspacePreferences({ lastProjectId: 'missing' })).toThrow(expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(/FOREIGN KEY/) }) }))
  store.setWorkspacePreferences({ lastProjectId: 'project' })
  store.setWorkspacePreferences({ lastProjectId: 'project' }, DEFAULT_WORKSPACE_ID)
  store.removeProject('project')
  expect(store.getWorkspacePreferences().lastProjectId).toBe(null)
  expect(store.getWorkspacePreferences(DEFAULT_WORKSPACE_ID).lastProjectId).toBe('project')
  expect(store.getWorkspaces()).toHaveLength(2)
  expect(store.getTasks().map((task) => task.id)).toEqual([defaultTask.id])
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
})

test('loads pull request metadata only for the current task revision', () => {
  const { open } = fixture()
  const store = open()
  addProject(store)
  const task = store.addTask({ ...taskInput('pull-request-task'), headCommit: 'current-head' })
  store.linkPullRequest(task.id, {
    repository: 'Developer/Project', number: 17, headSha: 'current-head',
    sourceBranch: 'task-branch', targetBranch: 'main'
  })

  const pullRequest = { number: 17, url: 'https://github.com/developer/project/pull/17' }
  expect(store.getTask(task.id)?.pullRequest).toEqual(pullRequest)
  expect(store.getTasks()[0].pullRequest).toEqual(pullRequest)

  store.close()
  const reopened = open()
  expect(reopened.getTask(task.id)?.pullRequest).toEqual(pullRequest)
  expect(reopened.getTasks()[0].pullRequest).toEqual(pullRequest)

  expect(reopened.updateTask(task.id, { headCommit: 'new-head' })?.pullRequest).toBeUndefined()
  expect(reopened.getTask(task.id)?.pullRequest).toBeUndefined()
  expect(reopened.getTasks()[0].pullRequest).toBeUndefined()

  expect(reopened.updateTask(task.id, { headCommit: 'current-head', deliveryStatus: 'approved' })?.pullRequest).toEqual(pullRequest)
  expect(reopened.getTask(task.id)?.pullRequest).toEqual(pullRequest)
})


test('opens and migrates only the active workspace until another workspace is selected', () => {
  const { open, directory } = fixture()
  const inactiveId = '00000000-0000-0000-0000-000000000002'
  const inactiveDirectory = join(directory, 'workspaces', 'Later')
  mkdirSync(inactiveDirectory, { recursive: true })
  const inactiveDatabase = join(inactiveDirectory, 'anvil.db')
  migrateBefore(inactiveDatabase, 12)
  const before = readFileSync(inactiveDatabase)
  writeFileSync(join(directory, 'config.json'), JSON.stringify({
    version: 1,
    workspaces: [
      { id: 'default', name: 'Default', createdAt: 1 },
      { id: inactiveId, name: 'Later', createdAt: 2 }
    ],
    activeWorkspaceId: 'default'
  }))
  const store = open()
  expect(store.getOpenedWorkspaces().map((workspace) => workspace.id)).toEqual(['default'])
  expect(store.getTasks()).toEqual([])
  expect(store.getTask('unknown')).toBeUndefined()
  expect(store.getPullRequestsToRefresh()).toEqual([])
  expect(readFileSync(inactiveDatabase)).toEqual(before)
  expect(existsSync(`${inactiveDatabase}-wal`)).toBe(false)

  store.selectWorkspace(inactiveId)
  expect(store.getOpenedWorkspaces()).toHaveLength(2)
  expect(store.getSettings()).toEqual(store.getSettings('default'))
  expect(store.getWorkspacePreferences().lastProjectId).toBeNull()
  const migrated = rawDatabase(inactiveDatabase)
  expect(migrated.prepare("SELECT name FROM sqlite_master WHERE name = 'task_executions'").get()).toBeDefined()
  migrated.close()
  addProject(store)
  store.addTask({ ...taskInput('running-later'), status: 'running' })
  store.selectWorkspace('default')
  store.selectWorkspace(inactiveId)
  expect(store.getTask('running-later')?.status).toBe('running')
  store.selectWorkspace('default')
  store.close()

  const reopened = open()
  expect(reopened.getOpenedWorkspaces().map((workspace) => workspace.id)).toEqual(['default'])
  reopened.selectWorkspace(inactiveId)
  expect(reopened.getTask('running-later')).toMatchObject({ status: 'pending', error: 'Interrupted by app restart' })
})

test('keeps the active workspace when opening another workspace fails', () => {
  const { open, directory } = fixture()
  const store = open()
  const other = store.createWorkspace('Broken')
  store.close()
  writeFileSync(join(directory, 'workspaces', 'Broken', 'anvil.db'), 'invalid database')
  const reopened = open()
  expect(() => reopened.selectWorkspace(other.id)).toThrow()
  expect(reopened.getActiveWorkspace().id).toBe('default')
  expect(JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8')).activeWorkspaceId).toBe('default')
})

test('drops the legacy task style column and keeps existing tasks', () => {
  const { open, directory, database } = fixture()
  const migrationNames = readdirSync(migrationsFolder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const dropStyleMigrationIndex = migrationNames.indexOf('20261111134937_drop_task_style')
  expect(dropStyleMigrationIndex).toBeGreaterThan(0)

  const workspaceDirectory = join(directory, 'workspaces', 'Default')
  mkdirSync(workspaceDirectory, { recursive: true })
  const workspaceDatabase = join(workspaceDirectory, 'anvil.db')
  migrateBefore(workspaceDatabase, dropStyleMigrationIndex)
  const before = rawDatabase(workspaceDatabase)
  before.prepare("INSERT OR IGNORE INTO workspaces(id, name, name_key, created_at) VALUES ('default', 'Default', 'default', 1)").run()
  before.prepare("INSERT INTO projects(id, name, path, created_at) VALUES ('project', 'Project', '/test/project', 1)").run()
  before.prepare("INSERT INTO tasks(id, style, checkout_mode, project_id, agent_id, agent_label, prompt, title, cwd, status, started_at, delivery_status) VALUES ('legacy', 'quick', 'local', 'project', 'codex', 'Codex', 'Task', 'Task', '/test/project', 'succeeded', 1, 'approved')").run()
  before.prepare("INSERT INTO task_events(id, task_id, ts, stream, kind, category, text) VALUES ('event', 'legacy', 1, 'system', 'delivery', 'system', 'kept')").run()
  before.close()
  writeFileSync(database, JSON.stringify({
    version: 1,
    workspaces: [{ id: 'default', name: 'Default', createdAt: 1 }],
    activeWorkspaceId: 'default'
  }))

  const store = open()
  expect(store.getTask('legacy')).toMatchObject({ checkoutMode: 'local', deliveryStatus: 'approved' })
  expect(store.getTask('legacy')).not.toHaveProperty('style')
  store.close()
  const migrated = rawDatabase(workspaceDatabase)
  expect(migrated.prepare("SELECT name FROM pragma_table_info('tasks') WHERE name = 'style'").all()).toEqual([])
  expect(migrated.prepare('SELECT count(*) AS count FROM task_events WHERE task_id = ?').get('legacy')).toEqual({ count: 1 })
})

test('migrates legacy tasks to the worktree checkout strategy', () => {
  const { open, directory, database } = fixture()
  const migrationNames = readdirSync(migrationsFolder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const checkoutMigrationIndex = migrationNames.indexOf('20260915044519_medical_yellow_claw')
  expect(checkoutMigrationIndex).toBeGreaterThan(0)

  const workspaceDirectory = join(directory, 'workspaces', 'Default')
  mkdirSync(workspaceDirectory, { recursive: true })
  const workspaceDatabase = join(workspaceDirectory, 'anvil.db')
  migrateBefore(workspaceDatabase, checkoutMigrationIndex)
  const before = rawDatabase(workspaceDatabase)
  before.prepare("INSERT OR IGNORE INTO workspaces(id, name, name_key, created_at) VALUES ('default', 'Default', 'default', 1)").run()
  before.prepare("INSERT INTO projects(id, name, path, created_at) VALUES ('project', 'Project', '/test/project', 1)").run()
  before.prepare("INSERT INTO tasks(id, project_id, agent_id, agent_label, prompt, title, cwd, status, started_at, delivery_status) VALUES ('legacy', 'project', 'codex', 'Codex', 'Task', 'Task', '/test/project', 'succeeded', 1, 'reviewable')").run()
  before.close()
  writeFileSync(database, JSON.stringify({
    version: 1,
    workspaces: [{ id: 'default', name: 'Default', createdAt: 1 }],
    activeWorkspaceId: 'default'
  }))

  const store = open()
  expect(store.getTask('legacy')).toMatchObject({ checkoutMode: 'worktree' })
  store.close()
  const migrated = rawDatabase(workspaceDatabase)
  const taskSchema = migrated.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'tasks'").get() as { sql: string }
  expect(taskSchema.sql).toContain("CHECK(\"checkout_mode\" IN ('worktree', 'local'))")
  expect(migrated.prepare('SELECT checkout_mode, start_base FROM tasks WHERE id = ?').get('legacy'))
    .toEqual({ checkout_mode: 'worktree', start_base: null })
})

test('migrates and preserves owned merge-conflict delivery sessions across restart', () => {
  const { open, directory, database } = fixture()
  const migrationNames = readdirSync(migrationsFolder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const conflictMigrationIndex = migrationNames.indexOf('20260915141851_nasty_the_fallen')
  expect(conflictMigrationIndex).toBeGreaterThan(0)

  const workspaceDirectory = join(directory, 'workspaces', 'Default')
  mkdirSync(workspaceDirectory, { recursive: true })
  const workspaceDatabase = join(workspaceDirectory, 'anvil.db')
  migrateBefore(workspaceDatabase, conflictMigrationIndex)
  const before = rawDatabase(workspaceDatabase)
  before.prepare("INSERT OR IGNORE INTO workspaces(id, name, name_key, created_at) VALUES ('default', 'Default', 'default', 1)").run()
  before.prepare("INSERT INTO projects(id, name, path, created_at) VALUES ('project', 'Project', '/test/project', 1)").run()
  before.prepare("INSERT INTO tasks(id, project_id, agent_id, agent_label, prompt, title, cwd, status, started_at, delivery_status) VALUES ('legacy', 'project', 'codex', 'Codex', 'Task', 'Task', '/test/project', 'succeeded', 1, 'reviewable')").run()
  before.close()
  writeFileSync(database, JSON.stringify({
    version: 1,
    workspaces: [{ id: 'default', name: 'Default', createdAt: 1 }],
    activeWorkspaceId: 'default'
  }))

  let store = open()
  expect(store.getTask('legacy')?.deliveryStatus).toBe('reviewable')
  const conflict = {
    id: 'conflict-session', taskId: 'legacy', workspaceId: 'default', projectId: 'project',
    repositoryRoot: '/test/project', sourceBranch: 'task', targetBranch: 'main',
    sourceCommit: 'a'.repeat(40), targetCommit: 'b'.repeat(40), mergeHeadCommit: 'a'.repeat(40),
    conflictedFiles: ['src/conflicted.ts'], requestedAction: 'merge_and_push' as const,
    pushPreview: {
      targetBranch: 'main', targetCommit: 'b'.repeat(40), remote: 'origin' as const,
      remoteTargetCommit: 'c'.repeat(40), remoteUrlHash: 'f'.repeat(64)
    },
    createdAt: 123
  }
  store.updateTask('legacy', { deliveryStatus: 'merge_conflict', mergeConflict: conflict })
  store.close()

  store = open()
  expect(store.getTask('legacy')).toMatchObject({
    status: 'succeeded', deliveryStatus: 'merge_conflict', mergeConflict: conflict
  })
  expect(() => store.deleteTaskCascade('legacy')).toThrow(/Abort the paused merge/)
  expect(() => store.removeProject('project')).toThrow(/Abort the paused task merge/)
  const taskSchema = rawDatabase(workspaceDatabase)
    .prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'tasks'").get() as { sql: string }
  expect(taskSchema.sql).toContain("'merge_conflict'")
})

test('replaces removed crew agents in stored defaults, presets and local overrides', () => {
  const store = fixture().open()
  const db = rawDatabase(store.getWorkspaceDatabasePath('default'))
  const builder = { agentId: 'claude', model: 'opus', reasoningEffort: 'high' }
  const reviewer = { agentId: 'opencode', model: 'old-model', reasoningEffort: 'old-effort', lens: 'security' }
  const workflow = { roles: { builder: [builder], reviewer: [reviewer] }, maxRounds: 2 }
  const defaults = { workflow, presets: [{ name: 'Review', pattern: 'single', workflow }], defaultWorkflow: 'preset:Review' }
  db.prepare("INSERT OR REPLACE INTO workspace_settings (workspace_id, key, value) VALUES ('default', 'crewDefaults', ?)").run(JSON.stringify(defaults))

  const saved = store.getSettings().crewDefaults
  expect(saved.defaultWorkflow).toBe('preset:Review')
  for (const result of [saved.workflow, saved.presets[0].workflow, normalizeCrewWorkflow(workflow)]) {
    expect(result.roles).toStrictEqual({ builder: [builder], reviewer: [{ agentId: 'codex', lens: 'security' }] })
  }
})

test('keeps legacy designs on disk and falls back from a removed composer agent', () => {
  const { open } = fixture()
  const store = open()
  addProject(store)
  store.addTask(taskInput('legacy'))
  store.setWorkspacePreferences({ composer: { agentId: 'opencode', modelsByAgent: {}, reasoningByAgentModel: {} } })
  const db = rawDatabase(store.getWorkspaceDatabasePath('default'))
  db.exec("INSERT INTO designs (id, workspace_id, name, created_at) VALUES ('old', 'default', 'Old', 1)")
  db.exec("UPDATE tasks SET design_id = 'old', project_id = NULL WHERE id = 'legacy'")
  store.close()
  const reopened = open()
  expect(reopened.getTasks()).toEqual([])
  expect(reopened.getTask('legacy')).toBeUndefined()
  expect(reopened.getWorkspacePreferences().composer.agentId).toBe('codex')
  expect(db.prepare("SELECT id FROM designs WHERE id = 'old'").get()).toMatchObject({ id: 'old' })
})

test('board card lane migration keeps existing cards and persists manual moves', () => {
  const { open, directory, database } = fixture()
  const index = readdirSync(migrationsFolder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().indexOf('20261216192818_board_card_lanes')
  expect(index).toBeGreaterThan(0)
  const workspaceDirectory = join(directory, 'workspaces', 'Default')
  mkdirSync(workspaceDirectory, { recursive: true })
  const path = join(workspaceDirectory, 'anvil.db')
  migrateBefore(path, index)
  const before = rawDatabase(path)
  before.prepare("INSERT OR IGNORE INTO workspaces(id, name, name_key, created_at) VALUES ('default', 'Default', 'default', 1)").run()
  before.prepare("INSERT INTO board_cards(id, workspace_id, title, description, status, priority, created_at) VALUES ('card', 'default', 'Review', 'Details', 'todo', 'high', 1)").run()
  before.close()
  writeFileSync(database, JSON.stringify({
    version: 1, workspaces: [{ id: 'default', name: 'Default', createdAt: 1 }], activeWorkspaceId: 'default'
  }))
  const store = open()
  expect(store.getBoardCards('default')).toMatchObject([{ id: 'card', status: 'todo', priority: 'high', description: 'Details' }])
  for (const status of ['in-review', 'done', 'backlog', 'todo', 'canceled'] as const) {
    expect(store.updateBoardCard('default', 'card', { status }).status).toBe(status)
  }
  store.close()
  expect(open().getBoardCards('default')).toMatchObject([{ id: 'card', status: 'canceled' }])
})
