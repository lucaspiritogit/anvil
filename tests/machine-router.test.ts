import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopMachine } from '@anvil/protocol/desktop-requests'
import { createMachineRouter } from '@anvil/client-runtime'

interface Call { channel: string; input: unknown }

const eventSources: StubEventSource[] = []

class StubEventSource {
  static readonly OPEN = 1
  readyState = 0
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  constructor(readonly url: string) { eventSources.push(this) }
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void {}
}

const remoteProjects = [{ id: 'remote-b', name: 'app' }]
const remoteOrigins: Record<string, string | null> = { 'remote-b': 'https://git.example/B/app.git' }
let calls: Call[]

beforeEach(() => {
  calls = []
  vi.stubGlobal('EventSource', StubEventSource)
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { channel, input } = JSON.parse(init.body) as Call
    calls.push({ channel, input })
    const result = channel === 'projects:list' ? remoteProjects
      : channel === 'projects:origin-url' ? remoteOrigins[input as string] ?? null
      : channel === 'projects:clone' ? { id: 'remote-a', name: 'app' }
      : channel === 'tasks:start' ? { id: 'task-1', workspaceId: 'remote-ws', projectId: (input as { projectId?: string }).projectId }
      : null
    return new Response(JSON.stringify(result), { status: 200 })
  })
})

afterEach(() => { vi.unstubAllGlobals() })

const local = (originUrl: string | null) => async (channel: 'projects:origin-url' | 'projects:list'): Promise<unknown> =>
  channel === 'projects:list' ? [{ id: 'local-a', name: 'app' }] : originUrl

test('a project with a different origin on the machine is not reused by name', async () => {
  const router = createMachineRouter('anvil://app', undefined, undefined)
  const task = await router.start('m1', { agentId: 'claude', prompt: 'hi', projectId: 'local-a' } as never, 'ws', local('https://git.example/A/app.git'))
  const started = calls.find((call) => call.channel === 'tasks:start')
  expect(calls.some((call) => call.channel === 'projects:clone' && (call.input as { url: string }).url === 'https://git.example/A/app.git')).toBe(true)
  expect((started?.input as { projectId: string }).projectId).toBe('remote-a')
  expect(task).toMatchObject({ projectId: 'local-a', machineId: 'm1' })
})

test('a project with the same origin on the machine is reused', async () => {
  const router = createMachineRouter('anvil://app', undefined, undefined)
  await router.start('m1', { agentId: 'claude', prompt: 'hi', projectId: 'local-a' } as never, 'ws', local('https://git.example/B/app.git'))
  expect(calls.some((call) => call.channel === 'projects:clone')).toBe(false)
  expect((calls.find((call) => call.channel === 'tasks:start')?.input as { projectId: string }).projectId).toBe('remote-b')
})

test('a project without an origin falls back to a name match', async () => {
  const router = createMachineRouter('anvil://app', undefined, undefined)
  await router.start('m1', { agentId: 'claude', prompt: 'hi', projectId: 'local-a' } as never, 'ws', local(null))
  expect((calls.find((call) => call.channel === 'tasks:start')?.input as { projectId: string }).projectId).toBe('remote-b')
})

const HOME_ID = 'aaaaaaaaaaaaaaaa'
const LOCAL_ID = 'bbbbbbbbbbbbbbbb'
const OTHER_ID = 'cccccccccccccccc'

async function apiWithMachines(): Promise<{ api: ReturnType<typeof import('@anvil/client-api').createAnvilApi>; urls: string[]; change: (list: import('@anvil/protocol/desktop-requests').DesktopMachine[]) => void; portStops: unknown[] }> {
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    urls.push(url)
    const { channel } = JSON.parse(init.body as string) as { channel: string }
    return Response.json(channel === 'tasks:start' ? { id: 'task-1', workspaceId: 'remote-ws' }
      : channel === 'ports:list' ? []
      : channel === 'terminals:create' ? { sessionId: 'session-1' }
      : null)
  }))
  const { createAnvilApi } = await import('@anvil/client-api')
  let notify: (list: import('@anvil/protocol/desktop-requests').DesktopMachine[]) => void = () => {}
  const initial = [
    { id: HOME_ID, url: 'https://home.example', label: 'home.example', home: true },
    { id: LOCAL_ID, url: 'http://127.0.0.1:4780', label: 'This computer', local: true },
    { id: OTHER_ID, url: 'https://other.example', label: 'other.example' }
  ]
  const portStops: unknown[] = []
  const api = createAnvilApi('anvil://app', {
    platform: 'linux', onSettingsOpen: () => () => {}, pickWallpaper: async () => null, pickProjectFolder: async () => null,
    openPath: async () => '', openPullRequest: async () => {}, openLoginUrl: async () => {}, openAnvilUrl: async () => {},
    browserState: async (taskId) => ({ taskId, open: false, viewport: 'desktop' }),
    browserLayout: async () => {}, browserViewport: async ({ taskId, viewport }) => ({ taskId, open: false, viewport }),
    onBrowserChanged: () => () => {},
    machines: {
      list: async () => initial,
      add: async () => initial,
      remove: async () => initial,
      onChanged: (handler) => { notify = handler; return () => {} }
    },
    ports: {
      remote: () => true,
      forward: async ({ port }) => ({ localPort: port }),
      stop: async (input) => { portStops.push(input) },
      openExternal: async ({ port }) => ({ localPort: port })
    }
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { api, urls, change: (list) => notify(list), portStops }
}

test('a session follows its machine when that machine becomes the home server and back', async () => {
  const { api, urls, change } = await apiWithMachines()
  expect(api.machines?.list().map((machine) => machine.id)).toEqual([LOCAL_ID, OTHER_ID])
  await api.tasks.startOnMachine(LOCAL_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
  urls.length = 0
  await api.tasks.events('task-1')
  expect(urls).toEqual([`anvil://app/machines/${LOCAL_ID}/rpc`])

  change([
    { id: LOCAL_ID, url: 'http://127.0.0.1:4780', label: '127.0.0.1:4780', home: true, local: true },
    { id: HOME_ID, url: 'https://home.example', label: 'home.example' }
  ])
  urls.length = 0
  await api.tasks.events('task-1')
  await api.ports.list('task-1')
  expect(urls).toEqual(['anvil://app/rpc', 'anvil://app/rpc'])
  expect(api.ports.machine('task-1')).toBeUndefined()
  expect(api.machines?.list().map((machine) => machine.id)).toEqual([HOME_ID])

  change([
    { id: HOME_ID, url: 'https://home.example', label: 'home.example', home: true },
    { id: LOCAL_ID, url: 'http://127.0.0.1:4780', label: 'This computer', local: true }
  ])
  urls.length = 0
  await api.tasks.events('task-1')
  expect(urls).toEqual([`anvil://app/machines/${LOCAL_ID}/rpc`])
})

test('port controls target the session machine', async () => {
  const { api, urls, portStops } = await apiWithMachines()
  await api.tasks.startOnMachine(OTHER_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
  urls.length = 0
  await api.ports.list('task-1')
  await api.ports.stop(3000, 'task-1')
  await api.ports.list()
  expect(urls).toEqual([`anvil://app/machines/${OTHER_ID}/rpc`, `anvil://app/machines/${OTHER_ID}/rpc`, 'anvil://app/rpc'])
  expect(portStops).toEqual([{ port: 3000, machineId: OTHER_ID }])
  expect(api.ports.remote('task-1')).toBe(true)
  expect(api.ports.machine('task-1')).toBe(OTHER_ID)
})

test('factories come from the chosen machine and its own workspace', async () => {
  const { api } = await apiWithMachines()
  const requests: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { channel, input } = JSON.parse(init.body as string) as Call
    requests.push([url, channel, input])
    return Response.json(channel === 'workspaces:snapshot' ? { workspace: { id: 'remote-ws' }, tasks: [] } : { items: [], root: '/factories' })
  })
  await api.factories.listOnMachine(LOCAL_ID)
  const rpc = `anvil://app/machines/${LOCAL_ID}/rpc`
  expect(requests.filter((request) => (request as string[])[1] !== 'tasks:list')).toEqual([
    [rpc, 'workspaces:snapshot', undefined],
    [rpc, 'factories:list', 'remote-ws']
  ])
})

test('a session on this computer reports local ports', async () => {
  const { api } = await apiWithMachines()
  await api.tasks.startOnMachine(LOCAL_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
  expect(api.ports.remote('task-1')).toBe(false)
})

const homeEvent = (channel: string, payload: unknown): void => {
  const source = eventSources.filter((item) => item.url === 'anvil://app/events').at(-1)
  source?.onmessage?.({ data: JSON.stringify({ channel, payload }) })
}

const localHome = [
  { id: LOCAL_ID, url: 'http://127.0.0.1:4780', label: '127.0.0.1:4780', home: true, local: true },
  { id: HOME_ID, url: 'https://home.example', label: 'home.example' }
]
const remoteHome = [
  { id: HOME_ID, url: 'https://home.example', label: 'home.example', home: true },
  { id: LOCAL_ID, url: 'http://127.0.0.1:4780', label: 'This computer', local: true }
]

test('home subscribers see native workspace ids while the session machine is home', async () => {
  const { api, change } = await apiWithMachines()
  await api.tasks.startOnMachine(LOCAL_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
  change(localHome)
  const updates: Array<{ workspaceId: string }> = []
  const off = api.tasks.onUpdated((task) => updates.push(task as { workspaceId: string }))
  homeEvent('task:updated', { id: 'task-1', workspaceId: 'remote-ws' })
  off()
  expect(updates.map((task) => task.workspaceId)).toEqual(['remote-ws'])
})

test('a terminal created while its machine is home follows it after switching back', async () => {
  const { api, urls, change } = await apiWithMachines()
  await api.tasks.startOnMachine(LOCAL_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
  change(localHome)
  const { sessionId } = await api.terminals.create({ taskId: 'task-1', cols: 80, rows: 24 })
  change(remoteHome)
  urls.length = 0
  await api.terminals.attach(sessionId)
  expect(urls).toEqual([`anvil://app/machines/${LOCAL_ID}/rpc`])
})

test('machine updates win over a late initial list and disposal releases the host subscription', async () => {
  const off = vi.fn()
  let update!: (list: DesktopMachine[]) => void
  let resolve!: (list: DesktopMachine[]) => void
  const initial = new Promise<DesktopMachine[]>(done => { resolve = done })
  const router = createMachineRouter('anvil://app', {
    list: () => initial, add: async () => [], remove: async () => [],
    onChanged: listener => { update = listener; return off }
  }, undefined)
  const live = [{ id: 'm', label: 'Current', url: 'https://example.test' }]
  const listener = vi.fn()
  router.onMachinesChanged(listener)
  update(live)
  resolve([])
  await initial
  expect(router.machines()).toEqual(live)
  router.close()
  router.close()
  update([])
  expect(listener).toHaveBeenCalledOnce()
  expect(off).toHaveBeenCalledOnce()
})

test('a machine is reachable only when an Anvil server answers its health check', async () => {
  const { api } = await apiWithMachines()
  const health = vi.fn(async (_url: string) => Response.json({ service: 'anvil', ok: true }))
  vi.stubGlobal('fetch', health)
  expect(await api.machines?.reachable(OTHER_ID)).toBe(true)
  expect(await api.machines?.reachable()).toBe(true)
  expect(health.mock.calls.map(([url]) => url)).toEqual([`anvil://app/machines/${OTHER_ID}/health`, 'anvil://app/health'])
  health.mockResolvedValueOnce(Response.json({ error: 'Could not reach the Anvil server' }, { status: 502 }))
  expect(await api.machines?.reachable(OTHER_ID)).toBe(false)
  health.mockResolvedValueOnce(Response.json({ service: 'other', ok: true }))
  expect(await api.machines?.reachable(OTHER_ID)).toBe(false)
  health.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  expect(await api.machines?.reachable(OTHER_ID)).toBe(false)
})

const MACHINE = 'dddddddddddddddd'
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const nativeTask = (id: string, fields: Record<string, unknown> = {}) => ({ id, workspaceId: 'remote-ws', startedAt: 1, ...fields })
const nativeSession = nativeTask('session', { kind: 'session', projectId: 'remote-a' })

async function sessionOnMachine({ session = nativeSession, projectId = 'home-a' as string | undefined } = {}) {
  const state = {
    tasks: [session] as Array<ReturnType<typeof nativeTask>>,
    listFails: false,
    homeWorkspace: 'ws',
    homeProjects: [{ id: 'home-a', name: 'a' }, { id: 'home-b', name: 'b' }],
    remoteProjects: [{ id: 'remote-a', name: 'a' }, { id: 'remote-b', name: 'b' }, { id: 'remote-c', name: 'c' }],
    origins: { 'home-a': 'git:a', 'home-b': 'git:b', 'remote-a': 'git:a', 'remote-b': 'git:b', 'remote-c': 'git:c' } as Record<string, string | null>,
    beforeList: undefined as (() => void) | undefined
  }
  const values = new Map([['anvil.remote-tasks', JSON.stringify([{
    taskId: 'session', machineId: MACHINE, workspaceId: 'ws', ...(projectId ? { projectId } : {}),
    task: { ...session, workspaceId: 'ws', machineId: MACHINE, projectId }
  }])]])
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } } as unknown as Storage
  vi.stubGlobal('fetch', async (url: string, init?: { body: string }) => {
    if (url.endsWith('/health')) return Response.json({ ok: true })
    const { channel, input } = JSON.parse(init!.body) as Call
    const remote = url.includes('/machines/')
    if (channel === 'tasks:list') {
      const listed = [...state.tasks]
      state.beforeList?.()
      return state.listFails ? Response.json({ error: 'down' }, { status: 500 }) : Response.json(listed)
    }
    return Response.json(channel === 'workspaces:snapshot' ? { workspace: { id: state.homeWorkspace }, projects: state.homeProjects }
      : channel === 'projects:list' ? (remote ? state.remoteProjects : state.homeProjects)
      : channel === 'projects:origin-url' ? state.origins[input as string] ?? null
      : null)
  })
  const open = async () => {
    const router = createMachineRouter('anvil://app', {
      list: async () => [{ id: MACHINE, label: 'Laptop', url: 'http://laptop' }], add: async () => [], remove: async () => [], onChanged: () => () => {}
    }, storage)
    await settle()
    const source = eventSources.filter((item) => item.url.includes(MACHINE)).at(-1)!
    source.readyState = 1
    const removed: string[] = []
    router.subscribe<string>('task:deleted', (id) => removed.push(id))
    return {
      router, removed,
      reconnect: async () => { source.onopen?.(); await settle(); await settle(); await settle() },
      send: async (channel: string, payload: unknown) => { source.onmessage?.({ data: JSON.stringify({ channel, payload }) }); await settle(); await settle() },
      shown: () => Object.fromEntries(router.tasksFor('ws', []).map((task) => [task.id, task]))
    }
  }
  return { state, open }
}

test('a refresh finds the tasks of a tracked session and nothing else', async () => {
  const { state, open } = await sessionOnMachine()
  state.tasks.unshift(
    nativeTask('child', { parentTaskId: 'session', projectId: 'remote-a', startedAt: 2 }),
    nativeTask('unrelated', { projectId: 'remote-a', startedAt: 3 }),
    nativeTask('other-child', { parentTaskId: 'untracked', projectId: 'remote-a', startedAt: 4 }))
  const machine = await open()
  await machine.reconnect()
  expect(Object.keys(machine.shown()).sort()).toEqual(['child', 'session'])
  expect(machine.shown().child).toMatchObject({ workspaceId: 'ws', projectId: 'home-a', machineId: MACHINE, parentTaskId: 'session' })
  expect(machine.router.machineOf('child', 'tasks:diff')).toBe(MACHINE)
  expect(machine.router.machineOf({ taskId: 'child' }, 'tasks:steer')).toBe(MACHINE)
  expect(Object.keys((await open()).shown()).sort()).toEqual(['child', 'session'])
})

test('a new child is tracked live before its first event', async () => {
  const { open } = await sessionOnMachine()
  const machine = await open()
  const seen: unknown[] = []
  machine.router.subscribe<{ id: string }>('task:updated', (task) => seen.push(task.id))
  machine.router.subscribe<{ taskId: string }>('task:event', (event) => seen.push(event))
  await machine.send('task:updated', nativeTask('unrelated'))
  await machine.send('task:event', { taskId: 'unrelated' })
  await machine.send('task:updated', nativeTask('child', { parentTaskId: 'session' }))
  await machine.send('task:event', { taskId: 'child' })
  expect(seen).toEqual(['child', { taskId: 'child' }])
})

test('a child maps to the matching home project or to none', async () => {
  const { state, open } = await sessionOnMachine({ session: nativeTask('session', { kind: 'session' }), projectId: undefined })
  state.tasks.push(
    nativeTask('in-b', { parentTaskId: 'session', projectId: 'remote-b' }),
    nativeTask('in-c', { parentTaskId: 'session', projectId: 'remote-c' }),
    nativeTask('none', { parentTaskId: 'session' }))
  const machine = await open()
  await machine.reconnect()
  await vi.waitFor(() => expect(machine.shown()['in-b'].projectId).toBe('home-b'))
  expect(machine.shown()['in-c'].projectId).toBeUndefined()
  expect(machine.shown().none.projectId).toBeUndefined()
  state.homeProjects.push({ id: 'home-c', name: 'renamed' })
  state.origins['home-c'] = 'git:c'
  await machine.reconnect()
  await vi.waitFor(() => expect(machine.shown()['in-c'].projectId).toBe('home-c'))
})

test('a child is not matched by name across different origins or in another home workspace', async () => {
  const { state, open } = await sessionOnMachine()
  state.origins['remote-b'] = 'git:fork'
  state.tasks.push(nativeTask('child', { parentTaskId: 'session', projectId: 'remote-b' }))
  const machine = await open()
  await machine.reconnect()
  await settle()
  expect(machine.shown().child.projectId).toBeUndefined()
  state.origins['remote-b'] = 'git:b'
  state.homeWorkspace = 'elsewhere'
  await machine.reconnect()
  await settle()
  expect(machine.shown().child.projectId).toBeUndefined()
})

test('deleted children stay gone and a failed or foreign list removes nothing', async () => {
  const { state, open } = await sessionOnMachine()
  const child = nativeTask('child', { parentTaskId: 'session' })
  const live = nativeTask('live', { parentTaskId: 'session' })
  state.tasks.push(child, live)
  const machine = await open()
  await machine.reconnect()
  state.listFails = true
  await machine.reconnect()
  state.listFails = false
  const listed = state.tasks
  state.tasks = [nativeTask('foreign', { workspaceId: 'another-ws' })]
  await machine.reconnect()
  expect(Object.keys(machine.shown()).sort()).toEqual(['child', 'live', 'session'])
  expect(machine.removed).toEqual([])

  state.tasks = listed.filter((task) => task.id !== 'child')
  await machine.reconnect()
  expect(machine.removed).toEqual(['child'])
  await machine.send('task:deleted', 'live')
  await machine.send('task:updated', live)
  await machine.reconnect()
  expect(machine.removed).toEqual(['child', 'live'])
  expect(Object.keys(machine.shown())).toEqual(['session'])
})

test('changes that arrive while the task list loads win over it', async () => {
  const { state, open } = await sessionOnMachine()
  state.tasks.push(nativeTask('gone', { parentTaskId: 'session' }))
  const machine = await open()
  state.beforeList = () => {
    void machine.send('task:deleted', 'gone')
    void machine.send('task:updated', nativeTask('new', { parentTaskId: 'session' }))
  }
  await machine.reconnect()
  expect(Object.keys(machine.shown()).sort()).toEqual(['new', 'session'])
})

test('the ship queue checks each machine for its own tasks', async () => {
  const { api } = await apiWithMachines()
  await api.tasks.startOnMachine(OTHER_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
  const requests: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { input } = JSON.parse(init.body as string) as Call
    requests.push([url, input])
    return Response.json(input)
  })
  expect(await api.tasks.checkIntegration(['home-1', 'task-1', 'home-2'])).toEqual(['home-1', 'home-2', 'task-1'])
  expect(requests).toEqual([['anvil://app/rpc', ['home-1', 'home-2']], [`anvil://app/machines/${OTHER_ID}/rpc`, ['task-1']]])
})
