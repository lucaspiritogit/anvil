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

async function apiWithMachines(): Promise<{ api: ReturnType<typeof import('@anvil/client-api').createAnvilApi>; urls: string[]; change: (list: import('@anvil/protocol/desktop-requests').DesktopMachine[]) => void; portStops: unknown[]; browserCalls: string[]; browserChanged: (state: import('@anvil/protocol/browser-observation').BrowserObservationState) => void }> {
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
  const browserCalls: string[] = []
  let browserChanged: (state: import('@anvil/protocol/browser-observation').BrowserObservationState) => void = () => {}
  const api = createAnvilApi('anvil://app', {
    platform: 'linux', onSettingsOpen: () => () => {}, pickWallpaper: async () => null, pickProjectFolder: async () => null,
    openPath: async () => '', openPullRequest: async () => {}, openLoginUrl: async () => {}, openAnvilUrl: async () => {},
    browserState: async (taskId) => { browserCalls.push(taskId); return { taskId, open: false, viewport: 'desktop' } },
    browserLayout: async ({ taskId }) => { browserCalls.push(taskId) }, browserViewport: async ({ taskId, viewport }) => ({ taskId, open: false, viewport }),
    browserNavigate: async ({ taskId }) => { browserCalls.push(taskId); return { taskId, open: true, viewport: 'desktop' } },
    onBrowserChanged: (handler) => { browserChanged = handler; return () => {} },
    machines: {
      list: async () => initial,
      add: async () => initial,
      remove: async () => initial,
      tailscaleDevices: async () => ({ status: 'missing' }), probeTailscale: async () => null,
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
  return { api, urls, change: (list) => notify(list), portStops, browserCalls, browserChanged: (state) => browserChanged(state) }
}

test('records of this Mac are dropped so its tasks stay ordinary local tasks', async () => {
  const { api, urls, change } = await apiWithMachines()
  await api.tasks.startOnMachine(LOCAL_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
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
})

test('the browser pane follows the machine a task runs on', async () => {
  const { api, browserCalls, browserChanged } = await apiWithMachines()
  await api.tasks.startOnMachine(OTHER_ID, 'ws', { agentId: 'claude', prompt: 'hi' } as never)
  const seen: string[] = []
  api.browser.onChanged((state) => seen.push(`${state.taskId} ${state.url}`))
  expect(await api.browser.state('task-1')).toMatchObject({ taskId: 'task-1' })
  await api.browser.layout({ taskId: 'task-1', visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } })
  expect(await api.browser.navigate!({ taskId: 'task-1', action: 'open', url: 'http://localhost:3000/' })).toMatchObject({ taskId: 'task-1' })
  await api.browser.state('local-task')
  expect(browserCalls).toEqual([`${OTHER_ID}/task-1`, `${OTHER_ID}/task-1`, `${OTHER_ID}/task-1`, 'local-task'])
  const state = { open: true, viewport: 'desktop' as const }
  browserChanged({ ...state, taskId: `${OTHER_ID}/task-1`, url: 'own' })
  browserChanged({ ...state, taskId: `${LOCAL_ID}/task-1`, url: 'another machine' })
  browserChanged({ ...state, taskId: 'task-1', url: 'local' })
  browserChanged({ ...state, taskId: 'local-task', url: 'local' })
  expect(seen).toEqual(['task-1 own', 'local-task local'])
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
  expect(requests).toEqual([
    [rpc, 'workspaces:snapshot', undefined],
    [rpc, 'factories:list', 'remote-ws']
  ])
})

test('machine updates win over a late initial list and disposal releases the host subscription', async () => {
  const off = vi.fn()
  let update!: (list: DesktopMachine[]) => void
  let resolve!: (list: DesktopMachine[]) => void
  const initial = new Promise<DesktopMachine[]>(done => { resolve = done })
  const router = createMachineRouter('anvil://app', {
    list: () => initial, add: async () => [], remove: async () => [],
    tailscaleDevices: async () => ({ status: 'missing' }), probeTailscale: async () => null,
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
    remoteWorkspace: { id: 'remote-ws', name: 'Personal' },
    homeWorkspaces: [{ id: 'ws', name: 'Personal' }, { id: 'elsewhere', name: 'Elsewhere' }],
    homeTasks: [] as Array<Record<string, unknown>>,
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
  const homeSnapshot = () => ({
    workspace: state.homeWorkspaces.find((workspace) => workspace.id === state.homeWorkspace), workspaces: state.homeWorkspaces,
    projects: state.homeProjects, tasks: state.homeTasks
  })
  vi.stubGlobal('fetch', async (url: string, init?: { body: string }) => {
    if (url.endsWith('/health')) return Response.json({ ok: true })
    const { channel, input } = JSON.parse(init!.body) as Call
    const remote = url.includes('/machines/')
    if (remote && channel === 'workspaces:snapshot') {
      const tasks = [...state.tasks]
      state.beforeList?.()
      return state.listFails ? Response.json({ error: 'down' }, { status: 500 })
        : Response.json({ workspace: state.remoteWorkspace, workspaces: [state.remoteWorkspace, { id: 'side-ws', name: 'Side' }], projects: state.remoteProjects, tasks })
    }
    return Response.json(channel === 'workspaces:snapshot' ? homeSnapshot()
      : channel === 'projects:list' ? (remote ? state.remoteProjects : state.homeProjects)
      : channel === 'projects:origin-url' ? state.origins[input as string] ?? null
      : null)
  })
  const open = async () => {
    const laptop = { id: MACHINE, label: 'Laptop', url: 'http://laptop' }
    let change!: (list: DesktopMachine[]) => void
    const router = createMachineRouter('anvil://app', {
      list: async () => [laptop], add: async () => [], remove: async () => [],
      tailscaleDevices: async () => ({ status: 'missing' }), probeTailscale: async () => null,
      onChanged: (handler) => { change = handler; return () => {} }
    }, storage)
    await settle()
    const source = () => {
      const current = eventSources.filter((item) => item.url.includes(MACHINE)).at(-1)!
      current.readyState = 1
      return current
    }
    const removed: string[] = []
    router.subscribe<string>('task:deleted', (id) => removed.push(id))
    return {
      router, removed,
      setMachine: (present: boolean) => change(present ? [laptop] : []),
      openHome: () => router.withRemoteTasks(homeSnapshot() as never).tasks.map((task) => task.id).sort(),
      reconnect: async () => { source().onopen?.(); await settle(); await settle(); await settle() },
      send: async (channel: string, payload: unknown) => { source().onmessage?.({ data: JSON.stringify({ channel, payload }) }); await settle(); await settle() },
      shown: () => Object.fromEntries(router.tasksFor('ws', []).map((task) => [task.id, task]))
    }
  }
  return { state, open, stored: () => JSON.parse(values.get('anvil.remote-tasks')!) as Array<{ taskId: string }> }
}

test('a refresh finds all work in the active workspace of the machine', async () => {
  const { state, open } = await sessionOnMachine()
  state.tasks.unshift(
    nativeTask('child', { parentTaskId: 'session', projectId: 'remote-a', startedAt: 2 }),
    nativeTask('unrelated', { projectId: 'remote-a', startedAt: 3 }),
    nativeTask('other-child', { parentTaskId: 'untracked', projectId: 'remote-a', startedAt: 4 }))
  const machine = await open()
  await machine.reconnect()
  machine.openHome()
  expect(Object.keys(machine.shown()).sort()).toEqual(['child', 'other-child', 'session', 'unrelated'])
  expect(machine.shown().unrelated).toMatchObject({ workspaceId: 'ws', projectId: 'home-a', machineId: MACHINE })
  expect(machine.shown().child).toMatchObject({ workspaceId: 'ws', projectId: 'home-a', machineId: MACHINE, parentTaskId: 'session' })
  expect(machine.router.machineOf('child', 'tasks:diff')).toBe(MACHINE)
  expect(machine.router.machineOf({ taskId: 'child' }, 'tasks:steer')).toBe(MACHINE)
  expect((await open()).openHome()).toEqual(['child', 'other-child', 'session', 'unrelated'])
  expect(machine.router.machines()[0]).toMatchObject({ workspace: 'Personal', otherWorkspaces: ['Side'] })
})

test('a new child is tracked live before its first event', async () => {
  const { open } = await sessionOnMachine()
  const machine = await open()
  const seen: unknown[] = []
  machine.router.subscribe<{ id: string }>('task:updated', (task) => seen.push(task.id))
  machine.router.subscribe<{ taskId: string }>('task:event', (event) => seen.push(event))
  await machine.reconnect()
  seen.length = 0
  await machine.send('task:updated', nativeTask('elsewhere', { workspaceId: 'side-ws' }))
  await machine.send('task:event', { taskId: 'elsewhere' })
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
  state.remoteWorkspace = { id: 'another-ws', name: 'Another' }
  state.tasks = []
  await machine.reconnect()
  expect(Object.keys(machine.shown()).sort()).toEqual(['child', 'live', 'session'])
  expect(machine.removed).toEqual([])

  state.remoteWorkspace = { id: 'remote-ws', name: 'Personal' }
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

test('work of a machine lands in the workspace with the same name or in the open one', async () => {
  const { state, open } = await sessionOnMachine()
  state.tasks.push(nativeTask('older', { projectId: 'remote-b' }))
  const machine = await open()
  await machine.reconnect()
  state.homeWorkspace = 'elsewhere'
  expect(machine.openHome()).toEqual([])
  state.homeWorkspace = 'ws'
  expect(machine.openHome()).toEqual(['older', 'session'])
  await vi.waitFor(() => expect(machine.shown().older.projectId).toBe('home-b'))

  state.remoteWorkspace.name = 'Unknown here'
  await machine.reconnect()
  state.homeWorkspace = 'elsewhere'
  expect(machine.openHome()).toEqual(['older'])
  state.homeWorkspace = 'ws'
  expect(machine.openHome()).toEqual(['older', 'session'])
})

test('tasks of the local server win over the same tasks from a machine', async () => {
  const { state, open } = await sessionOnMachine()
  state.tasks.push(nativeTask('mine'), nativeTask('late'))
  const machine = await open()
  await machine.reconnect()
  state.homeTasks = [{ id: 'mine', workspaceId: 'ws' }]
  expect(machine.openHome()).toEqual(['late', 'mine', 'session'])
  expect(machine.router.taskMachine('mine')).toBeUndefined()
  machine.router.claim('late')
  await machine.reconnect()
  await machine.send('task:updated', nativeTask('mine'))
  expect(Object.keys(machine.shown())).toEqual(['session'])
})

test('an offline machine keeps its open tasks across a restart and drops archived ones', async () => {
  const { state, open } = await sessionOnMachine()
  state.tasks.push(nativeTask('open'), nativeTask('archived', { settledAt: 5 }))
  const first = await open()
  first.openHome()
  await first.reconnect()
  expect(Object.keys(first.shown()).sort()).toEqual(['archived', 'open', 'session'])
  first.router.close()
  state.listFails = true
  const second = await open()
  expect(second.openHome()).toEqual(['open', 'session'])
  await second.reconnect()
  expect(second.openHome()).toEqual(['open', 'session'])
  expect(second.removed).toEqual([])
})

test('removing a machine hides its work and adding it again brings it back', async () => {
  const { state, open, stored } = await sessionOnMachine()
  state.tasks.push(nativeTask('older'))
  const machine = await open()
  machine.openHome()
  await machine.reconnect()
  const published: string[][] = []
  machine.router.onTasksChanged(({ tasks }) => published.push(tasks.map((task) => task.id).sort()))
  machine.setMachine(false)
  expect(published.at(-1)).toEqual([])
  expect(machine.openHome()).toEqual([])
  expect(stored().map((record) => record.taskId)).toEqual(['session'])
  expect(machine.removed).toEqual([])
  machine.setMachine(true)
  await machine.reconnect()
  expect(published.at(-1)).toEqual(['older', 'session'])
})

test('a record from another home server moves to a local workspace and project', async () => {
  const { state, open } = await sessionOnMachine({ projectId: 'project-of-old-home' })
  state.homeWorkspaces = [{ id: 'local-ws', name: 'Personal' }]
  state.homeWorkspace = 'local-ws'
  const machine = await open()
  expect(machine.openHome()).toEqual(['session'])
  await machine.reconnect()
  await vi.waitFor(() => expect(machine.router.tasksFor('local-ws', [])[0].projectId).toBe('home-a'))
})

test('a removed local project leaves its remote tasks without a project', async () => {
  const { state, open } = await sessionOnMachine()
  const machine = await open()
  machine.openHome()
  await machine.reconnect()
  state.homeProjects = state.homeProjects.filter((project) => project.id !== 'home-a')
  machine.router.homeProjectsChanged(state.homeProjects as never)
  expect(machine.shown().session.projectId).toBeUndefined()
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
