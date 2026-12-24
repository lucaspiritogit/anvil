import { createServer } from 'node:net'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { PortForward } from '@anvil/protocol/ports'
import type { Task } from '@anvil/protocol/types'
import { PortForwardManager } from '../apps/server/src/port-forwards'
import { PreviewManager, type PreviewExit } from '../apps/server/src/previews'
import { AgentProcessManager, handlers, testHome } from './issue-tracker-doubles'
import { rendererEvent } from './renderer-fixture'
import { onTestCleanup } from './test-cleanup'
import { registerTestIpc } from './test-ipc'

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No free port')
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return address.port
}

const SERVER = `
  require('node:fs').writeFileSync('pid', String(process.pid))
  require('node:http').createServer((_, response) => response.end(process.cwd())).listen(process.env.PORT, '127.0.0.1')
`

function checkout(): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-preview-')))
  onTestCleanup(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'server.cjs'), SERVER)
  return directory
}

const command = `"${process.execPath}" server.cjs`
const serverPid = (cwd: string): number => Number(readFileSync(join(cwd, 'pid'), 'utf8'))
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

const stopped = (pid: number): Promise<void> => vi.waitFor(() => expect(alive(pid)).toBe(false))

function setup(startTimeoutMs?: number) {
  const exits: PreviewExit[] = []
  const ports = new PortForwardManager({ broadcast: () => {} })
  const previews = new PreviewManager({ ports, onExit: (exit) => { exits.push(exit) }, ...(startTimeoutMs ? { startTimeoutMs } : {}) })
  onTestCleanup(async () => {
    await previews.close()
    await ports.close()
  })
  const cwd = checkout()
  const start = async (options: Partial<Parameters<PreviewManager['start']>[0]> = {}) => {
    const input = { taskId: 'task', port: await freePort(), command, cwd, environment: process.env, ...options }
    return { grant: await previews.start(input), port: input.port }
  }
  return { ports, previews, exits, cwd, start }
}

test('runs a preview in the given checkout and stops its process with the port', async () => {
  const f = setup()
  const { grant, port } = await f.start({ label: 'Site' })
  expect(grant).toMatchObject({ port, taskId: 'task', label: 'Site', createdBy: 'agent', preview: true })
  expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe(f.cwd)
  const pid = serverPid(f.cwd)
  await f.ports.stop(port)
  await stopped(pid)
  expect(f.ports.list()).toEqual([])
  expect(f.exits).toEqual([])
})

test('stops previews with their task and with the server', async () => {
  const f = setup()
  const other = checkout()
  await f.start()
  await f.start({ taskId: 'other', cwd: other })
  const [first, second] = [serverPid(f.cwd), serverPid(other)]
  await f.previews.stopTask('task')
  await stopped(first)
  expect(alive(second)).toBe(true)
  await f.previews.close()
  await stopped(second)
  await expect(f.start()).rejects.toThrow('closing')
})

test('restarts the task preview on the same port and refuses a port someone else uses', async () => {
  const f = setup()
  const { port } = await f.start()
  const first = serverPid(f.cwd)
  await f.start({ port, label: 'Again' })
  await stopped(first)
  expect(serverPid(f.cwd)).not.toBe(first)
  expect(f.ports.list()).toEqual([{ port, taskId: 'task', label: 'Again', createdBy: 'agent', preview: true }])
  await expect(f.start({ port, taskId: 'other' })).rejects.toThrow('Another task is previewing')
  const taken = createServer()
  await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve))
  onTestCleanup(() => new Promise<void>((resolve) => { taken.close(() => resolve()) }))
  await expect(f.start({ port: (taken.address() as { port: number }).port })).rejects.toThrow('already in use')
})

test('reports commands that exit, never listen or are stopped while starting', async () => {
  const f = setup(400)
  await expect(f.start({ command: 'echo broken config >&2; exit 3' })).rejects.toThrow(/exited \(3\)[\s\S]*broken config/)
  await expect(f.start({ command: `"${process.execPath}" -e "setInterval(() => {}, 1000)"` })).rejects.toThrow('did not listen')
  const slow = setup()
  const starting = slow.start({ command: `"${process.execPath}" -e "setInterval(() => {}, 1000)"` })
  const rejected = expect(starting).rejects.toThrow('stopped before it was ready')
  await new Promise((resolve) => setTimeout(resolve, 200))
  await slow.previews.stopTask('task')
  await rejected
  expect([...f.ports.list(), ...slow.ports.list()]).toEqual([])
})

test('drops the port and tells the task when a preview dies on its own', async () => {
  const f = setup()
  const { port } = await f.start({ label: 'Site' })
  process.kill(serverPid(f.cwd), 'SIGKILL')
  await vi.waitFor(() => expect(f.exits).toEqual([expect.objectContaining({ taskId: 'task', port, label: 'Site' })]))
  expect(f.ports.list()).toEqual([])
})

test('shows the background jobs a task waits for until the user ends the wait', async () => {
  const runtime = registerTestIpc()
  const agents = runtime.agentProcesses as unknown as AgentProcessManager
  const call = (name: string, input?: unknown): any => handlers.get(name)!(rendererEvent, input)
  const project = await call('projects:add', { path: testHome })
  const task: Task = await call('tasks:start', { projectId: project.id, agentId: 'claude', prompt: 'Build a page' })
  await vi.waitFor(() => expect(agents.active.has(task.id)).toBe(true))
  const updates: Task[] = []
  onTestCleanup(runtime.subscribe('task:updated', (payload) => { updates.push(payload as Task) }))
  const jobs = async (): Promise<string[] | undefined> => (await call('tasks:list') as Task[]).find((entry) => entry.id === task.id)?.backgroundJobs
  expect(() => call('tasks:finish-waiting', task.id)).toThrow('no longer waiting')
  agents.wait(task.id, ['npx vite'])
  expect(updates.at(-1)?.backgroundJobs).toEqual(['npx vite'])
  expect(await jobs()).toEqual(['npx vite'])
  agents.emit('usage', { taskId: task.id, inputTokens: 1, outputTokens: 1, cachedTokens: 0, totalTokens: 2, costUsd: null })
  expect(updates.at(-1)?.backgroundJobs).toEqual(['npx vite'])
  await call('tasks:finish-waiting', task.id)
  expect(await jobs()).toBeUndefined()
})

test('a task with a live preview reaches review, and archiving or deleting it stops the preview', async () => {
  const runtime = registerTestIpc()
  const agents = runtime.agentProcesses as unknown as AgentProcessManager
  const call = (name: string, input?: unknown): any => handlers.get(name)!(rendererEvent, input)
  const project = await call('projects:add', { path: testHome })
  const findTask = async (id: string): Promise<Task> => (await call('tasks:list') as Task[]).find((task) => task.id === id)!
  const issue = { key: 'first', title: 'Change', description: 'One change', labels: [], priority: 'medium' as const, dependencies: [], checklist: ['Test'], validation: 'Run test' }

  const reviewWithPreview = async () => {
    const cwd = checkout()
    const port = await freePort()
    const task: Task = await call('tasks:start', { projectId: project.id, agentId: 'claude', prompt: 'Build a page' })
    await vi.waitFor(() => expect(agents.active.has(task.id)).toBe(true))
    agents.plan(task.id, [issue])
    await vi.waitFor(() => expect(agents.active.has(task.id)).toBe(true))
    const denied = await agents.callTool(task.id, 'start_preview', { command, port }, {
      server: 'anvil_ports', selection: { issueTracker: true, cwd, readOnly: true }
    })
    expect(denied).toMatchObject({ isError: true, content: [{ text: 'Previews are unavailable in this turn' }] })
    const started = await agents.callTool(task.id, 'start_preview', { command, port }, {
      server: 'anvil_ports', selection: { issueTracker: true, cwd }
    })
    expect(started.isError, JSON.stringify(started)).toBeFalsy()
    agents.completeIssue(task.id)
    await vi.waitFor(async () => expect(await findTask(task.id)).toMatchObject({ status: 'succeeded', deliveryStatus: 'reviewable' }))
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe(cwd)
    expect(await call('ports:list') as PortForward[]).toEqual([expect.objectContaining({ port, taskId: task.id, preview: true })])
    return { task, pid: serverPid(cwd) }
  }

  const archived = await reviewWithPreview()
  await call('tasks:approve', { taskId: archived.task.id, preview: await call('tasks:merge-preview', archived.task.id) })
  expect(alive(archived.pid)).toBe(true)
  await call('tasks:settle', archived.task.id)
  await stopped(archived.pid)
  await vi.waitFor(async () => expect(await call('ports:list')).toEqual([]))

  const deleted = await reviewWithPreview()
  await call('tasks:delete', deleted.task.id)
  await stopped(deleted.pid)
  await vi.waitFor(async () => expect(await call('ports:list')).toEqual([]))
})
