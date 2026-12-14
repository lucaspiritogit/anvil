import { app, BrowserWindow, dialog, Menu, nativeImage, Notification, shell, powerSaveBlocker, Tray, WebContentsView } from 'electron'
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
import { connectToServer } from './server-process'
import { resolveAppDataDirectory } from '@anvil/app-data'
import type { ServerTarget } from '@anvil/protocol/server-address'
import { BrowserSessionManager } from './browser-sessions'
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

const developmentRendererUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  ? process.env.ELECTRON_RENDERER_URL
  : ''
let rendererUrl = developmentRendererUrl
let mainWindow: BrowserWindow | null = null
let pendingWindow: BrowserWindow | null = null
let pendingRendererUrl = ''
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
browserSessions.setPortForwarder(async (port, taskId) => {
  const server = portTunnels.server()
  if (!server) return undefined
  const grant = await exposeServerPort(server, { port, createdBy: 'browser', ...(taskId ? { taskId } : {}) })
  return portTunnels.forward(port, grant.token)
})

function useServerTunnels(state: ServerConnectionState): void {
  portTunnels.setServer(state.target.mode === 'remote' ? state.url : undefined)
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
    for (const window of [mainWindow, pendingWindow]) {
      if (window && !window.isDestroyed()) window.webContents.send('desktop:update-changed', state)
    }
  }
)

function rendererAddress(url: string): string {
  return developmentRendererUrl || `${url}/`
}

function createRendererWindow(state: ServerConnectionState): BrowserWindow {
  const targetRendererUrl = rendererAddress(state.url)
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
      additionalArguments: [`--anvil-server-url=${state.url}`, `--anvil-server-mode=${state.target.mode}`],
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
  protectRendererWindow(window, targetRendererUrl, state.url)
  return window
}

async function replaceRenderer(state: ServerConnectionState): Promise<void> {
  const nextRendererUrl = rendererAddress(state.url)
  const nextWindow = createRendererWindow(state)
  pendingWindow = nextWindow
  pendingRendererUrl = nextRendererUrl
  try {
    await nextWindow.loadURL(nextRendererUrl)
  } catch (error) {
    pendingWindow = null
    pendingRendererUrl = ''
    if (!nextWindow.isDestroyed()) nextWindow.destroy()
    throw new Error(`Could not load the Anvil client from ${nextRendererUrl}.`, { cause: error })
  }
  browserSessions.closeAll()
  useServerTunnels(state)
  const previousWindow = mainWindow
  rendererUrl = nextRendererUrl
  mainWindow = nextWindow
  pendingWindow = null
  pendingRendererUrl = ''
  if (previousWindow && !previousWindow.isDestroyed()) previousWindow.destroy()
  nextWindow.show()
  nextWindow.webContents.send('settings:open-requested')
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
  reconnect: replaceRenderer,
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
    rendererUrl = rendererAddress(state.url)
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
    rendererUrl = rendererAddress(state.url)
    isClosing = registerAppShutdown(app, {
      showClosing: showClosingProcesses,
      cleanup: [() => browserTools.close(), () => portTunnels.closeAll(), () => connectionManager.close()],
      finalize: () => {},
      reportError: (error) => console.error('Could not stop Anvil server:', error)
    })
    process.on('SIGINT', () => app.quit())
    process.on('SIGTERM', () => app.quit())
    const desktop = createDesktopIpc(() => [
      ...(mainWindow ? [{ window: mainWindow, url: rendererUrl }] : []),
      ...(pendingWindow ? [{ window: pendingWindow, url: pendingRendererUrl }] : [])
    ])
    desktop.handle('desktop:pick-wallpaper', async () => {
      const result = await dialog.showOpenDialog({ title: 'Add wallpaper', properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      return result.canceled ? null : result.filePaths[0] ?? null
    })
    desktop.handle('desktop:pick-project-folder', () => pickProjectFolder(connectionManager.state().target.mode === 'local'))
    desktop.handle('desktop:read-project-file', readProjectFile)
    desktop.handle('desktop:release-project-folder', releaseProjectFolder)
    desktop.handle('desktop:open-path', (path) => shell.openPath(path))
    desktop.handle('desktop:open-pr-url', openExternalPullRequest)
    desktop.handle('desktop:open-login-url', openExternalCodexLogin)
    desktop.handle('desktop:open-anvil-url', openExternalAnvilUrl)
    desktop.handle('desktop:browser-state', (taskId) => browserSessions.state(taskId))
    desktop.handle('desktop:browser-layout', (layout) => browserSessions.layout(layout))
    desktop.handle('desktop:browser-viewport', (input) => browserSessions.viewport(input.taskId, input.viewport))
    desktop.handle('desktop:browser-navigate', (input) => browserSessions.navigate(input.taskId, input.action, input.url))
    desktop.handle('desktop:port-forward', async (input) => ({ localPort: await portTunnels.forward(input.port, input.token) }))
    desktop.handle('desktop:port-stop', (input) => { portTunnels.stop(input.port) })
    desktop.handle('desktop:port-open', async (input) => {
      const localPort = await portTunnels.forward(input.port, input.token)
      await shell.openExternal(`http://localhost:${localPort}${input.path ?? '/'}`)
      return { localPort }
    })
    const withRemotes = async (state: ServerConnectionState): Promise<ServerConnectionState> => ({ ...state, remotes: await connectionSettings.remotes().catch(() => []) })
    desktop.handle('desktop:server-target', () => withRemotes(connectionManager.state()))
    desktop.handle('desktop:set-server-target', async (target) => withRemotes(await connectionManager.setTarget(target)))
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
