import { app, BrowserWindow, dialog, Menu, nativeImage, net, Notification, protocol, shell, powerSaveBlocker, Tray, WebContentsView } from 'electron'
import { showNotificationSettings } from './mac-notifications'
import { join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { autoUpdater } from 'electron-updater'
import { createDesktopIpc, openExternalAnvilUrl, openExternalCodexLogin, openExternalPullRequest, protectRendererWindow } from './renderer-security'
import { registerAppShutdown } from './app-shutdown'
import { registerCaffeineMode } from './caffeine-mode'
import { createServerCaffeineActivity, exposeServerPort } from './server-activity'
import { PortTunnels } from './port-tunnels'
import { ServerConnectionManager, type ServerConnectionState } from './server-connection-manager'
import { ServerConnectionSettings } from './server-connection-settings'
import { machineId, RENDERER_ORIGIN, RENDERER_SCHEME, RENDERER_URL, RendererProtocol } from './renderer-protocol'
import type { DesktopMachine } from '@anvil/protocol/desktop-requests'
import { serverAddress } from '@anvil/protocol/server-address'
import { connectToServer, type ServerConnection } from './server-process'
import { resolveAppDataDirectory } from '@anvil/app-data'
import type { ServerTarget } from '@anvil/protocol/server-address'
import { BrowserSessionManager, webUrl } from './browser-sessions'
import { BrowserToolServer } from './browser-tools'
import { pickProjectFolder, readProjectFile, releaseProjectFolder } from './project-folder'
import { DesktopUpdates, desktopUpdatesSupported } from './desktop-updates'
import { BackgroundTray, trayAlertBody, trayAlertTitle } from './background-tray'
import appIcon from '../../../../build/icon.png?asset'

const dataDirectory = resolveAppDataDirectory(app.getPath('home'), app.isPackaged, process.env.ANVIL_DATA_DIR)
if (!app.isPackaged || process.env.ANVIL_DATA_DIR) {
  const profileDirectory = join(dataDirectory, 'electron')
  mkdirSync(profileDirectory, { recursive: true })
  app.setPath('userData', profileDirectory)
}
if (!app.isPackaged) app.setName('Anvil Dev')

protocol.registerSchemesAsPrivileged([{
  scheme: RENDERER_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true }
}])

const developmentRendererUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  ? process.env.ELECTRON_RENDERER_URL
  : ''
const rendererUrl = RENDERER_URL
let mainWindow: BrowserWindow | null = null
const machineUrls = new Map<string, string>()
const rendererProtocol = new RendererProtocol({
  rendererDirectory: join(__dirname, '../server/public'),
  ...(developmentRendererUrl ? { developmentUrl: developmentRendererUrl } : {}),
  fetch: (input, init) => net.fetch(input, init as RequestInit),
  machineUrl: (id) => machineUrls.get(id) ?? homeUrlFor(id)
})

function homeUrlFor(id: string): string | undefined {
  const home = rendererProtocol.server()
  return home && machineId(home) === id ? home : undefined
}
let creatingWindow: Promise<void> | undefined
let isClosing = (): boolean => false
let tray: Tray | null = null
let trayAlert: Notification | null = null
let trayDialogShown = false
const backgroundTray = new BackgroundTray({ isQuitting: () => isClosing(), alert: alertMovedToTray })

function alertMovedToTray(): void {
  if (Notification.isSupported()) {
    trayAlert?.close()
    const notification = new Notification({ title: trayAlertTitle, body: trayAlertBody, icon: appIcon, silent: true })
    notification.on('click', showMainWindow)
    notification.on('close', () => { if (trayAlert === notification) trayAlert = null })
    trayAlert = notification
    notification.show()
    return
  }
  if (trayDialogShown) return
  trayDialogShown = true
  void dialog.showMessageBox({ type: 'info', title: trayAlertTitle, message: trayAlertTitle, detail: trayAlertBody, buttons: ['OK'] })
}

function showMainWindow(): void {
  if (isClosing()) return
  if (backgroundTray.reveal(mainWindow)) return
  void createWindow().catch((error) => console.error('Could not open Anvil:', error))
}

function createTray(): void {
  if (tray) return
  const size = process.platform === 'darwin' ? 18 : process.platform === 'win32' ? 16 : 22
  tray = new Tray(nativeImage.createFromPath(appIcon).resize({ width: size, height: size }))
  tray.setToolTip(app.name)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Anvil', click: showMainWindow },
    { label: 'Settings…', click: openSettings },
    { type: 'separator' },
    { label: 'Quit Anvil', click: () => app.quit() }
  ]))
  if (process.platform !== 'darwin') tray.on('click', showMainWindow)
}
const browserViews = new Set<WebContentsView>()
const browserSessions = new BrowserSessionManager({
  create(webPreferences) {
    const view = new WebContentsView({ webPreferences })
    browserViews.add(view)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.addChildView(view)
    return view
  },
  remove(view) {
    browserViews.delete(view as WebContentsView)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(view as WebContentsView)
  }
}, (state) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:browser-changed', state)
})
const browserTools = new BrowserToolServer(browserSessions)
const portTunnels = new PortTunnels()
const browserTaskMachines = new Map<string, string>()
browserSessions.setPortForwarder(async (port, taskId) => {
  const tunnels = tunnelsFor(taskId ? browserTaskMachines.get(taskId) : undefined)
  const server = tunnels.server()
  if (!server) return 'direct'
  const grant = await exposeServerPort(server, { port, createdBy: 'browser', ...(taskId ? { taskId } : {}) })
  return tunnels.forward(port, grant.token)
})

const machineTunnels = new Map<string, PortTunnels>()

function useServerTunnels(state: ServerConnectionState): void {
  portTunnels.setServer(state.target.mode === 'remote' ? state.url : undefined)
}

function pruneMachineTunnels(): void {
  for (const [id, tunnels] of machineTunnels) {
    if (!homeUrlFor(id) && machineUrls.has(id)) continue
    tunnels.closeAll()
    machineTunnels.delete(id)
  }
}

function tunnelsFor(id: string | undefined): PortTunnels {
  if (!id || homeUrlFor(id)) return portTunnels
  const url = machineUrls.get(id)
  if (!url) throw new Error('That machine is no longer connected.')
  let tunnels = machineTunnels.get(id)
  if (!tunnels) {
    tunnels = new PortTunnels()
    machineTunnels.set(id, tunnels)
  }
  tunnels.setServer(url === localConnection?.url ? undefined : url)
  return tunnels
}
const desktopUpdates = new DesktopUpdates(
  desktopUpdatesSupported({
    releaseBuild: __ANVIL_RELEASE_BUILD__,
    packaged: app.isPackaged,
    platform: process.platform,
    env: process.env,
    hasUpdateConfig: app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))
  }) ? autoUpdater : null,
  app.getVersion(),
  (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:update-changed', state)
  }
)

function createRendererWindow(state: ServerConnectionState): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#0c0d10',
    icon: appIcon,
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 14, y: 15 } : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      additionalArguments: [`--anvil-server-mode=${state.target.mode}`],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  window.on('close', (event) => {
    if (isClosing()) event.preventDefault()
    else backgroundTray.handleClose(window, event)
  })
  window.on('closed', () => {
    if (mainWindow !== window) return
    for (const view of browserViews) view.setVisible(false)
    mainWindow = null
  })
  protectRendererWindow(window, rendererUrl, RENDERER_ORIGIN)
  return window
}

let localMachine: Promise<ServerConnection | undefined> | undefined
let localConnection: ServerConnection | undefined
let homeMode: ServerTarget['mode'] = 'local'

function startLocalMachine(): Promise<ServerConnection | undefined> {
  localMachine ??= connectToServer({
    executable: process.execPath,
    entry: join(__dirname, '../server/index.js'),
    dataDirectory,
    rendererOrigin: developmentRendererUrl ? new URL(developmentRendererUrl).origin : undefined,
    packaged: app.isPackaged,
    browserHost: browserTools,
    target: { mode: 'local' }
  }).then((connection) => {
    localConnection = connection
    return connection
  }, (error: unknown) => {
    console.error('Could not start the local Anvil server:', error)
    localMachine = undefined
    return undefined
  })
  return localMachine
}

async function closeLocalMachine(): Promise<void> {
  const connection = await localMachine
  localMachine = undefined
  localConnection = undefined
  await connection?.close()
}

async function machines(): Promise<DesktopMachine[]> {
  const remotes = await connectionSettings.remotes().catch((): string[] => [])
  const home = rendererProtocol.server()
  const local = homeMode === 'remote' ? localConnection : undefined
  machineUrls.clear()
  const list: DesktopMachine[] = home ? [{ id: machineId(home), url: home, label: new URL(home).host, home: true, ...(homeMode === 'local' ? { local: true } : {}) }] : []
  if (local && local.url !== home) {
    const id = machineId(local.url)
    machineUrls.set(id, local.url)
    list.push({ id, url: local.url, label: 'This computer', local: true })
  }
  for (const url of remotes) {
    if (url === home || machineUrls.has(machineId(url))) continue
    const id = machineId(url)
    machineUrls.set(id, url)
    list.push({ id, url, label: new URL(url).host })
  }
  return list
}

async function useServer(state: ServerConnectionState): Promise<void> {
  rendererProtocol.setServer(state.url)
  homeMode = state.target.mode
  await machines()
  pruneMachineTunnels()
}

function useLocalMachine(state: ServerConnectionState): void {
  if (state.target.mode === 'remote') void startLocalMachine().then(publishMachines)
}

async function publishMachines(): Promise<void> {
  const list = await machines()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:machines-changed', list)
}

async function switchServer(state: ServerConnectionState): Promise<void> {
  browserSessions.closeAll()
  useServerTunnels(state)
  await useServer(state)
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  window.webContents.send('desktop:server-changed', { ...state, remotes: await connectionSettings.remotes().catch(() => []) })
  window.webContents.send('desktop:machines-changed', await machines())
}

async function addMachine(value: string): Promise<DesktopMachine[]> {
  const url = serverAddress(value.trim())
  const response = await net.fetch(`${url}/health`, { redirect: 'error' }).catch((error: unknown) => {
    throw new Error(`Could not reach an Anvil server at ${url}.`, { cause: error })
  })
  const health = await response.json().catch(() => null) as { service?: unknown; ok?: unknown } | null
  if (!response.ok || health?.service !== 'anvil' || health.ok !== true) throw new Error(`The service at ${url} is not a compatible Anvil server.`)
  await connectionSettings.addRemote(url)
  const list = await machines()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:machines-changed', list)
  return list
}

async function removeMachine(id: string): Promise<DesktopMachine[]> {
  await machines()
  const url = machineUrls.get(id)
  if (url) await connectionSettings.removeRemote(url)
  const list = await machines()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:machines-changed', list)
  return list
}

const connectionSettings = new ServerConnectionSettings(app.getPath('userData'))
const connectionManager = new ServerConnectionManager({
  settings: connectionSettings,
  connect: (target) => {
    if (target.mode === 'local') browserTools.setRemoteHost(undefined)
    return connectToServer({
      executable: process.execPath,
      entry: join(__dirname, '../server/index.js'),
      dataDirectory,
      rendererOrigin: developmentRendererUrl ? new URL(developmentRendererUrl).origin : undefined,
      packaged: app.isPackaged,
      browserHost: browserTools,
      target
    })
  },
  reconnect: switchServer,
  startActivity: (url) => registerCaffeineMode(createServerCaffeineActivity(url, browserTools, (ports) => {
    if (portTunnels.server() === url) portTunnels.retain(ports.map((forward) => forward.port))
  }), powerSaveBlocker),
  reportCleanupError: (error) => console.error('Could not clean up the previous Anvil server connection:', error)
})

async function createWindow(openSettingsOnLoad = false): Promise<void> {
  if (creatingWindow || mainWindow) return creatingWindow
  creatingWindow = (async () => {
    const state = connectionManager.state()
    const window = createRendererWindow(state)
    mainWindow = window
    for (const view of browserViews) {
      window.contentView.addChildView(view)
      view.setVisible(false)
    }
    try {
      await window.loadURL(rendererUrl)
      if (!window.isDestroyed()) {
        window.show()
        if (openSettingsOnLoad) window.webContents.send('settings:open-requested')
      }
    } catch (error) {
      if (mainWindow === window) mainWindow = null
      if (!window.isDestroyed()) window.destroy()
      throw error
    }
  })().finally(() => { creatingWindow = undefined })
  return creatingWindow
}

function openSettings(): void {
  if (isClosing()) return
  if (!mainWindow) {
    void createWindow(true).catch((error) => console.error('Could not open Anvil:', error))
    return
  }
  const window = mainWindow
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
  const request = (): void => {
    if (!window.isDestroyed()) window.webContents.send('settings:open-requested')
  }
  if (window.webContents.isLoadingMainFrame()) window.webContents.once('did-finish-load', request)
  else request()
}

async function showClosingProcesses(): Promise<void> {
  const closingWindow = new BrowserWindow({
    width: 320, height: 140, show: false, frame: false, resizable: false,
    backgroundColor: '#0c0d10', alwaysOnTop: true,
    ...(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? { parent: mainWindow, modal: true } : {}),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  closingWindow.on('close', (event) => { if (isClosing()) event.preventDefault() })
  const closingWindowReady = new Promise<void>((resolve) => {
    closingWindow.once('ready-to-show', () => {
      if (!closingWindow.isDestroyed()) closingWindow.show()
      resolve()
    })
  })
  const closingUrl = new URL('closing.html', rendererUrl).href
  try {
    await closingWindow.loadURL(closingUrl)
    await closingWindowReady
  } catch (error) {
    console.warn('Could not show closing window:', error)
  }
}

async function startConnection(): Promise<ServerConnectionState | undefined> {
  let target: ServerTarget | undefined
  let persist = false
  while (true) {
    try {
      return await connectionManager.start(target, persist)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: 'Anvil server unavailable',
        message: 'Anvil could not connect to its configured server.',
        detail: `${message}\n\nRetry the saved server, or reset this client to its built-in local server.`,
        buttons: ['Retry', 'Use Local Server', 'Quit'],
        defaultId: 0,
        cancelId: 2
      })
      if (response === 2) {
        app.quit()
        return undefined
      }
      if (response === 1) {
        target = { mode: 'local' }
        persist = true
      }
    }
  }
}

const ownsInstance = app.requestSingleInstanceLock()
if (!ownsInstance) app.quit()

app.on('second-instance', () => {
  showMainWindow()
})

if (ownsInstance) app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(appIcon)
  try {
    const state = await startConnection()
    if (!state) return
    useServerTunnels(state)
    await useServer(state)
    useLocalMachine(state)
    protocol.handle(RENDERER_SCHEME, (request) => rendererProtocol.handle(request))
    isClosing = registerAppShutdown(app, {
      showClosing: showClosingProcesses,
      cleanup: [() => browserTools.close(), () => portTunnels.closeAll(), () => { for (const tunnels of machineTunnels.values()) tunnels.closeAll() }, () => connectionManager.close(), () => closeLocalMachine()],
      finalize: () => {},
      reportError: (error) => console.error('Could not stop Anvil server:', error)
    })
    process.on('SIGINT', () => app.quit())
    process.on('SIGTERM', () => app.quit())
    const desktop = createDesktopIpc(() => mainWindow ? [{ window: mainWindow, url: rendererUrl }] : [])
    desktop.handle('desktop:pick-wallpaper', async () => {
      const result = await dialog.showOpenDialog({ title: 'Add wallpaper', properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      return result.canceled ? null : result.filePaths[0] ?? null
    })
    desktop.handle('desktop:pick-project-folder', () => pickProjectFolder(connectionManager.state().target.mode === 'local'))
    desktop.handle('desktop:read-project-file', readProjectFile)
    desktop.handle('desktop:release-project-folder', releaseProjectFolder)
    desktop.handle('desktop:open-path', (path) => shell.openPath(path))
    desktop.handle('desktop:open-chat-url', (value) => shell.openExternal(webUrl(value)))
    desktop.handle('desktop:open-pr-url', openExternalPullRequest)
    desktop.handle('desktop:open-login-url', openExternalCodexLogin)
    desktop.handle('desktop:open-anvil-url', openExternalAnvilUrl)
    desktop.handle('desktop:browser-state', (taskId) => browserSessions.state(taskId))
    desktop.handle('desktop:browser-layout', (layout) => browserSessions.layout(layout))
    desktop.handle('desktop:browser-capture', (taskId) => browserSessions.capture(taskId))
    desktop.handle('desktop:browser-viewport', (input) => browserSessions.viewport(input.taskId, input.viewport))
    desktop.handle('desktop:browser-navigate', (input) => {
      if (input.machineId) browserTaskMachines.set(input.taskId, input.machineId)
      else if (input.action === 'open' || input.action === 'close') browserTaskMachines.delete(input.taskId)
      return browserSessions.navigate(input.taskId, input.action, input.url)
    })
    desktop.handle('desktop:port-forward', async (input) => ({ localPort: await tunnelsFor(input.machineId).forward(input.port, input.token) }))
    desktop.handle('desktop:port-stop', (input) => { tunnelsFor(input.machineId).stop(input.port) })
    desktop.handle('desktop:port-open', async (input) => {
      const localPort = await tunnelsFor(input.machineId).forward(input.port, input.token)
      await shell.openExternal(`http://localhost:${localPort}${input.path ?? '/'}`)
      return { localPort }
    })
    const withRemotes = async (state: ServerConnectionState): Promise<ServerConnectionState> => ({ ...state, remotes: await connectionSettings.remotes().catch(() => []) })
    desktop.handle('desktop:server-target', () => withRemotes(connectionManager.state()))
    desktop.handle('desktop:set-server-target', async (target) => {
      const state = await connectionManager.setTarget(target)
      useLocalMachine(state)
      return withRemotes(state)
    })
    desktop.handle('desktop:machines', () => machines())
    desktop.handle('desktop:add-machine', addMachine)
    desktop.handle('desktop:remove-machine', removeMachine)
    desktop.handle('desktop:update-state', () => desktopUpdates.state())
    desktop.handle('desktop:update-check', () => desktopUpdates.check())
    desktop.handle('desktop:update-install', () => desktopUpdates.install())
    await createWindow()
    createTray()
    const settingsMenu = { label: 'Settings…', accelerator: 'CommandOrControl+,', click: openSettings }
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ label: app.name, submenu: [
        { role: 'about' as const }, { type: 'separator' as const }, settingsMenu,
        { label: 'Notifications…', click: () => { void showNotificationSettings().catch(console.warn) } },
        { type: 'separator' as const }, { role: 'services' as const },
        { type: 'separator' as const }, { role: 'hide' as const }, { role: 'hideOthers' as const },
        { role: 'unhide' as const }, { type: 'separator' as const }, { role: 'quit' as const }
      ] }] : [{ label: 'File', submenu: [settingsMenu, { role: 'quit' as const }] }]),
      { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }
    ]))
    app.on('activate', () => {
      showMainWindow()
    })
  } catch (error) {
    console.error('Could not start Anvil:', error)
    dialog.showErrorBox('Anvil failed to start', error instanceof Error ? error.message : String(error))
    app.quit()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !tray) app.quit()
})
