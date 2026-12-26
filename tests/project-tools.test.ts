import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Project, Task } from '@anvil/protocol/types'
import { PROJECT_TOOLS, SESSION_TOOLS, ProjectToolServer, projectToolCall } from '../apps/server/src/project-tools/server'
import { createProjectToolHandler, TASKS_PER_TASK } from '../apps/server/src/project-tools/actions'

const caller = { id: 'caller', workspaceId: 'w1', agentId: 'codex', model: 'gpt', reasoningEffort: 'high', title: 'Plan the app' } as Task

function fixture(owner: Task = caller, existing: Task[] = []) {
  const projects: Project[] = []
  const events: Array<[string, string]> = []
  let tasks = 0
  const invoke = vi.fn(async (channel: string, input: Record<string, unknown>) => {
    if (channel === 'tasks:start') return { id: `task-${++tasks}`, title: String(input.prompt).slice(0, 20) } as Task
    const name = channel === 'projects:create' ? String(input.name) : channel === 'projects:clone' ? 'cloned' : 'folder'
    const project = { id: `p-${projects.length + 1}`, name, path: String(input.path ?? `/ws/projects/${name}`) } as Project
    projects.push(project)
    return project
  })
  const initRepository = vi.fn(async () => {})
  const markShipped = vi.fn()
  const handle = createProjectToolHandler({
    store: { readConversation: () => [], getConversationState: () => ({}), getTask: (id) => id === owner.id ? owner : existing.find((task) => task.id === id), getTasks: () => existing, getProjects: () => projects, getActiveWorkspace: () => ({ id: 'w1' }) as never, updateTask: () => undefined, getTaskReport: () => undefined },
    steerWorker: vi.fn(),
    markShipped,
    invoke: invoke as never,
    initRepository,
    recordSystemEvent: (taskId, text) => { events.push([taskId, text]) }
  })
  return { projects, events, invoke, initRepository, markShipped, handle }
}

test('parses project tool arguments', () => {
  expect(projectToolCall('anvil_create_project', { name: 'shop', prompt: ' Build it ' })).toEqual({
    name: 'anvil_create_project', source: { kind: 'new', name: 'shop' }, prompt: 'Build it'
  })
  expect(() => projectToolCall('anvil_create_project', { name: 'a', path: '/b' })).toThrow('exactly one')
  expect(() => projectToolCall('anvil_create_project', {})).toThrow('exactly one')
  expect(() => projectToolCall('anvil_start_task', { project_id: 'p', prompt: 'x', extra: 1 })).toThrow('Unsupported argument')
  expect(() => projectToolCall('anvil_unknown', {})).toThrow('Unknown project tool')
})

test('creates a project and starts a task in it with the calling task\'s agent', async () => {
  const f = fixture()
  const result = await f.handle('caller', { name: 'anvil_create_project', source: { kind: 'new', name: 'shop' }, prompt: 'Build a shop' })
  expect(result).toEqual({ project: { id: 'p-1', name: 'shop', path: '/ws/projects/shop' }, task: { id: 'task-1', title: 'Build a shop' } })
  expect(f.invoke).toHaveBeenCalledWith('projects:create', { name: 'shop', workspaceId: 'w1' })
  expect(f.invoke).toHaveBeenCalledWith('tasks:start', {
    workspaceId: 'w1', projectId: 'p-1', agentId: 'codex', prompt: 'Build a shop', parentTaskId: 'caller', model: 'gpt', reasoningEffort: 'high'
  })
  expect(f.events).toContainEqual(['task-1', 'Started by task "Plan the app"'])
})

test('creates and initializes a missing folder, and reuses a folder already added', async () => {
  const f = fixture()
  const root = await mkdtemp(join(tmpdir(), 'anvil-project-tools-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'nested', 'game')
  await f.handle('caller', { name: 'anvil_create_project', source: { kind: 'folder', path } })
  expect((await stat(path)).isDirectory()).toBe(true)
  expect(f.initRepository).toHaveBeenCalledWith(path)
  expect(f.invoke).toHaveBeenCalledWith('projects:add', { path, workspaceId: 'w1' })
  const again = await f.handle('caller', { name: 'anvil_create_project', source: { kind: 'folder', path } })
  expect(again).toEqual({ project: { id: 'p-1', name: 'folder', path } })
  expect(f.invoke).toHaveBeenCalledTimes(1)
  await expect(f.handle('caller', { name: 'anvil_create_project', source: { kind: 'folder', path: 'relative' } })).rejects.toThrow('absolute')
})

test('starts tasks in existing projects up to a limit per task', async () => {
  const f = fixture()
  await f.handle('caller', { name: 'anvil_create_project', source: { kind: 'new', name: 'api' } })
  await expect(f.handle('caller', { name: 'anvil_start_task', projectId: 'nope', prompt: 'x' })).rejects.toThrow('Project not found')
  for (let index = 0; index < TASKS_PER_TASK; index++) await f.handle('caller', { name: 'anvil_start_task', projectId: 'p-1', prompt: 'Fix it' })
  await expect(f.handle('caller', { name: 'anvil_start_task', projectId: 'p-1', prompt: 'Fix it' })).rejects.toThrow('ask the user')
  const created = await f.handle('caller', { name: 'anvil_create_project', source: { kind: 'new', name: 'web' }, prompt: 'Build' })
  expect(created).toMatchObject({ project: { name: 'web' }, taskError: expect.stringContaining('ask the user') })
})

test('caps a session by its tasks in flight instead of its lifetime total', async () => {
  const session = { ...caller, id: 'session', kind: 'session', prompt: 'Fix it' } as Task
  const children: Task[] = []
  const f = fixture(session, children)
  const start = () => f.handle('session', { name: 'anvil_start_task', projectId: 'p-1', prompt: 'Fix it' })
  await f.handle('session', { name: 'anvil_create_project', source: { kind: 'new', name: 'api' } })
  for (let index = 0; index < TASKS_PER_TASK + 2; index++) await start()
  expect(f.invoke).toHaveBeenLastCalledWith('tasks:start', expect.objectContaining({ parentTaskId: 'session' }))

  const child = (id: string, patch: Partial<Task>) => ({ id, workspaceId: 'w1', parentTaskId: 'session', status: 'running', ...patch }) as Task
  children.push(
    ...Array.from({ length: TASKS_PER_TASK - 1 }, (_, index) => child(`child-${index}`, { status: index % 2 ? 'running' : 'pending' })),
    child('finished', { status: 'succeeded' }),
    child('archived', { settledAt: 1 }),
    child('elsewhere', { parentTaskId: 'another-session' })
  )
  await start()
  children.push(child('last', {}))
  await expect(start()).rejects.toThrow(`This session already has ${TASKS_PER_TASK} tasks in flight; wait for one to finish`)
  children[0] = child('child-0', { status: 'succeeded' })
  await start()
})

test('serves the project tools over MCP to the agent turn that owns them', async () => {
  const handle = vi.fn(async () => ({ projects: [] }))
  const server = new ProjectToolServer(handle)
  onTestFinished(() => server.close())
  const connection = await server.open('caller')
  const client = new Client({ name: 'project-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  onTestFinished(() => client.close())
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['anvil_list_projects', 'anvil_create_project', 'anvil_start_task'])
  const result = await client.callTool({ name: 'anvil_list_projects', arguments: {} })
  expect(result.content).toEqual([{ type: 'text', text: '{"projects":[]}' }])
  expect(handle).toHaveBeenCalledWith('caller', { name: 'anvil_list_projects' })
  connection.close()
  await expect(client.callTool({ name: 'anvil_list_projects', arguments: {} })).rejects.toThrow()
})

test('forwards the lead’s title only as a run label, keeping the request intact', async () => {
  const f = fixture({ ...caller, kind: 'session', prompt: 'Fix the parser' })
  await f.handle('caller', { name: 'anvil_create_project', source: { kind: 'new', name: 'api' } })
  const call = projectToolCall('anvil_start_task', { project_id: 'p-1', prompt: 'Fix the parser', title: 'Parser fix' })
  await f.handle('caller', call)
  expect(f.invoke).toHaveBeenLastCalledWith('tasks:start', expect.objectContaining({ runTitle: 'Parser fix', prompt: 'Fix the parser' }))
})

test('offers factory choice only to session agents and validates the reason before creating a project', async () => {
  for (const name of ['anvil_start_task', 'anvil_create_project']) {
    expect(SESSION_TOOLS.find(tool => tool.name === name)?.inputSchema.properties).toHaveProperty('factory_id')
    expect(PROJECT_TOOLS.find(tool => tool.name === name)?.inputSchema.properties).not.toHaveProperty('factory_id')
  }
  const args = { name: 'app', prompt: 'Implement it', factory_id: 'builder' }
  expect(() => projectToolCall('anvil_create_project', args)).toThrow('routing_reason')
  expect(() => projectToolCall('anvil_create_project', { ...args, routing_reason: 'x'.repeat(241) })).toThrow('routing_reason')
  const call = projectToolCall('anvil_create_project', { ...args, routing_reason: 'A focused change.' })
  const f = fixture({ ...caller, kind: 'session', prompt: 'Implement it' })
  await f.handle('caller', call)
  expect(f.invoke).toHaveBeenLastCalledWith('tasks:start', expect.objectContaining({
    factoryId: 'builder', routingReason: 'A focused change.'
  }))
})

test('forwards session prerequisite ids and planned paths to managed checkouts', async () => {
  const f = fixture({ ...caller, kind: 'session', prompt: 'Implement both' })
  await f.handle(caller.id, { name: 'anvil_create_project', source: { kind: 'new', name: 'UI' } })
  const args = { project_id: 'p-1', prompt: 'Build views', depends_on: ['first', 'first'], expected_files: ['view.ts'] }
  const call = projectToolCall('anvil_start_task', args)
  await f.handle(caller.id, call)
  expect(f.invoke).toHaveBeenCalledWith('tasks:start', expect.objectContaining({ dependsOn: ['first'], expectedFiles: ['view.ts'] }))
  expect(() => projectToolCall('anvil_start_task', { ...args, depends_on: [] })).toThrow('prerequisite')
  expect(() => projectToolCall('anvil_start_task', { ...args, depends_on: 'first' })).toThrow('depends_on')
})

test('marks only this session’s own tasks as shipped', async () => {
  const session = { ...caller, kind: 'session' } as Task
  const mine = { id: 'mine', workspaceId: 'w1', parentTaskId: 'caller', title: 'Parser', headCommit: 'a'.repeat(40) } as Task
  const f = fixture(session, [mine, { ...mine, id: 'theirs', parentTaskId: 'another-session' }])
  const call = projectToolCall('anvil_mark_task_shipped', { task_id: 'mine', landed_commit: 'abcdef1' })
  f.markShipped.mockResolvedValueOnce({ status: 'shipped', landed: { task: mine, targetBranch: 'main', origin: true, landedCommit: 'b'.repeat(40) } })
  expect(await f.handle('caller', call)).toEqual({ status: 'shipped', title: 'Parser', branch: 'main', commit: 'b'.repeat(40), pushed: true })
  expect(f.markShipped).toHaveBeenCalledWith('mine', 'abcdef1')
  f.markShipped.mockResolvedValueOnce({ status: 'already_shipped', task: mine })
  expect(await f.handle('caller', { name: 'anvil_mark_task_shipped', taskId: 'mine' })).toEqual({ status: 'already_shipped', title: 'Parser' })
  await expect(f.handle('caller', { name: 'anvil_mark_task_shipped', taskId: 'theirs' })).rejects.toThrow('Task not found among the tasks this session started')
  expect(f.markShipped).toHaveBeenCalledTimes(2)
  expect(() => projectToolCall('anvil_mark_task_shipped', { task_id: 'mine', landed_commit: '--all' })).toThrow('commit hash')
})

test('rejects questions the user could not answer clearly', () => {
  const ask = (input: Record<string, unknown>) => () => projectToolCall('anvil_ask_user', { title: 'Which one?', ...input })
  expect(ask({ options: [{ label: 'Only' }] })).toThrow('2 to 6')
  expect(ask({ options: [{ label: 'Same' }, { label: 'Same' }] })).toThrow('different label')
  expect(ask({ options: [{ label: 'A' }, { label: 'B' }], recommended: 3 })).toThrow('recommended')
  expect(ask({ recommended: 1 })).toThrow('recommended')
  expect(ask({ title: ' ' })).toThrow('title')
})
