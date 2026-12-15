import { onTestCleanup } from './test-cleanup'
import { test, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { isClaudeLoginUrl, isCodexLoginUrl, openExternalAnvilUrl, openExternalCodexLogin, createDesktopIpc, isRendererSender, isRendererUrl, openExternalLink, openExternalPullRequest, protectRendererWindow } from '../apps/desktop/src/main/renderer-security'
import { ANVIL_RELEASES_URL, DITHER_KIT_URL } from '@anvil/protocol/external-links'
import { isDesktopRequest } from '@anvil/protocol/desktop-requests'
import { handlers, shell } from './issue-tracker-doubles'
import { rendererContents, rendererEvent, rendererFrame, rendererUrl, rendererWindow } from './renderer-fixture'

test('validates renderer URLs and exact sender frame identity', async () => {
  for (const url of [rendererUrl, `${rendererUrl}#task`]) expect(isRendererUrl(url, rendererUrl)).toBeTruthy()
  for (const url of ['', 'not a url', 'https://example.com', 'http://localhost:5174/', `${rendererUrl}other`, `${rendererUrl}?other`, 'http://localhost:5173.evil.com/', 'file:///tmp/index.html']) {
    expect(isRendererUrl(url, rendererUrl), url).toBe(false)
  }
  const packagedUrl = 'file:///Applications/Anvil.app/Contents/Resources/app.asar/out/renderer/index.html'
  expect(isRendererUrl(`${packagedUrl}#task`, packagedUrl)).toBeTruthy()
  expect(isRendererUrl(packagedUrl.replace('index.html', 'other.html'), packagedUrl)).toBe(false)
  expect(isRendererUrl('file:///tmp/index.html', packagedUrl)).toBe(false)
  expect(isRendererSender(rendererEvent, rendererWindow, rendererUrl)).toBeTruthy()
  expect(isRendererSender(rendererEvent, null, rendererUrl)).toBe(false)
  expect(isRendererSender(rendererEvent, { isDestroyed: () => true } as BrowserWindow, rendererUrl)).toBe(false)
  for (const event of [
    { sender: { ...rendererContents }, senderFrame: rendererFrame },
    { sender: rendererContents, senderFrame: { ...rendererFrame } },
    { sender: rendererContents, senderFrame: null }
  ]) expect(isRendererSender(event as unknown as IpcMainInvokeEvent, rendererWindow, rendererUrl)).toBe(false)
  onTestCleanup(() => { rendererFrame.url = rendererUrl })
  rendererFrame.url = 'https://example.com/'
  expect(isRendererSender(rendererEvent, rendererWindow, rendererUrl)).toBe(false)
  rendererFrame.url = packagedUrl
  expect(isRendererSender(rendererEvent, rendererWindow, packagedUrl)).toBeTruthy()
  rendererFrame.url = rendererUrl
})

test('desktop IPC rejects secondary renderers and malformed shell inputs', async () => {
  let trustedUrl = rendererUrl
  const ipc = createDesktopIpc(() => [{ window: rendererWindow, url: trustedUrl }])
  ipc.handle('desktop:open-path', (path) => path)
  ipc.handle('desktop:browser-state', (taskId) => ({ taskId, open: true, viewport: 'desktop' }))
  ipc.handle('desktop:browser-layout', (layout) => layout)
  ipc.handle('desktop:browser-viewport', (input) => input)
  ipc.handle('desktop:server-target', () => ({ target: { mode: 'local' }, url: 'http://127.0.0.1:4780' }))
  ipc.handle('desktop:set-server-target', (target) => target)
  const open = handlers.get('desktop:open-path')!
  expect(open(rendererEvent, '/project')).toBe('/project')
  expect(() => open({ ...rendererEvent, senderFrame: null }, '/project')).toThrow('Unauthorized IPC sender')
  expect(() => open(rendererEvent, { path: '/project' })).toThrow('Invalid desktop request')
  expect(handlers.get('desktop:browser-state')!(rendererEvent, 'task-a')).toEqual({ taskId: 'task-a', open: true, viewport: 'desktop' })
  const layout = { taskId: 'task-a', visible: true, bounds: { x: 500, y: 100, width: 600, height: 700 } }
  expect(handlers.get('desktop:browser-layout')!(rendererEvent, layout)).toEqual(layout)
  const placed = { ...layout, zoom: 1.5, fit: false }
  expect(handlers.get('desktop:browser-layout')!(rendererEvent, placed)).toEqual(placed)
  for (const malformed of [
    { ...layout, taskId: '' },
    { ...layout, visible: 'true' },
    { ...layout, zoom: '1.5' },
    { ...layout, zoom: 0 },
    { ...layout, zoom: 10 },
    { ...layout, fit: 'false' },
    { ...layout, bounds: { ...layout.bounds, width: -1 } },
    { ...layout, bounds: { ...layout.bounds, width: 0 } },
    { ...layout, bounds: { ...layout.bounds, x: 1.5 } },
    { ...layout, bounds: { ...layout.bounds, extra: 1 } },
    { ...layout, extra: true }
  ]) expect(() => handlers.get('desktop:browser-layout')!(rendererEvent, malformed)).toThrow('Invalid desktop request')
  expect(handlers.get('desktop:browser-viewport')!(rendererEvent, { taskId: 'task-a', viewport: 'mobile' })).toEqual({ taskId: 'task-a', viewport: 'mobile' })
  for (const malformed of [{ taskId: '', viewport: 'mobile' }, { taskId: 'task-a', viewport: 'tablet' }, { taskId: 'task-a' }, { taskId: 'task-a', viewport: 'desktop', extra: true }]) {
    expect(() => handlers.get('desktop:browser-viewport')!(rendererEvent, malformed)).toThrow('Invalid desktop request')
  }
  expect(handlers.get('desktop:server-target')!(rendererEvent)).toEqual({ target: { mode: 'local' }, url: 'http://127.0.0.1:4780' })
  expect(handlers.get('desktop:set-server-target')!(rendererEvent, { mode: 'remote', url: 'https://anvil.example' })).toEqual({ mode: 'remote', url: 'https://anvil.example' })
  for (const malformed of [undefined, null, {}, { mode: 'local', url: 'https://anvil.example' }, { mode: 'remote' }, { mode: 'remote', url: '' }, { mode: 'remote', url: 'https://anvil.example', extra: true }]) {
    expect(() => handlers.get('desktop:set-server-target')!(rendererEvent, malformed)).toThrow('Invalid desktop request')
  }
  trustedUrl = 'https://remote.example/'
  expect(() => open(rendererEvent, '/project')).toThrow('Unauthorized IPC sender')
  rendererFrame.url = trustedUrl
  expect(open(rendererEvent, '/project')).toBe('/project')
  rendererFrame.url = rendererUrl
})

test('validates PR URLs and blocks navigation, subframes and popups', async () => {
  const opened: string[] = []
  Object.assign(shell, { openExternal: async (url: string) => { opened.push(url) } })
  const prUrl = 'https://github.com/openai/codex/pull/1'
  await openExternalPullRequest(prUrl)
  expect(opened).toStrictEqual([prUrl])
  for (const value of [null, {}, '', 'not a url', 'javascript:alert(1)', 'file:///tmp/test', 'mailto:test@example.com', 'https://example.com', 'https://github.com.evil.com/o/r/pull/1', 'https://user@github.com/o/r/pull/1', 'https://github.com/o/../pull/1', `${prUrl}\n`, `${prUrl}?redirect=evil`, `${prUrl}#fragment`]) {
    await expect(openExternalPullRequest(value)).rejects.toThrow(/Invalid GitHub PR URL/)
  }
  expect(opened).toStrictEqual([prUrl])

  let popup: (details: { url: string }) => { action: string }
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: (handler: typeof popup) => { popup = handler }
  })
  protectRendererWindow({ webContents: contents } as unknown as BrowserWindow, rendererUrl)
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    for (const url of [rendererUrl, `${rendererUrl}#task`, 'https://example.com/', 'file:///tmp/test', `${rendererUrl}other`]) {
      let prevented = false
      contents.emit(name, { url, isMainFrame: true, preventDefault: () => { prevented = true } }, url, false, true)
      expect(prevented, `${name}: ${url}`).toBe(!isRendererUrl(url, rendererUrl))
    }
  }
  for (const name of ['will-frame-navigate', 'will-redirect']) {
    let prevented = false
    contents.emit(name, { url: rendererUrl, isMainFrame: false, preventDefault: () => { prevented = true } }, rendererUrl, false, false)
    expect(prevented, name).toBeTruthy()
  }
  expect(popup!({ url: prUrl }).action).toBe('deny')
  expect(opened).toStrictEqual([prUrl, prUrl])
  await openExternalLink(DITHER_KIT_URL)
  expect(popup!({ url: DITHER_KIT_URL }).action).toBe('deny')
  expect(opened).toStrictEqual([prUrl, prUrl, DITHER_KIT_URL, DITHER_KIT_URL])
  await expect(openExternalLink('https://www.tripwire.sh/dither-kit?redirect=evil')).rejects.toThrow(/Invalid external URL/)
  Object.assign(shell, { openExternal: async () => { throw new Error('fixture opener failure') } })
  await expect(openExternalPullRequest(prUrl)).rejects.toThrow(/Could not open the GitHub PR/)
  const warnings: unknown[][] = []
  const warn = console.warn
  console.warn = (...args) => { warnings.push(args) }
  try {
    expect(popup!({ url: 'javascript:alert(1)' }).action).toBe('deny')
    expect(popup!({ url: prUrl }).action).toBe('deny')
    await new Promise((resolve) => setImmediate(resolve))
    expect(warnings.length).toBe(2)
  } finally {
    console.warn = warn
  }
})

test('subframes may load design files from the Anvil server only', () => {
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} })
  protectRendererWindow({ webContents: contents } as unknown as BrowserWindow, 'http://localhost:5173/', 'http://127.0.0.1:4780')
  for (const [url, isMainFrame, allowed] of [
    ['http://127.0.0.1:4780/design-files/token/design/index.html', false, true],
    ['http://127.0.0.1:4780/design-files/token/design/index.html', true, false],
    ['http://127.0.0.1:4780/rpc', false, false],
    ['http://127.0.0.1:4781/design-files/token/design/index.html', false, false],
    ['https://example.com/design-files/token/design/index.html', false, false]
  ] as const) {
    let prevented = false
    contents.emit('will-frame-navigate', { url, isMainFrame, preventDefault: () => { prevented = true } })
    expect(prevented, `${url} main=${isMainFrame}`).toBe(!allowed)
  }
})

test('subframes may load design files proxied through the anvil scheme', () => {
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} })
  protectRendererWindow({ webContents: contents } as unknown as BrowserWindow, 'anvil://app/', 'anvil://app')
  for (const [url, allowed] of [
    ['anvil://app/design-files/token/design/index.html', true],
    ['anvil://app/machines/0123456789abcdef/design-files/token/design/index.html', true],
    ['anvil://app/machines/zz/design-files/token/design/index.html', false],
    ['anvil://app/rpc', false],
    ['anvil://other/design-files/token/design/index.html', false]
  ] as const) {
    let prevented = false
    contents.emit('will-frame-navigate', { url, isMainFrame: false, preventDefault: () => { prevented = true } })
    expect(prevented, url).toBe(!allowed)
  }
})

test('Codex browser login allows only canonical HTTPS native account hosts', async () => {
  const opened: string[] = []
  Object.assign(shell, { openExternal: async (url: string) => { opened.push(url) } })
  for (const url of ['https://auth.openai.com/authorize?state=fixture', 'https://chatgpt.com/auth/login']) {
    expect(isCodexLoginUrl(url)).toBe(true)
    await openExternalCodexLogin(url)
  }
  expect(opened).toHaveLength(2)
  for (const url of ['javascript:alert(1)', 'file:///tmp/auth', 'http://auth.openai.com/login', 'https://auth.openai.com.evil.test/', 'https://evil.test/?next=https://auth.openai.com', 'https://user:secret@auth.openai.com/', 'https://auth.openai.com:444/', ' https://auth.openai.com/']) {
    expect(isCodexLoginUrl(url)).toBe(false)
    await expect(openExternalCodexLogin(url)).rejects.toThrow('Invalid Codex sign-in URL')
  }
})

test('Claude OAuth links from the terminal open externally only for canonical HTTPS Claude hosts', async () => {
  const opened: string[] = []
  Object.assign(shell, { openExternal: async (url: string) => { opened.push(url) } })
  for (const url of ['https://claude.com/cai/oauth/authorize?code=true&state=fixture', 'https://claude.ai/oauth/authorize?state=fixture', 'https://platform.claude.com/oauth/authorize?state=fixture']) {
    expect(isClaudeLoginUrl(url)).toBe(true)
    await openExternalLink(url)
  }
  expect(opened).toHaveLength(3)
  for (const url of ['http://claude.ai/oauth/authorize', 'https://claude.ai/settings', 'https://claude.ai.evil.test/oauth/authorize', 'https://user:secret@claude.ai/oauth/authorize', 'https://claude.ai:444/oauth/authorize', ' https://claude.ai/oauth/authorize']) {
    expect(isClaudeLoginUrl(url)).toBe(false)
    await expect(openExternalLink(url)).rejects.toThrow()
  }
})

test('Anvil update links open externally only for the canonical Anvil repository', async () => {
  const opened: string[] = []
  Object.assign(shell, { openExternal: async (url: string) => { opened.push(url) } })
  const allowed = [
    ANVIL_RELEASES_URL,
    'https://github.com/lucaspiritogit/anvil',
    `https://github.com/lucaspiritogit/anvil/compare/${'a'.repeat(40)}...${'b'.repeat(40)}`
  ]
  for (const url of allowed) {
    expect(isDesktopRequest('desktop:open-anvil-url', url), url).toBe(true)
    await openExternalAnvilUrl(url)
  }
  expect(opened).toEqual(allowed)
  for (const url of [
    'http://github.com/lucaspiritogit/anvil',
    'https://github.com/lucaspiritogit/anvil-evil',
    'https://github.com/lucaspiritogit/anvilx/releases',
    'https://github.com/other/anvil',
    'https://evil.com/lucaspiritogit/anvil',
    'https://github.com.evil.com/lucaspiritogit/anvil',
    'https://user@github.com/lucaspiritogit/anvil',
    'https://github.com:8443/lucaspiritogit/anvil',
    'https://github.com/lucaspiritogit/anvil/../../other/repo',
    'javascript:alert(1)',
    ''
  ]) {
    expect(isDesktopRequest('desktop:open-anvil-url', url), url).toBe(false)
    await expect(openExternalAnvilUrl(url)).rejects.toThrow('Invalid Anvil repository URL')
  }
  expect(opened).toEqual(allowed)
})

test('desktop port requests accept only a well-formed machine id', () => {
  const token = 'a'.repeat(64)
  expect(isDesktopRequest('desktop:port-forward', { port: 3000, token, machineId: '0123456789abcdef' })).toBe(true)
  expect(isDesktopRequest('desktop:port-open', { port: 3000, token, path: '/', machineId: '0123456789abcdef' })).toBe(true)
  expect(isDesktopRequest('desktop:port-stop', { port: 3000, machineId: '0123456789abcdef' })).toBe(true)
  expect(isDesktopRequest('desktop:port-forward', { port: 3000, token, machineId: '../home' })).toBe(false)
  expect(isDesktopRequest('desktop:port-stop', { port: 3000, machineId: 7 })).toBe(false)
})

test('task browser navigation accepts only a well-formed machine id', () => {
  expect(isDesktopRequest('desktop:browser-navigate', { taskId: 't', action: 'open', url: 'http://localhost:3000', machineId: '0123456789abcdef' })).toBe(true)
  expect(isDesktopRequest('desktop:browser-navigate', { taskId: 't', action: 'reload', machineId: '0123456789abcdef' })).toBe(true)
  expect(isDesktopRequest('desktop:browser-navigate', { taskId: 't', action: 'open', url: 'http://localhost:3000', machineId: '../home' })).toBe(false)
})
