import { onTestCleanup } from './test-cleanup'
import { test, expect, beforeEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageFixture } from './image-fixtures'
import { Store } from '../apps/server/src/store'
import { WallpaperLibrary } from '../apps/server/src/wallpapers'
import { registerConnectionsHandlers, registerSettingsHandlers } from '../apps/server/src/handlers/settings'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { ServerAuth } from '../apps/server/src/server-auth'
import type { TailscaleConnection } from '../apps/server/src/tailscale'
import { rendererEvent, rendererIpc } from './renderer-fixture'
import { handlers } from './issue-tracker-doubles'

let root: string
let database: string
let store: Store
let wallpapers: WallpaperLibrary
const options = { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') }
const call = (channel: string, value?: unknown): any => handlers.get(channel)!(rendererEvent, channel === 'settings:set' ? { workspaceId: 'default', patch: value } : value)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anvil-overview-settings-'))
  onTestCleanup(() => rmSync(root, { recursive: true, force: true }))
  database = join(root, 'config.json')
  store = new Store(database, options)
  onTestCleanup(() => store.close())
  wallpapers = new WallpaperLibrary(root)
  registerSettingsHandlers(rendererIpc, store, wallpapers)
})

test('chat links default to Anvil and save the browser choice per workspace', () => {
  const other = store.createWorkspace('Other')
  expect(store.getSettings('default').chatLinkBrowser).toBe('anvil')
  call('settings:set', { chatLinkBrowser: 'system' })
  expect(store.getSettings('default').chatLinkBrowser).toBe('system')
  expect(store.getSettings(other.id).chatLinkBrowser).toBe('anvil')
  expect(() => call('settings:set', { chatLinkBrowser: 'unknown' })).toThrow(/Invalid IPC request/)
})

test('wallpaper IPC reads the requested workspace even when another workspace is selected', async () => {
  const work = store.createWorkspace('Work')
  registerSettingsHandlers(rendererIpc, store, (workspaceId) => new WallpaperLibrary(store.getWorkspaceDirectory(workspaceId)))
  const directory = call('wallpapers:directory', work.id)
  expect(directory).toContain(join('workspaces', 'Work', 'wallpaper'))
  writeFileSync(join(directory, 'private.png'), imageFixture())
  expect(await call('wallpapers:list', work.id)).toHaveLength(1)
  expect(await call('wallpapers:list', 'default')).toEqual([])
  expect(await call('wallpapers:read', { workspaceId: work.id, id: 'private.png' })).toMatch(/^data:image\/png;base64,/)
  expect(await call('wallpapers:read', { workspaceId: 'default', id: 'private.png' })).toBe(null)
  const uploaded = await call('wallpapers:upload', { workspaceId: work.id, filename: 'local.png', mimeType: 'image/png', bytes: imageFixture() })
  expect(uploaded.id).toBe('local.png')
  expect(await call('wallpapers:read', { workspaceId: work.id, id: uploaded.id })).toMatch(/^data:image\/png;base64,/)
  expect(await call('wallpapers:read', { workspaceId: 'default', id: uploaded.id })).toBe(null)
  expect(() => call('wallpapers:read', { workspaceId: work.id, id: '../secret.png' })).toThrow(/Invalid IPC request/)
})

test('rejects invalid wallpaper and settings payloads', () => {
  for (const id of ['../escape.png', '/escape.png', 'a\\b.png', 'x.png\0', 'file:///a.png', 'x'.repeat(256) + '.png', 'x.svg', null]) {
    expect(() => call('wallpapers:read', id)).toThrow(/Invalid IPC request/)
  }
  expect(call('wallpapers:directory')).toBe(wallpapers.directory)
  expect(() => call('wallpapers:directory', '/tmp')).toThrow(/Invalid IPC request/)
  expect(() => call('wallpapers:list', '/tmp')).toThrow(/Invalid IPC request/)
  expect(() => call('wallpapers:upload', { filename: '../x.png', mimeType: 'image/png', bytes: imageFixture() })).toThrow(/Invalid IPC request/)
  expect(() => call('wallpapers:upload', { filename: 'x.png', mimeType: 'image/gif', bytes: imageFixture() })).toThrow(/Invalid IPC request/)
  expect(() => call('wallpapers:upload', { filename: 'x.png', mimeType: 'image/png', bytes: new Uint8Array() })).toThrow(/Invalid IPC request/)
  for (const patch of [{ overviewBackgroundMode: 'video' }, { overviewBackgroundColor: 'red' }, { overviewBackgroundColor: '#123456\n' }, { overviewWallpaperId: '../x.png' }, { overviewWallpaperId: 'data:image/png;base64,abc' }]) {
    expect(() => call('settings:set', patch)).toThrow(/Invalid IPC request/)
  }
  for (const fontSize of [11, 19, 14.5, '16', null]) {
    expect(() => call('settings:set', { fontSize })).toThrow(/Invalid IPC request/)
  }
  for (const patch of [{ memoryEnabled: 'true' }, { memoryEmbeddingModel: '' }, { memoryEmbeddingModel: 'bad model' }, { ollamaBaseUrl: 'file:///tmp' }, { ollamaBaseUrl: 'http://user:password@localhost/v1' }]) {
    expect(() => call('settings:set', patch)).toThrow(/Invalid IPC request/)
  }
  for (const patch of [{ diffThemes: null }, { diffThemes: { dark: 'github-dark' } }, { diffThemes: { dark: 'bad theme', light: 'github-light' } }, { diffThemes: { dark: 'github-dark', light: 'bad theme' } }]) {
    expect(() => call('settings:set', patch)).toThrow(/Invalid IPC request/)
  }
  for (const crewDefaults of [null, [], { workflow: { roles: { boss: [] }, maxRounds: 1 } }, { workflow: { roles: {}, maxRounds: 11 } }, { workflow: { roles: {}, maxRounds: 1 }, presets: [{ name: 'x', pattern: 'mob', workflow: { roles: {}, maxRounds: 1 } }] }]) {
    expect(() => call('settings:set', { crewDefaults })).toThrow(/Invalid IPC request/)
  }
  call('settings:set', { crewDefaults: { workflow: { roles: { verifier: [{ agentId: 'claude', model: 'opus' }] }, maxRounds: 2, budgetUsd: 3 } } })
  expect(store.getSettings().crewDefaults).toStrictEqual({ workflow: { roles: { verifier: [{ agentId: 'claude', model: 'opus' }] }, maxRounds: 2, maxParallelSessions: 4, budgetUsd: 3 }, presets: [] })
  const workflow = { roles: {}, maxRounds: 1 }
  call('settings:set', { crewDefaults: { workflow, presets: [{ name: 'Compare', pattern: 'best-of-n', workflow }], defaultWorkflow: 'preset:Compare' } })
  expect(store.getSettings().crewDefaults.defaultWorkflow).toBe('preset:Compare')
  call('settings:set', { crewDefaults: { workflow, presets: [], defaultWorkflow: 'preset:Compare' } })
  expect(store.getSettings().crewDefaults.defaultWorkflow).toBeUndefined()
})

test('persists settings and wallpaper selection across restarts', async () => {
  call('settings:set', { fontSize: 16, memoryEnabled: true, memoryEmbeddingModel: 'custom-model', ollamaBaseUrl: 'http://127.0.0.1:11434/v1', allowOtherDevices: true, diffThemes: { dark: 'github-dark', light: 'github-light' } })
  writeFileSync(join(root, 'wallpaper', 'test.png'), imageFixture())
  expect(await call('wallpapers:list')).toStrictEqual([{ id: 'test.png', name: 'test.png', width: 4, height: 3 }])
  expect(await call('wallpapers:read', 'test.png')).toMatch(/^data:image\/png;base64,/)
  expect(await call('wallpapers:read', 'removed.png')).toBe(null)
  call('settings:set', { overviewBackgroundMode: 'image', overviewBackgroundColor: '#123456', overviewWallpaperId: 'test.png', caffeineMode: true })
  call('settings:set', { overviewBackgroundMode: 'color' })
  expect(store.getSettings().overviewWallpaperId, 'Mode changes retain selection').toBe('test.png')
  call('settings:set', { overviewBackgroundMode: 'image' })
  store.close()
  store = new Store(database, options)
  expect(store.getSettings().fontSize, 'Font size survives restart').toBe(16)
  expect(store.getSettings().memoryEnabled).toBe(true)
  expect(store.getSettings().memoryEmbeddingModel).toBe('custom-model')
  expect(store.getSettings().ollamaBaseUrl).toBe('http://127.0.0.1:11434/v1')
  expect(store.getSettings().overviewBackgroundMode).toBe('image')
  expect(store.getSettings().overviewBackgroundColor).toBe('#123456')
  expect(store.getSettings().overviewWallpaperId).toBe('test.png')
  expect(store.getSettings().caffeineMode, 'Existing settings survive').toBe(true)
  expect(store.getSettings().allowOtherDevices).toBe(true)
  expect(store.getSettings().diffThemes).toEqual({ dark: 'github-dark', light: 'github-light' })
  store.setSettings({ overviewWallpaperId: null })
  store.close()
  store = new Store(database, options)
  expect(store.getSettings().overviewWallpaperId, 'Cleared selection survives reopen').toBe(null)
  store.close()
})

test('recovers corrupt and legacy settings while preserving other preferences', async () => {
  store.setSettings({ caffeineMode: true })
  store.close()
  const raw = new DatabaseSync(join(root, 'workspaces', 'Default', 'anvil.db'))
  for (const [key, value] of Object.entries({ fontSize: 'garbage', overviewBackgroundMode: 'garbage', overviewBackgroundColor: 'url(file:///secret)', overviewWallpaperId: '../secret.png' })) {
    raw.prepare('UPDATE workspace_settings SET value = ? WHERE key = ?').run(value, key)
  }
  raw.close()
  store = new Store(database, options)
  expect(store.getSettings().overviewBackgroundMode).toBe('color')
  expect(store.getSettings().overviewBackgroundColor).toBe('#0c0d10')
  expect(store.getSettings().overviewWallpaperId).toBe(null)
  expect(store.getSettings().caffeineMode).toBe(true)
  expect(store.getSettings().fontSize, 'Invalid font size falls back').toBe(14)
  store.close()
  const legacy = new DatabaseSync(join(root, 'workspaces', 'Default', 'anvil.db'))
  legacy.prepare("DELETE FROM workspace_settings WHERE key LIKE 'overview%'").run()
  legacy.close()
  store = new Store(database, options)
  expect(store.getSettings().overviewBackgroundColor, 'Older databases receive defaults').toBe('#0c0d10')
  expect(store.getSettings().caffeineMode).toBe(true)
})

test('configures authenticated connections after the response and rolls back failed transitions', async () => {
  const ipc = createHandlerRegistry()
  const deferred: Array<() => void | Promise<void>> = []
  const modes: boolean[] = []
  const statuses: unknown[] = []
  let fail = false
  registerConnectionsHandlers(ipc, store, new ServerAuth(root), async (enabled) => {
    modes.push(enabled)
    if (fail) throw new Error('Port unavailable')
  }, (_workspaceId, status) => statuses.push(status))
  const invoke = (channel: 'connections:status' | 'connections:configure', input: unknown) => ipc.invoke(channel, input, {
    deferUntilResponse: (action) => deferred.push(action)
  })

  await expect(invoke('connections:configure', { workspaceId: 'default', allowOtherDevices: true })).rejects.toThrow(/password/)
  const enabling = await invoke('connections:configure', { workspaceId: 'default', allowOtherDevices: true, password: 'LAN secret' })
  expect(enabling).toEqual({ allowOtherDevices: false, tailscaleHttps: false, passwordConfigured: true, pending: true })
  expect(JSON.stringify(enabling)).not.toContain('LAN secret')
  expect(modes).toEqual([])
  await deferred.shift()!()
  expect(await invoke('connections:status', 'default')).toEqual({ allowOtherDevices: true, tailscaleHttps: false, passwordConfigured: true, pending: false })
  expect(store.getSettings().allowOtherDevices).toBe(true)

  await invoke('connections:configure', { workspaceId: 'default', allowOtherDevices: false })
  fail = true
  await deferred.shift()!()
  expect(modes).toEqual([true, false])
  expect(await invoke('connections:status', 'default')).toMatchObject({ allowOtherDevices: false, passwordConfigured: true, pending: false, error: 'Port unavailable' })
  expect(store.getSettings().allowOtherDevices).toBe(false)
  expect(JSON.stringify(statuses)).not.toContain('LAN secret')
})

test('configures LAN and Tailscale independently', async () => {
  const ipc = createHandlerRegistry()
  const deferred: Array<() => void | Promise<void>> = []
  const lanModes: boolean[] = []
  const tailscaleModes: boolean[] = []
  let tailscaleEnabled = false
  const tailscale: TailscaleConnection = {
    status: () => ({ tailscaleHttps: tailscaleEnabled }),
    async configure(enabled) {
      tailscaleModes.push(enabled)
      tailscaleEnabled = enabled
    },
    onStopped: () => () => {},
    async close() {}
  }
  registerConnectionsHandlers(ipc, store, new ServerAuth(root), async (enabled) => {
    lanModes.push(enabled)
  }, undefined, tailscale)
  const invoke = (input: unknown) => ipc.invoke('connections:configure', input, {
    deferUntilResponse: (action) => deferred.push(action)
  })

  await invoke({ workspaceId: 'default', allowOtherDevices: false, tailscaleHttps: true })
  await deferred.shift()!()
  expect(lanModes).toEqual([])
  expect(tailscaleModes).toEqual([true])
  expect(await ipc.invoke('connections:status', 'default')).toMatchObject({ allowOtherDevices: false, tailscaleHttps: true })
  expect(store.getSettings()).toMatchObject({ allowOtherDevices: false, tailscaleHttps: true })

  await expect(invoke({ workspaceId: 'default', allowOtherDevices: true, tailscaleHttps: true })).rejects.toThrow('password')
  await invoke({ workspaceId: 'default', allowOtherDevices: true, tailscaleHttps: true, password: 'remote secret' })
  await deferred.shift()!()
  expect(lanModes).toEqual([true])
  expect(tailscaleModes).toEqual([true])

  await invoke({ workspaceId: 'default', allowOtherDevices: true, tailscaleHttps: false })
  await deferred.shift()!()
  expect(lanModes).toEqual([true])
  expect(tailscaleModes).toEqual([true, false])
  expect(await ipc.invoke('connections:status', 'default')).toMatchObject({ allowOtherDevices: true, tailscaleHttps: false })
  expect(store.getSettings()).toMatchObject({ allowOtherDevices: true, tailscaleHttps: false })
})

test('changing the Tailscale HTTPS port restarts Tailscale on the new port', async () => {
  const ipc = createHandlerRegistry()
  const deferred: Array<() => void | Promise<void>> = []
  const calls: Array<[boolean, number | undefined]> = []
  let tailscaleEnabled = false
  const tailscale: TailscaleConnection = {
    status: () => ({ tailscaleHttps: tailscaleEnabled }),
    async configure(enabled, port) {
      calls.push([enabled, port])
      tailscaleEnabled = enabled
    },
    onStopped: () => () => {},
    async close() {}
  }
  registerConnectionsHandlers(ipc, store, new ServerAuth(root), async () => {}, undefined, tailscale)
  const invoke = (input: unknown) => ipc.invoke('connections:configure', input, {
    deferUntilResponse: (action) => deferred.push(action)
  })

  await invoke({ workspaceId: 'default', allowOtherDevices: false, tailscaleHttps: true, password: 'remote secret' })
  await deferred.shift()!()
  await invoke({ workspaceId: 'default', allowOtherDevices: false, tailscaleHttps: true, tailscaleHttpsPort: 9443 })
  await deferred.shift()!()
  expect(calls).toEqual([[true, 443], [true, 9443]])
  expect(store.getSettings()).toMatchObject({ tailscaleHttps: true, tailscaleHttpsPort: 9443 })
})

test('startup preserves Tailscale when a missing password disables LAN', async () => {
  store.setSettings({ allowOtherDevices: true, tailscaleHttps: true })
  let enabled = false
  const connections = registerConnectionsHandlers(createHandlerRegistry(), store, new ServerAuth(root), async () => {}, undefined, {
    status: () => ({ tailscaleHttps: enabled }),
    async configure(requested) { enabled = requested },
    onStopped: () => () => {},
    async close() {}
  })
  expect(await connections.initialize()).toMatchObject({
    allowOtherDevices: false, tailscaleHttps: true, passwordConfigured: false, error: expect.stringContaining('LAN access was disabled')
  })
  expect(store.getSettings()).toMatchObject({ allowOtherDevices: false, tailscaleHttps: true })
})

test('startup enables LAN only when both persisted intent and valid authentication exist', async () => {
  store.setSettings({ allowOtherDevices: true })
  const missingAuthModes: boolean[] = []
  const missingAuth = registerConnectionsHandlers(createHandlerRegistry(), store, new ServerAuth(root), async (enabled) => {
    missingAuthModes.push(enabled)
  })
  expect(await missingAuth.initialize()).toMatchObject({ allowOtherDevices: false, passwordConfigured: false, error: expect.stringContaining('disabled') })
  expect(store.getSettings().allowOtherDevices).toBe(false)
  expect(missingAuthModes).toEqual([])

  const auth = new ServerAuth(root)
  await auth.setPassword('startup secret')
  store.setSettings({ allowOtherDevices: true })
  const modes: boolean[] = []
  const configured = registerConnectionsHandlers(createHandlerRegistry(), store, auth, async (enabled) => { modes.push(enabled) })
  expect(await configured.initialize()).toEqual({ allowOtherDevices: true, tailscaleHttps: false, passwordConfigured: true, pending: false })
  expect(modes).toEqual([true])
})
