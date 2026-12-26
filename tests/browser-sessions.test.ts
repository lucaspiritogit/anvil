import { EventEmitter } from 'node:events'
import type { WebContents, WebPreferences } from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { expect, onTestFinished, test, vi } from 'vitest'
import { BrowserSessionManager } from '../apps/desktop/src/main/browser-sessions'
import { BrowserToolServer } from '../apps/desktop/src/main/browser-tools'
import { MachineBrowsers } from '../apps/desktop/src/main/machine-browsers'
import type { BrowserNetwork } from '../apps/desktop/src/main/browser-sessions'
import { parseBrowserKey } from '@anvil/protocol/browser-observation'
import { RemoteBrowserToolServer } from '../apps/server/src/browser-tool-server'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { createAnvilHttpServer } from '../apps/server/src/http'
import { BROWSER_UNAVAILABLE, RemoteBrowserHosts } from '../apps/server/src/remote-browser-host'

const MACHINE_A = 'aaaaaaaaaaaaaaaa'
const MACHINE_B = 'bbbbbbbbbbbbbbbb'

function tunnelNetwork(machines: Record<string, Record<number, number>>): BrowserNetwork {
  const tunnels = (key: string) => machines[parseBrowserKey(key).machineId ?? '']
  return {
    forward: async (port, key) => {
      const ports = tunnels(key)
      if (!ports) return 'direct'
      if (!ports[port]) throw new Error(`Nothing is listening on port ${port} on the server.`)
      return ports[port]
    },
    isForwarded: (port, key) => Object.values(tunnels(key) ?? {}).includes(port),
    machineHost: () => 'debian.test'
  }
}

class FakeSession extends EventEmitter {
  setPermissionCheckHandler = vi.fn()
  setPermissionRequestHandler = vi.fn()
  webRequest = { onBeforeRequest: vi.fn() }
  resolveHost = vi.fn()
}

class FakeWebContents extends EventEmitter {
  session = new FakeSession()
  sendInputEvent = vi.fn()
  setZoomFactor = vi.fn()
  setWindowOpenHandler = vi.fn()
  reload = vi.fn()
  stop = vi.fn()
  entries: string[] = []
  index = -1
  navigationHistory = {
    canGoBack: () => this.index > 0,
    canGoForward: () => this.index < this.entries.length - 1,
    goBack: () => { this.index--; this.currentUrl = this.entries[this.index]; this.emit('did-navigate') },
    goForward: () => { this.index++; this.currentUrl = this.entries[this.index]; this.emit('did-navigate') }
  }
  capturePage = vi.fn(async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('png') }))
  currentUrl = ''
  destroyed = false

  isDestroyed(): boolean {
    return this.destroyed
  }

  async loadURL(url: string): Promise<void> {
    this.entries = [...this.entries.slice(0, this.index + 1), url]
    this.index = this.entries.length - 1
    this.currentUrl = url
    this.emit('did-navigate')
  }

  getTitle(): string {
    return 'Fixture'
  }

  isLoading(): boolean {
    return false
  }

  close(): void {
    this.destroyed = true
    this.emit('destroyed')
  }

  getURL(): string {
    return this.currentUrl
  }

  async executeJavaScript(source: string): Promise<unknown> {
    if (source.includes("const selectorFor =")) {
      return { url: this.currentUrl, title: 'Fixture', viewport: { width: 1280, height: 800 }, text: 'Ready', elements: [] }
    }
    return null
  }
}

class FakeView {
  webContents = new FakeWebContents()
  setBounds = vi.fn()
  setVisible = vi.fn()
}

function browserFixture() {
  const views: FakeView[] = []
  const options: WebPreferences[] = []
  const removed: FakeView[] = []
  const changes: Array<{ taskId: string; open: boolean }> = []
  const manager = new BrowserSessionManager({
    create(value) {
      options.push(value)
      const view = new FakeView()
      views.push(view)
      return { ...view, webContents: view.webContents as unknown as WebContents }
    },
    remove(view) {
      removed.push(view as unknown as FakeView)
    }
  }, (state) => changes.push(state))
  return { manager, options, views, removed, changes }
}

test('places isolated task browsers inside the renderer-provided output pane', async () => {
  const fixture = browserFixture()
  await fixture.manager.open('task-a', 'First', 'http://127.0.0.1:4173/')
  await fixture.manager.open('task-a', 'First', 'http://localhost:4173/settings')
  await fixture.manager.open('task-b', 'Second', 'http://[::1]:4173/')

  expect(fixture.views).toHaveLength(2)
  expect(fixture.options[0]).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, focusOnNavigation: false, webSecurity: true })
  expect(fixture.options[0]).not.toHaveProperty('backgroundThrottling')
  expect(fixture.options[0].partition).not.toBe(fixture.options[1].partition)
  expect(fixture.views[0].setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 1280, height: 800 })
  expect(fixture.views[0].setVisible).toHaveBeenCalledWith(false)
  expect(fixture.changes).toContainEqual(expect.objectContaining({ taskId: 'task-a', open: true, viewport: 'desktop', url: 'http://localhost:4173/settings' }))

  const bounds = { x: 500, y: 120, width: 640, height: 844 }
  fixture.manager.layout({ taskId: 'task-a', visible: true, bounds })
  expect(fixture.views[0].webContents.setZoomFactor).toHaveBeenLastCalledWith(0.5)
  expect(fixture.views[0].setBounds).toHaveBeenLastCalledWith({ x: 500, y: 342, width: 640, height: 400 })
  expect(fixture.views[0].setVisible).toHaveBeenLastCalledWith(true)
  expect(fixture.manager.viewport('task-a', 'mobile')).toMatchObject({ taskId: 'task-a', open: true, viewport: 'mobile' })
  expect(fixture.views[0].webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
  expect(fixture.views[0].setBounds).toHaveBeenLastCalledWith({ x: 625, y: 120, width: 390, height: 844 })
  fixture.manager.layout({ taskId: 'task-b', visible: true, bounds })
  expect(fixture.views[0].setVisible).toHaveBeenLastCalledWith(false)
  fixture.manager.layout({ taskId: 'task-b', visible: false, bounds })
  expect(fixture.views[1].setVisible).toHaveBeenLastCalledWith(false)

  fixture.manager.closeAll()
  expect(fixture.removed).toHaveLength(2)
  expect(fixture.views.every((view) => view.webContents.destroyed)).toBe(true)
  expect(fixture.changes).toContainEqual({ taskId: 'task-a', open: false, viewport: 'mobile' })
})

test('places adaptive and zoomed layouts in the renderer-provided output pane', async () => {
  const fixture = browserFixture()
  await fixture.manager.open('task-a', 'First', 'http://127.0.0.1:4173/')
  const bounds = { x: 500, y: 120, width: 640, height: 700 }

  fixture.manager.layout({ taskId: 'task-a', visible: true, bounds, fit: false })
  expect(fixture.views[0].webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
  expect(fixture.views[0].setBounds).toHaveBeenLastCalledWith(bounds)

  fixture.manager.layout({ taskId: 'task-a', visible: true, bounds, fit: false, zoom: 1.5 })
  expect(fixture.views[0].webContents.setZoomFactor).toHaveBeenLastCalledWith(1.5)
  expect(fixture.views[0].setBounds).toHaveBeenLastCalledWith(bounds)

  fixture.manager.layout({ taskId: 'task-a', visible: true, bounds, fit: false, zoom: 99 })
  expect(fixture.views[0].webContents.setZoomFactor).toHaveBeenLastCalledWith(2)

  fixture.manager.layout({ taskId: 'task-a', visible: true, bounds, fit: true, zoom: 2 })
  expect(fixture.views[0].webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
  expect(fixture.views[0].setBounds).toHaveBeenLastCalledWith({ x: 500, y: 270, width: 640, height: 400 })

  fixture.manager.viewport('task-a', 'mobile')
  fixture.manager.layout({ taskId: 'task-a', visible: true, bounds, fit: false, zoom: 1.5 })
  expect(fixture.views[0].webContents.setZoomFactor).toHaveBeenLastCalledWith(expect.closeTo((700 / 844) * 1.5, 5))
  expect(fixture.views[0].setBounds).toHaveBeenLastCalledWith({ x: 658, y: 120, width: 323, height: 700 })

  fixture.manager.closeAll()
})

test('keeps loopback urls on this computer for local tasks and tunnels them for tasks on added machines', async () => {
  const fixture = browserFixture()
  fixture.manager.setNetwork(tunnelNetwork({ [MACHINE_A]: { 3000: 13000 }, [MACHINE_B]: { 3000: 23000 } }))
  expect(await fixture.manager.navigate('task', 'open', 'http://localhost:3000/')).toMatchObject({ url: 'http://localhost:3000/' })
  expect(await fixture.manager.navigate(`${MACHINE_A}/task`, 'open', 'http://localhost:3000/a?x=1')).toMatchObject({ url: 'http://127.0.0.1:13000/a?x=1' })
  expect(await fixture.manager.navigate(`${MACHINE_B}/task`, 'open', 'http://[::1]:3000/')).toMatchObject({ url: 'http://127.0.0.1:23000/' })
  expect(fixture.views).toHaveLength(3)
  await expect(fixture.manager.open(`${MACHINE_A}/task`, 'Agent', 'http://localhost:9999/')).rejects.toThrow('Nothing is listening on port 9999')
  expect(fixture.manager.state(`${MACHINE_A}/task`).url).toBe('http://127.0.0.1:13000/a?x=1')
  fixture.manager.closeMachine(MACHINE_A)
  expect(fixture.views.map((view) => view.webContents.destroyed)).toEqual([false, true, false])
  fixture.manager.closeAll()
})

test('keeps pages of added machines away from services on this computer', async () => {
  const fixture = browserFixture()
  fixture.manager.setNetwork(tunnelNetwork({ [MACHINE_A]: { 3000: 13000, 8000: 18000 }, [MACHINE_B]: { 3000: 23000 } }))
  await fixture.manager.open('local', 'Local', 'http://localhost:3000/')
  expect(fixture.views[0].webContents.session.webRequest.onBeforeRequest).not.toHaveBeenCalled()
  await fixture.manager.open(`${MACHINE_A}/task`, 'Agent', 'http://localhost:3000/')
  const { session } = fixture.views[1].webContents
  session.resolveHost.mockImplementation(async (host: string) => ({ endpoints: [{ address: host === 'rebind.example' ? '127.0.0.1' : '93.184.216.34' }] }))
  const filter = session.webRequest.onBeforeRequest.mock.calls[0][0] as (details: { url: string }, callback: (response: unknown) => void) => void
  const request = (url: string) => new Promise((resolve) => filter({ url }, resolve))
  expect(await request('http://127.0.0.1:13000/app.js')).toEqual({})
  expect(await request('ws://127.0.0.1:13000/hmr')).toEqual({})
  expect(await request('http://localhost:8000/api')).toEqual({ redirectURL: 'http://127.0.0.1:18000/api' })
  expect(await request('https://example.com/')).toEqual({})
  expect(await request('http://debian.test:4780/')).toEqual({})
  expect(await request('data:text/plain,hi')).toEqual({})
  for (const url of ['http://127.0.0.1:4780/rpc', 'http://127.0.0.1:23000/', 'ws://localhost:8000/', 'http://127.0.0.2:4780/', 'http://0.0.0.0:4780/',
    'http://[::ffff:127.0.0.1]:4780/', 'http://192.168.1.1/', 'http://rebind.example:4780/', 'file:///etc/passwd']) {
    expect(await request(url), url).toEqual({ cancel: true })
  }
  fixture.manager.closeAll()
})

test('exposes browser actions through a turn-scoped MCP connection', async () => {
  const fixture = browserFixture()
  const server = new BrowserToolServer(fixture.manager)
  const client = new Client({ name: 'browser-test', version: '1' })
  onTestFinished(async () => {
    await client.close().catch(() => {})
    await server.close()
  })
  const connection = await server.open('task-a', 'Browser task')
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['browser_open', 'browser_viewport']))

  const opened = await client.callTool({ name: 'browser_open', arguments: { url: 'http://localhost:4173/' } })
  expect(opened.isError).not.toBe(true)
  expect(fixture.views).toHaveLength(1)
  expect(fixture.views[0].webContents.currentUrl).toBe('http://localhost:4173/')
  const viewport = await client.callTool({ name: 'browser_viewport', arguments: { viewport: 'mobile' } })
  expect(viewport.isError).not.toBe(true)
  expect(fixture.manager.state('task-a').viewport).toBe('mobile')

  server.release('task-a')
  await expect(client.callTool({ name: 'browser_snapshot', arguments: {} })).rejects.toThrow('Streamable HTTP error')
  expect(fixture.views[0].webContents.destroyed).toBe(false)
  expect(fixture.manager.state('task-a')).toMatchObject({ open: true, url: 'http://localhost:4173/' })

  const next = await server.open('task-a', 'Browser task')
  const nextClient = new Client({ name: 'browser-test', version: '1' })
  onTestFinished(async () => { await nextClient.close().catch(() => {}) })
  await nextClient.connect(new StreamableHTTPClientTransport(new URL(next.url), { requestInit: { headers: next.headers } }))
  const snapshot = await nextClient.callTool({ name: 'browser_snapshot', arguments: {} })
  expect(snapshot.isError).not.toBe(true)
  expect(fixture.views).toHaveLength(1)
})

test('lets the user open and navigate the same task browser the agent uses', async () => {
  const fixture = browserFixture()
  await expect(fixture.manager.navigate('task-a', 'open', 'file:///etc/passwd')).rejects.toThrow('only opens HTTP or HTTPS')
  expect(fixture.views).toHaveLength(0)

  expect(await fixture.manager.navigate('task-a', 'open', 'http://localhost:5173/')).toMatchObject({
    open: true, url: 'http://localhost:5173/', title: 'Fixture', canGoBack: false, canGoForward: false
  })
  await fixture.manager.open('task-a', 'Agent', 'http://localhost:5173/settings')
  expect(fixture.views).toHaveLength(1)
  expect(fixture.manager.state('task-a')).toMatchObject({ url: 'http://localhost:5173/settings', canGoBack: true })

  expect(await fixture.manager.navigate('task-a', 'back')).toMatchObject({ url: 'http://localhost:5173/', canGoBack: false, canGoForward: true })
  expect(fixture.changes.at(-1)).toMatchObject({ taskId: 'task-a', url: 'http://localhost:5173/' })
  expect(await fixture.manager.navigate('task-a', 'forward')).toMatchObject({ url: 'http://localhost:5173/settings' })
  await fixture.manager.navigate('task-a', 'reload')
  expect(fixture.views[0].webContents.reload).toHaveBeenCalledOnce()

  expect(await fixture.manager.navigate('task-a', 'close')).toMatchObject({ open: false })
  expect(fixture.views[0].webContents.destroyed).toBe(true)
})

test('keeps a bounded number of task browsers alive', async () => {
  const fixture = browserFixture()
  for (let index = 0; index < 9; index++) await fixture.manager.open(`task-${index}`, 'Task', 'http://localhost:4173/')
  expect(fixture.views[0].webContents.destroyed).toBe(true)
  expect(fixture.views.slice(1).every((view) => !view.webContents.destroyed)).toBe(true)
  fixture.manager.closeAll()
})

test('lets the user browse any web URL while the agent stays on local pages', async () => {
  const fixture = browserFixture()
  expect(await fixture.manager.navigate('draft', 'open', 'https://example.com/docs')).toMatchObject({ open: true, url: 'https://example.com/docs' })
  await expect(fixture.manager.open('draft', 'Agent', 'https://example.com/')).rejects.toThrow('only opens localhost')
  const contents = fixture.views[0].webContents
  const navigation = { preventDefault: vi.fn() }
  contents.emit('will-navigate', navigation, 'https://example.org/')
  expect(navigation.preventDefault).not.toHaveBeenCalled()
  contents.emit('will-navigate', navigation, 'file:///etc/passwd')
  expect(navigation.preventDefault).toHaveBeenCalledOnce()
  const openHandler = contents.setWindowOpenHandler.mock.calls[0][0] as (details: { url: string }) => { action: string }
  expect(openHandler({ url: 'https://example.org/popup' })).toEqual({ action: 'deny' })
  await Promise.resolve()
  expect(contents.getURL()).toBe('https://example.org/popup')
})

test('limits open browsers per machine, so a busy machine cannot close local ones', async () => {
  const fixture = browserFixture()
  fixture.manager.setNetwork(tunnelNetwork({ [MACHINE_A]: { 3000: 13000 } }))
  await fixture.manager.open('local', 'Local', 'http://localhost:4173/')
  for (let index = 0; index < 9; index++) await fixture.manager.open(`${MACHINE_A}/${index}`, 'Task', 'http://localhost:3000/')
  expect(fixture.views[0].webContents.destroyed).toBe(false)
  expect(fixture.views[1].webContents.destroyed).toBe(true)
  fixture.manager.closeAll()
})

async function machine(options: ConstructorParameters<typeof RemoteBrowserHosts>[0] = {}) {
  const hosts = new RemoteBrowserHosts(options)
  const tools = new RemoteBrowserToolServer((...call) => hosts.call(...call))
  const registry = createHandlerRegistry()
  const polls = vi.fn()
  registry.handle('browser-host:poll', ({ hostId }, context) => { polls(hostId); return hosts.poll(hostId, context.signal) })
  registry.handle('browser-host:answer', (input) => hosts.answer(input))
  const http = createAnvilHttpServer({ invoke: registry.invoke, subscribeAll: () => () => {} }, { version: 'test' })
  const url = await http.listen(0)
  onTestFinished(async () => { hosts.close(); await tools.close(); await http.close() })
  const agent = async (taskId: string) => {
    const connection = await tools.open(taskId, 'Task')
    const client = new Client({ name: 'browser-test', version: '1' })
    onTestFinished(() => client.close().catch(() => {}))
    await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
    return { connection, call: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args })
      return { failed: result.isError === true, content: result.content as Array<{ type: string; text?: string }> }
    } }
  }
  return { url, http, hosts, polls, agent }
}

const connected = (server: { polls: ReturnType<typeof vi.fn> }) => vi.waitFor(() => expect(server.polls).toHaveBeenCalled())

test('serves agents on two machines at once without mixing up tasks that share an ID', async () => {
  const [a, b] = await Promise.all([machine(), machine()])
  const fixture = browserFixture()
  fixture.manager.setNetwork(tunnelNetwork({ [MACHINE_A]: { 3000: 13000 }, [MACHINE_B]: { 3000: 23000 } }))
  const browsers = new MachineBrowsers(fixture.manager)
  onTestFinished(() => browsers.close())
  browsers.sync([[MACHINE_A, a.url], [MACHINE_B, b.url]])
  await Promise.all([connected(a), connected(b)])
  await fixture.manager.open('same-id', 'Local', 'http://localhost:3000/')
  const [agentA, agentB] = await Promise.all([a.agent('same-id'), b.agent('same-id')])
  const open = { url: 'http://localhost:3000/' }
  const opened = await Promise.all([agentA.call('browser_open', open), agentB.call('browser_open', open)])
  expect(opened.map((result) => JSON.parse(result.content[0].text!).url)).toEqual(['http://127.0.0.1:13000/', 'http://127.0.0.1:23000/'])
  expect((await agentA.call('browser_screenshot')).content.map((part) => part.type)).toEqual(['image', 'text'])
  expect(fixture.manager.state('same-id').url).toBe('http://localhost:3000/')

  const other = await fetch(agentB.connection.url, { method: 'POST', headers: { ...agentA.connection.headers, 'Content-Type': 'application/json' }, body: '{}' })
  expect(other.status).toBe(403)
  expect((await fetch(agentA.connection.url, { method: 'POST', body: '{}' })).status).toBe(403)

  browsers.sync([[MACHINE_B, b.url]])
  expect(fixture.manager.state(`${MACHINE_A}/same-id`).open).toBe(false)
  await vi.waitFor(async () => expect((await agentA.call('browser_snapshot')).content[0].text).toBe(BROWSER_UNAVAILABLE))
  expect((await agentB.call('browser_snapshot')).failed).toBe(false)
  expect(fixture.manager.state('same-id').open).toBe(true)

  await agentB.connection.close()
  await expect(agentB.call('browser_snapshot')).rejects.toThrow('Streamable HTTP error')
  expect(fixture.manager.state(`${MACHINE_B}/same-id`).open).toBe(true)
})

test('reconnects after a machine restarts and stays quiet with an older server', async () => {
  const first = await machine()
  const fixture = browserFixture()
  fixture.manager.setNetwork(tunnelNetwork({ [MACHINE_A]: { 3000: 13000 } }))
  const browsers = new MachineBrowsers(fixture.manager)
  onTestFinished(() => browsers.close())
  const older = createAnvilHttpServer({ invoke: (channel) => { olderCalls(channel); throw new Error(`Unknown RPC channel: ${channel}`) }, subscribeAll: () => () => {} }, { version: 'old' })
  const olderCalls = vi.fn()
  const olderUrl = await older.listen(0)
  onTestFinished(() => older.close())
  const logged = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
  browsers.sync([[MACHINE_A, first.url], [MACHINE_B, olderUrl]])
  await connected(first)
  const closing = performance.now()
  await first.http.close()
  expect(performance.now() - closing).toBeLessThan(2_000)

  const registry = createHandlerRegistry()
  const hosts = new RemoteBrowserHosts()
  registry.handle('browser-host:poll', ({ hostId }, context) => hosts.poll(hostId, context.signal))
  registry.handle('browser-host:answer', (input) => hosts.answer(input))
  const restarted = createAnvilHttpServer({ invoke: registry.invoke, subscribeAll: () => () => {} }, { version: 'test' })
  await restarted.listen(Number(new URL(first.url).port))
  onTestFinished(async () => { hosts.close(); await restarted.close() })
  await vi.waitFor(async () => expect((await hosts.call('task', 'Task', 'browser_open', { url: 'http://localhost:3000/' })).isError).toBeUndefined(), { timeout: 10_000 })
  expect(olderCalls).toHaveBeenCalledExactlyOnceWith('browser-host:poll')
  for (const log of logged) expect(log).not.toHaveBeenCalled()
})
