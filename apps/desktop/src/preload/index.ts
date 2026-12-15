import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { createAnvilApi } from '@anvil/client-api'
import type { BrowserObservationState } from '@anvil/protocol/browser-observation'
import type { DesktopUpdateState } from '@anvil/protocol/desktop-updates'
import type { DesktopMachine, DesktopServerConnectionState } from '@anvil/protocol/desktop-requests'

// Keep native-menu requests made while React is still loading.
let settingsOpenPending = false
let settingsOpenHandler: (() => void) | undefined
ipcRenderer.on('settings:open-requested', () => {
  if (settingsOpenHandler) settingsOpenHandler()
  else settingsOpenPending = true
})

let localServer = process.argv.includes('--anvil-server-mode=local')
ipcRenderer.on('desktop:server-changed', (_event, state: DesktopServerConnectionState) => {
  localServer = state.target.mode === 'local'
})
const api = createAnvilApi('anvil://app', {
  platform: process.platform,
  onSettingsOpen(handler) {
    settingsOpenHandler = handler
    if (settingsOpenPending) {
      settingsOpenPending = false
      handler()
    }
    return () => { if (settingsOpenHandler === handler) settingsOpenHandler = undefined }
  },
  pickWallpaper: () => ipcRenderer.invoke('desktop:pick-wallpaper'),
  pickProjectFolder: async () => {
    const selected = await ipcRenderer.invoke('desktop:pick-project-folder') as { name: string; path: string } | {
      token: string
      name: string
      entries: Array<{ path: string; type: 'file' | 'directory'; size: number; executable?: boolean }>
    } | null
    if (!selected) return null
    if ('path' in selected) return selected
    return {
      name: selected.name,
      entries: selected.entries.map((entry, index) => ({
        ...entry,
        ...(entry.type === 'file' ? {
          read: (offset: number, length: number): Promise<Uint8Array> => ipcRenderer.invoke(
            'desktop:read-project-file',
            { token: selected.token, index, offset, length }
          )
        } : {})
      })),
      dispose: (): Promise<void> => ipcRenderer.invoke('desktop:release-project-folder', selected.token)
    }
  },
  openPath: (path) => ipcRenderer.invoke('desktop:open-path', path),
  openChatUrl: (value) => ipcRenderer.invoke('desktop:open-chat-url', value),
  openPullRequest: (value) => ipcRenderer.invoke('desktop:open-pr-url', value),
  openLoginUrl: (value) => ipcRenderer.invoke('desktop:open-login-url', value),
  openAnvilUrl: (value) => ipcRenderer.invoke('desktop:open-anvil-url', value),
  browserState: (taskId) => ipcRenderer.invoke('desktop:browser-state', taskId),
  browserLayout: (layout) => ipcRenderer.invoke('desktop:browser-layout', layout),
  browserCapture: (taskId) => ipcRenderer.invoke('desktop:browser-capture', taskId),
  browserViewport: (input) => ipcRenderer.invoke('desktop:browser-viewport', input),
  browserNavigate: (input) => ipcRenderer.invoke('desktop:browser-navigate', input),
  serverTarget: () => ipcRenderer.invoke('desktop:server-target'),
  ports: {
    remote: () => !localServer,
    forward: (input) => ipcRenderer.invoke('desktop:port-forward', input),
    stop: (input) => ipcRenderer.invoke('desktop:port-stop', input),
    openExternal: (input) => ipcRenderer.invoke('desktop:port-open', input)
  },
  setServerTarget: (target) => ipcRenderer.invoke('desktop:set-server-target', target),
  onServerChanged(handler) {
    const listener = (_event: IpcRendererEvent, state: DesktopServerConnectionState): void => handler(state)
    ipcRenderer.on('desktop:server-changed', listener)
    return () => { ipcRenderer.off('desktop:server-changed', listener) }
  },
  machines: {
    list: () => ipcRenderer.invoke('desktop:machines'),
    add: (url) => ipcRenderer.invoke('desktop:add-machine', url),
    remove: (id) => ipcRenderer.invoke('desktop:remove-machine', id),
    onChanged(handler) {
      const listener = (_event: IpcRendererEvent, machines: DesktopMachine[]): void => handler(machines)
      ipcRenderer.on('desktop:machines-changed', listener)
      return () => { ipcRenderer.off('desktop:machines-changed', listener) }
    }
  },
  onBrowserChanged(handler) {
    const listener = (_event: IpcRendererEvent, state: BrowserObservationState): void => handler(state)
    ipcRenderer.on('desktop:browser-changed', listener)
    return () => { ipcRenderer.off('desktop:browser-changed', listener) }
  },
  desktopUpdates: {
    managesServer: () => localServer,
    state: () => ipcRenderer.invoke('desktop:update-state'),
    check: () => ipcRenderer.invoke('desktop:update-check'),
    install: () => ipcRenderer.invoke('desktop:update-install'),
    onChanged(handler) {
      const listener = (_event: IpcRendererEvent, state: DesktopUpdateState): void => handler(state)
      ipcRenderer.on('desktop:update-changed', listener)
      return () => { ipcRenderer.off('desktop:update-changed', listener) }
    }
  }
})

contextBridge.exposeInMainWorld('anvil', api)

export type { AnvilApi } from '@anvil/client-api'
