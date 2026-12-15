import type { CrewMessage, CrewSnapshot } from '@anvil/protocol/crews'
import { createHttpClient, createRpcInvoker } from './http-client'
import { createMachineRouter, type MachinesHost } from './machines'
import type { TerminalSnapshot, TerminalOutput, TerminalExit } from '@anvil/protocol/terminal'
import type { TaskImageAttachment, WorkspaceAgentAccount } from '@anvil/protocol/types'
import { type AppReadiness } from '@anvil/protocol/app-lifecycle'
import { createEventLatch } from '@anvil/protocol/event-latch'
import type { IpcArgs, IpcInvokeChannel, IpcRequests } from '@anvil/protocol/ipc-requests'
import type { AgentCommandList } from '@anvil/protocol/agent-commands'
import { DesignPdfUnavailableError, isDesignPdfUnavailable } from '@anvil/protocol/browser-host'
import type { BrowserNavigationRequest, BrowserObservationLayout, BrowserObservationState, BrowserViewportRequest } from '@anvil/protocol/browser-observation'
import type { DesktopMachine, DesktopServerConnectionState } from '@anvil/protocol/desktop-requests'
import type { DesktopUpdateState } from '@anvil/protocol/desktop-updates'
import type { ServerUpdateState } from '@anvil/protocol/server-updates'
import type { ServerTarget } from '@anvil/protocol/server-address'
import type { PortExposeRequest, PortForward, PortForwardGrant } from '@anvil/protocol/ports'
import type { DesktopPortForward } from '@anvil/protocol/desktop-requests'
import type { AgentUpdateState, UpdatableAgentId } from '@anvil/protocol/agent-updates'
import type { Design, DesignActivity, DesignActivityChanged, DesignCanvas, DesignChanged, DesignElementEditResult, DesignFrameContent, DesignFrameEditResult, DesignFrameHtml, DesignFramePatch, DesignHistoryResult, DesignHistoryState, DesignLibrary, DesignPdfExport, DesignSelection } from '@anvil/protocol/design'
import type {
  Workspace,
  WorkspaceSnapshot,
  WorkspacePreferences,
  WorkspaceSettingsChange,
  AgentDefinition,
  AnalyticsRange,
  AgentRateLimitsByAgent,
  AgentRateLimitTarget,
  GitHubCredentialStatus,
  ConnectionsStatus,
  ConnectionsStatusChange,
  PullRequestInfo,
  PullRequestPreview,
  ProviderModelList,
  Project,
  ProjectGitStatus,
  ProjectBranches,
  ProjectFileList,
  ProjectFolderListing,
  Task,
  TaskComment,
  TaskDiff,
  TaskTurnUsage,
  TaskIssueSnapshot,
  TaskEvent,
  TaskEventsRequest,
  TaskEventsPage,
  TaskEventMedia,
  TaskMediaEntry,
  TaskMediaToken,
  TaskMergeAndPushPreview,
  TaskMergeConflictSnapshot,
  TaskMergePreview,
  TaskPushPreview,
  BranchSyncStatus,
  TaskResultNotice,
  TaskResultNoticeChange,
  Settings,
  Wallpaper,
  WallpaperUpload,
  WorkspaceAnalytics
} from '@anvil/protocol/types'

export interface ClientHost {
  platform: string
  onSettingsOpen(handler: () => void): () => void
  pickWallpaper(): Promise<string | null>
  pickProjectFolder?(): Promise<ProjectFolderSelection | null>
  openPath(path: string): Promise<string>
  openChatUrl?(url: string): Promise<void>
  openPullRequest(url: string): Promise<void>
  openLoginUrl(url: string): Promise<void>
  openAnvilUrl(url: string): Promise<void>
  browserState(taskId: string): Promise<BrowserObservationState>
  browserLayout(layout: BrowserObservationLayout): Promise<void>
  browserCapture?(taskId: string): Promise<string | null>
  browserViewport(input: BrowserViewportRequest): Promise<BrowserObservationState>
  browserNavigate?(input: BrowserNavigationRequest): Promise<BrowserObservationState>
  onBrowserChanged(handler: (state: BrowserObservationState) => void): () => void
  serverTarget?(): Promise<DesktopServerConnectionState>
  setServerTarget?(target: ServerTarget): Promise<DesktopServerConnectionState>
  onServerChanged?(handler: (state: DesktopServerConnectionState) => void): () => void
  machines?: MachinesHost
  desktopUpdates?: DesktopUpdatesHost
  ports?: DesktopPortsHost
}

export interface DesktopPortsHost {
  remote(): boolean
  forward(input: DesktopPortForward): Promise<{ localPort: number }>
  stop(input: { port: number; machineId?: string }): Promise<void>
  openExternal(input: DesktopPortForward & { path?: string }): Promise<{ localPort: number }>
}

export interface DesktopUpdatesHost {
  managesServer(): boolean
  state(): Promise<DesktopUpdateState>
  check(): Promise<DesktopUpdateState>
  install(): Promise<void>
  onChanged(handler: (state: DesktopUpdateState) => void): () => void
}

export type ProjectFolderSelection =
  | { name: string; path: string }
  | { name: string; entries: ProjectFolderEntry[]; dispose?: () => Promise<void> }

export interface ProjectFolderEntry {
  path: string
  type: 'file' | 'directory'
  size: number
  executable?: boolean
  read?: (offset: number, length: number) => Promise<Uint8Array>
}

const PROJECT_IMPORT_CHUNK_SIZE = 4 * 1024 * 1024

export function taskMediaUrl(serverUrl: string, token: string, taskId: string, mediaId: string): string {
  return `${serverUrl.replace(/\/+$/, '')}/task-media/${encodeURIComponent(token)}/${encodeURIComponent(taskId)}/${encodeURIComponent(mediaId)}`
}

/** Resolves media references to image URLs, sharing one task-scoped token until it nears expiry. */
export function createTaskMediaUrls(
  serverUrl: string,
  issue: (taskId: string) => Promise<TaskMediaToken>,
  now: () => number = Date.now
): (taskId: string, media: Pick<TaskEventMedia, 'id'>, options?: { failedUrl?: string }) => Promise<string> {
  const tokens = new Map<string, Promise<TaskMediaToken>>()
  return async (taskId, media, options) => {
    let pending = tokens.get(taskId)
    const current = await pending?.catch(() => undefined)
    const stale = !current || current.expiresAt - now() < 60_000 ||
      options?.failedUrl === taskMediaUrl(serverUrl, current.token, taskId, media.id)
    if (stale) {
      if (tokens.get(taskId) === pending) {
        pending = issue(taskId)
        tokens.set(taskId, pending)
      } else pending = tokens.get(taskId)
    }
    return taskMediaUrl(serverUrl, (await pending!).token, taskId, media.id)
  }
}

export function createAnvilApi(url: string, host: ClientHost) {
  const appReadiness = createEventLatch<AppReadiness>()
  const client = createHttpClient(url,
    () => appReadiness.deliver({ ok: true }),
    (message) => appReadiness.deliver({ ok: false, message }),
    () => window.location.reload())
  const router = createMachineRouter(url, host.machines, typeof localStorage === 'undefined' ? undefined : localStorage)
  const SNAPSHOT_CHANNELS = new Set<string>(['workspaces:snapshot', 'workspaces:select', 'workspaces:remove'])
  const invoke = <C extends IpcInvokeChannel, T>(channel: C, ...args: IpcArgs<C>): Promise<T> => {
    const machineId = router.machineOf(args[0], channel)
    if (!machineId) {
      const result = client.invoke<C, T>(channel, ...args)
      if (SNAPSHOT_CHANNELS.has(channel)) return result.then((snapshot) => router.withRemoteTasks(snapshot as WorkspaceSnapshot) as T)
      if (channel === 'terminals:create') {
        const origin = router.taskOrigin((args[0] as { taskId?: string }).taskId ?? '')
        if (origin) return result.then((value) => { router.trackSession((value as { sessionId: string }).sessionId, origin); return value })
        return result
      }
      if (typeof args[0] !== 'string' || !router.tracks(args[0])) return result
      return result.then((value) => {
        if (channel === 'tasks:delete') router.forget(args[0] as string)
        return router.adopt(value)
      })
    }
    return router.clientFor(machineId).invoke<C, T>(channel, ...args).then((result) => {
      if (channel === 'terminals:create') router.trackSession((result as { sessionId: string }).sessionId, machineId)
      if (channel === 'tasks:delete' && typeof args[0] === 'string') router.forget(args[0])
      return router.adopt(result)
    })
  }
  const subscribe = <T>(channel: string, listener: (payload: T) => void): (() => void) => {
    const receive = channel === 'workspaces:selected'
      ? (payload: T) => listener(router.withRemoteTasks(payload as WorkspaceSnapshot) as T)
      : channel === 'task:updated'
        ? (payload: T) => listener(router.adopt(payload))
        : channel === 'task:deleted'
          ? (payload: T) => { if (typeof payload === 'string') router.forget(payload); listener(payload) }
          : listener
    const off = client.subscribe<T>(channel, receive)
    if (!router.isForwarded(channel)) return off
    const offRemote = router.subscribe(channel, (payload) => listener(payload as T))
    return () => { off(); offRemote() }
  }
  subscribe<string>('open-url', (value) => {
    void host.openLoginUrl(value).catch((error) => console.error('Could not open sign-in:', error))
  })
  window.addEventListener('unload', () => { client.close(); router.close() })

  let homeMedia = createTaskMediaUrls(url, (taskId) => invoke('tasks:media-token', taskId))
  const machineMedia = new Map<string, ReturnType<typeof createTaskMediaUrls>>()
  const mediaUrl: ReturnType<typeof createTaskMediaUrls> = (taskId, media, options) => {
    const machineId = router.taskMachine(taskId)
    if (!machineId) return homeMedia(taskId, media, options)
    let urls = machineMedia.get(machineId)
    if (!urls) {
      urls = createTaskMediaUrls(`${url}/machines/${machineId}`, (id) => invoke('tasks:media-token', id))
      machineMedia.set(machineId, urls)
    }
    return urls(taskId, media, options)
  }
  const withMachine = <T extends DesktopPortForward>(input: T, taskId?: string): T => {
    const machineId = taskId ? router.taskMachine(taskId) : undefined
    return machineId ? { ...input, machineId } : input
  }
  host.onServerChanged?.(() => {
    homeMedia = createTaskMediaUrls(url, (taskId) => invoke('tasks:media-token', taskId))
    client.reconnect()
  })

  const importProjectFromDisk = async (
    workspaceId: string,
    onProgress: (done: number, total: number) => void
  ): Promise<Project | null> => {
    if (!host.pickProjectFolder) throw new Error('This client cannot open folders from disk')
    const folder = await host.pickProjectFolder()
    if (!folder) return null
    if ('path' in folder) return invoke('projects:add', { path: folder.path, workspaceId })

    let importId: string | undefined
    try {
      const entries = folder.entries.map(({ path, type, size, executable }) => ({ path, type, size, executable }))
      const total = entries.reduce((size, entry) => size + (entry.type === 'file' ? entry.size : 0), 0)
      const started: { importId: string } = await invoke('projects:import-begin', {
        workspaceId,
        name: folder.name,
        entries
      })
      importId = started.importId
      let uploaded = 0
      onProgress(uploaded, total)

      for (const [index, entry] of folder.entries.entries()) {
        if (entry.type !== 'file') continue
        if (!entry.read) throw new Error(`Cannot read ${entry.path} from the selected folder`)

        for (let offset = 0; offset < entry.size; offset += PROJECT_IMPORT_CHUNK_SIZE) {
          const length = Math.min(PROJECT_IMPORT_CHUNK_SIZE, entry.size - offset)
          const bytes = await entry.read(offset, length)
          if (bytes.length !== length) throw new Error(`Could not read all of ${entry.path}`)
          await client.uploadProjectChunk(importId, index, offset, bytes)
          uploaded += bytes.length
          onProgress(uploaded, total)
        }
      }

      const project: Project = await invoke('projects:import-finish', importId)
      importId = undefined
      return project
    } catch (error) {
      if (importId) await invoke('projects:import-cancel', importId).catch(() => {})
      throw error
    } finally {
      await folder.dispose?.().catch(() => {})
    }
  }

  return {
    /** Drives the platform-dependent half of the keyboard shortcuts. */
    platform: host.platform,
    app: {
      machineName: async (machineId?: string): Promise<string> => {
        if (!machineId) return invoke('app:machine-name')
        const machine = router.machines().find((entry) => entry.id === machineId)
        if (!machine) throw new Error('Unknown machine')
        return createRpcInvoker(`${url}/machines/${machine.id}`)('app:machine-name', undefined)
      },
      onReady: (handler: () => void): (() => void) =>
        appReadiness.subscribe((readiness) => { if (readiness.ok) handler() }),
      onInitFailed: (handler: (message: string) => void): (() => void) =>
        appReadiness.subscribe((readiness) => { if (!readiness.ok) handler(readiness.message) }),
      openRepositoryUrl: host.openAnvilUrl,
      serverUpdates: {
        state: (): Promise<ServerUpdateState> => invoke('app:update-state'),
        check: (force = false): Promise<ServerUpdateState> => invoke('app:update-check', { force }),
        install: (): Promise<ServerUpdateState> => invoke('app:update-install'),
        onChanged: (handler: (state: ServerUpdateState) => void): (() => void) => subscribe('app:update-changed', handler)
      }
    },
    browser: {
      ...(host.openChatUrl ? { openExternal: host.openChatUrl } : {}),
      state: host.browserState,
      layout: host.browserLayout,
      ...(host.browserCapture ? { capture: host.browserCapture } : {}),
      viewport: host.browserViewport,
      ...(host.browserNavigate ? { navigate: (input: BrowserNavigationRequest): Promise<BrowserObservationState> => {
        const machineId = router.taskMachine(input.taskId)
        return host.browserNavigate!(machineId ? { ...input, machineId } : input)
      } } : {}),
      onChanged: host.onBrowserChanged
    },
    ...(host.serverTarget && host.setServerTarget ? { serverConnection: {
      get: host.serverTarget,
      set: host.setServerTarget,
      onChanged: (handler: (state: DesktopServerConnectionState) => void): (() => void) => host.onServerChanged?.(handler) ?? (() => {})
    } } : {}),
    ...(host.machines ? { machines: {
      list: (): DesktopMachine[] => router.machines(),
      add: async (value: string): Promise<DesktopMachine[]> => router.visible(await host.machines!.add(value)),
      remove: async (id: string): Promise<DesktopMachine[]> => router.visible(await host.machines!.remove(id)),
      onChanged: (handler: (machines: DesktopMachine[]) => void): (() => void) => router.onMachinesChanged(handler)
    } } : {}),
    ...(host.desktopUpdates ? { desktopUpdates: host.desktopUpdates } : {}),
    ports: {
      machine: (taskId?: string): string | undefined => taskId ? router.taskMachine(taskId) : undefined,
      remote: (taskId?: string): boolean => {
        const machineId = taskId ? router.taskMachine(taskId) : undefined
        if (machineId) return !router.isLocal(machineId)
        return host.ports ? host.ports.remote() : !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
      },
      list: (taskId?: string): Promise<PortForward[]> => {
        const machineId = taskId ? router.taskMachine(taskId) : undefined
        return machineId ? router.clientFor(machineId).invoke('ports:list') : invoke('ports:list')
      },
      expose: (input: PortExposeRequest): Promise<PortForwardGrant> => invoke('ports:expose', input),
      stop: async (port: number, taskId?: string): Promise<void> => {
        const machineId = taskId ? router.taskMachine(taskId) : undefined
        await (machineId ? router.clientFor(machineId).invoke('ports:stop', { port }) : invoke('ports:stop', { port }))
        await host.ports?.stop({ port, ...(machineId ? { machineId } : {}) }).catch(() => {})
      },
      onChanged: (handler: (ports: PortForward[]) => void, taskId?: string): (() => void) => {
        const machineId = taskId ? router.taskMachine(taskId) : undefined
        return machineId ? router.onPortsChanged(machineId, (payload) => handler(payload as PortForward[])) : subscribe('ports:changed', handler)
      },
      ...(host.ports ? { desktop: {
        forward: (input: DesktopPortForward, taskId?: string) => host.ports!.forward(withMachine(input, taskId)),
        openExternal: (input: DesktopPortForward & { path?: string }, taskId?: string) => host.ports!.openExternal(withMachine(input, taskId))
      } } : {})
    },
    terminals: {
      create: (input: IpcRequests['terminals:create']): Promise<{ sessionId: string }> => invoke('terminals:create', input),
      attach: (sessionId: string): Promise<TerminalSnapshot> => invoke('terminals:attach', sessionId),
      write: (input: IpcRequests['terminals:write']): Promise<void> => invoke('terminals:write', input),
      resize: (input: IpcRequests['terminals:resize']): Promise<void> => invoke('terminals:resize', input),
      dispose: (sessionId: string): Promise<void> => invoke('terminals:dispose', sessionId),
      onOutput: (handler: (output: TerminalOutput) => void): (() => void) => subscribe('terminals:output', handler),
      onExit: (handler: (exit: TerminalExit) => void): (() => void) => subscribe('terminals:exit', handler)
    },
    wallpapers: {
      directory: (workspaceId?: string): Promise<string> => invoke('wallpapers:directory', workspaceId),
      list: (workspaceId?: string): Promise<Wallpaper[]> => invoke('wallpapers:list', workspaceId),
      importImage: async (workspaceId?: string): Promise<Wallpaper | null> => {
        const path: string | null = await host.pickWallpaper()
        return path ? invoke('wallpapers:import', { path, workspaceId }) : null
      },
      upload: (upload: WallpaperUpload, workspaceId?: string): Promise<Wallpaper> => invoke('wallpapers:upload', { ...upload, workspaceId }),
      read: (id: string, workspaceId?: string): Promise<string | null> => invoke('wallpapers:read', workspaceId ? { id, workspaceId } : id)
    },
    settings: {
      onOpenRequested: host.onSettingsOpen,
      onChanged: (handler: (change: WorkspaceSettingsChange) => void): (() => void) => subscribe('settings:changed', handler),
      get: (workspaceId?: string): Promise<Settings> => invoke('settings:get', workspaceId),
      set: (workspaceId: string, patch: Partial<Settings>): Promise<Settings> => invoke('settings:set', { workspaceId, patch })
    },
    connections: {
      status: (workspaceId?: string): Promise<ConnectionsStatus> => invoke('connections:status', workspaceId),
      configure: (input: IpcRequests['connections:configure']): Promise<ConnectionsStatus> => invoke('connections:configure', input),
      onChanged: (handler: (change: ConnectionsStatusChange) => void): (() => void) => subscribe('connections:changed', handler)
    },
    workspaces: {
      list: (): Promise<Workspace[]> => invoke('workspaces:list'),
      snapshot: (): Promise<WorkspaceSnapshot> => invoke('workspaces:snapshot'),
      create: (name: string): Promise<Workspace> => invoke('workspaces:create', name),
      rename: (workspaceId: string, name: string): Promise<Workspace> => invoke('workspaces:rename', { workspaceId, name }),
      remove: (workspaceId: string): Promise<WorkspaceSnapshot> => invoke('workspaces:remove', workspaceId),
      select: (workspaceId: string): Promise<WorkspaceSnapshot> => invoke('workspaces:select', workspaceId),
      getPreferences: (workspaceId: string): Promise<WorkspacePreferences> => invoke('workspaces:preferences:get', workspaceId),
      setPreferences: (workspaceId: string, patch: Partial<WorkspacePreferences>): Promise<WorkspacePreferences> => invoke('workspaces:preferences:set', { workspaceId, patch }),
      onChanged: (handler: (workspaces: Workspace[]) => void): (() => void) => subscribe('workspaces:changed', handler),
      onSelected: (handler: (snapshot: WorkspaceSnapshot) => void): (() => void) => subscribe('workspaces:selected', handler),
      onPreferencesChanged: (handler: (change: { workspaceId: string; preferences: WorkspacePreferences }) => void): (() => void) => subscribe('workspaces:preferences:changed', handler)
    },
    designs: {
      list: (workspaceId: string): Promise<Design[]> => invoke('designs:list', workspaceId),
      create: (workspaceId: string, name: string): Promise<Design> => invoke('designs:create', { workspaceId, name }),
      rename: (workspaceId: string, designId: string, name: string): Promise<Design> => invoke('designs:rename', { workspaceId, designId, name }),
      remove: (workspaceId: string, designId: string): Promise<void> => invoke('designs:delete', { workspaceId, designId }),
      open: async (workspaceId: string, designId: string): Promise<string> => {
        const token: string = await invoke('designs:open', { workspaceId, designId })
        return `${url}/design-files/${token}/${designId}/`
      },
      canvas: (workspaceId: string, designId: string): Promise<DesignCanvas> => invoke('designs:canvas', { workspaceId, designId }),
      addPage: (workspaceId: string, designId: string, name: string): Promise<DesignCanvas> => invoke('designs:addPage', { workspaceId, designId, name }),
      renamePage: (workspaceId: string, designId: string, pageId: string, name: string): Promise<DesignCanvas> => invoke('designs:renamePage', { workspaceId, designId, pageId, name }),
      deletePage: (workspaceId: string, designId: string, pageId: string): Promise<DesignCanvas> => invoke('designs:deletePage', { workspaceId, designId, pageId }),
      viewPage: (workspaceId: string, designId: string, pageId: string): Promise<void> => invoke('designs:viewPage', { workspaceId, designId, pageId }),
      exportBundle: (workspaceId: string, designId: string): Promise<{ filename: string; blob: Blob }> => client.downloadDesignBundle(workspaceId, designId),
      importBundle: (workspaceId: string, file: Blob, name?: string): Promise<Design> => client.uploadDesignBundle(workspaceId, file, name),
      exportPdf: async (workspaceId: string, designId: string, scope: { pageId?: string; frameIds?: string[] } = {}): Promise<{ filename: string; blob: Blob; pages: number }> => {
        let result: DesignPdfExport
        try {
          result = await invoke('designs:exportPdf', { workspaceId, designId, ...scope })
        } catch (error) {
          if (isDesignPdfUnavailable(error)) throw new DesignPdfUnavailableError()
          throw error
        }
        const binary = atob(result.pdf)
        return { filename: result.filename, pages: result.pages, blob: new Blob([Uint8Array.from(binary, (character) => character.charCodeAt(0))], { type: 'application/pdf' }) }
      },
      addReferences: (workspaceId: string, designId: string, images: TaskImageAttachment[], place: boolean): Promise<{ files: string[]; frameIds: string[] }> => invoke('designs:addReferences', { workspaceId, designId, images, place }),
      frameHtml: (workspaceId: string, designId: string, frameId: string): Promise<DesignFrameContent> => invoke('designs:frame', { workspaceId, designId, frameId }),
      editElement: (input: IpcRequests['designs:editElement']): Promise<DesignElementEditResult> => invoke('designs:editElement', input),
      updateFrame: (workspaceId: string, designId: string, frameId: string, patch: DesignFramePatch, coalesce?: boolean): Promise<DesignFrameEditResult> => invoke('designs:updateFrame', { workspaceId, designId, frameId, patch, ...(coalesce ? { coalesce } : {}) }),
      deleteFrame: (workspaceId: string, designId: string, frameId: string): Promise<DesignHistoryState> => invoke('designs:deleteFrame', { workspaceId, designId, frameId }),
      duplicateFrame: (workspaceId: string, designId: string, frameId: string): Promise<DesignFrameEditResult> => invoke('designs:duplicateFrame', { workspaceId, designId, frameId }),
      undo: (workspaceId: string, designId: string): Promise<DesignHistoryResult> => invoke('designs:undo', { workspaceId, designId }),
      redo: (workspaceId: string, designId: string): Promise<DesignHistoryResult> => invoke('designs:redo', { workspaceId, designId }),
      history: (workspaceId: string, designId: string): Promise<DesignHistoryState> => invoke('designs:history', { workspaceId, designId }),
      select: (workspaceId: string, designId: string, selection: DesignSelection[], sent?: boolean): Promise<void> => invoke('designs:select', { workspaceId, designId, selection, ...(sent ? { sent } : {}) }),
      handoff: (input: IpcRequests['designs:handoff']): Promise<Task> => invoke('designs:handoff', input),
      link: (workspaceId: string, designId: string, projectId: string | null): Promise<Design> => invoke('designs:link', { workspaceId, designId, projectId }),
      library: (workspaceId: string, designId: string): Promise<DesignLibrary> => invoke('designs:library', { workspaceId, designId }),
      activity: (workspaceId: string, designId: string): Promise<DesignActivity | null> => invoke('designs:activity', { workspaceId, designId }),
      onFrame: (handler: (frame: DesignFrameHtml) => void): (() => void) => subscribe('design:frame', handler),
      onActivity: (handler: (change: DesignActivityChanged) => void): (() => void) => subscribe('design:activity', handler),
      onChanged: (handler: (change: DesignChanged) => void): (() => void) => subscribe('design:changed', handler)
    },
    github: {
      credentialStatus: (): Promise<GitHubCredentialStatus> => invoke('github:credential-status'),
      setToken: (token: string): Promise<GitHubCredentialStatus> => invoke('github:set-token', token),
      removeToken: (): Promise<GitHubCredentialStatus> => invoke('github:remove-token'),
      preview: (taskId: string): Promise<PullRequestPreview> => invoke('github:pr-preview', taskId),
      openPullRequest: (input: IpcRequests['github:open-pr']): Promise<PullRequestInfo> =>
        invoke('github:open-pr', input),
      draftField: (input: IpcRequests['github:draft-pr-field']): Promise<string> =>
        invoke('github:draft-pr-field', input),
      openUrl: async (url: string): Promise<void> => {
        const validated: string = await invoke('github:open-pr-url', url)
        await host.openPullRequest(validated)
      }
    },
    accounts: {
      status: (input: IpcRequests['accounts:status']): Promise<WorkspaceAgentAccount> => invoke('accounts:status', input),
      rateLimits: <Agent extends keyof AgentRateLimitsByAgent>(input: AgentRateLimitTarget<Agent>): Promise<AgentRateLimitsByAgent[Agent]> => invoke('accounts:rate-limits', input),
      connect: (input: IpcRequests['accounts:connect']): Promise<WorkspaceAgentAccount> => invoke('accounts:connect', input),
      disconnect: (input: IpcRequests['accounts:disconnect']): Promise<WorkspaceAgentAccount> => invoke('accounts:disconnect', input),
      cancel: (input: IpcRequests['accounts:cancel']): Promise<WorkspaceAgentAccount> => invoke('accounts:cancel', input),
      completeCodexCallback: (input: IpcRequests['accounts:codex-callback']): Promise<{ error?: string }> => invoke('accounts:codex-callback', input),
      onChanged: (handler: (state: WorkspaceAgentAccount) => void): (() => void) => subscribe('accounts:changed', handler)
    },
    agents: {
      list: (): Promise<AgentDefinition[]> => invoke('agents:list'),
      models: (agentId: string, workspaceId?: string): Promise<ProviderModelList> =>
        invoke('agents:models', { agentId, workspaceId }),
      versions: (): Promise<Record<string, string | null>> => invoke('agents:versions'),
      commands: (input: IpcRequests['agents:commands']): Promise<AgentCommandList> => invoke('agents:commands', input),
      onModelsChanged: (handler: (workspaceId: string) => void): (() => void) => subscribe('agents:models:changed', handler),
      updates: {
        state: (): Promise<AgentUpdateState[]> => invoke('agents:update-state'),
        check: (force = false): Promise<AgentUpdateState[]> => invoke('agents:update-check', { force }),
        install: (agentId: UpdatableAgentId): Promise<AgentUpdateState[]> => invoke('agents:update-install', { agentId }),
        onChanged: (handler: (states: AgentUpdateState[]) => void): (() => void) => subscribe('agents:update-changed', handler)
      }
    },
    analytics: {
      get: (range: AnalyticsRange): Promise<WorkspaceAnalytics> => invoke('analytics:get', range)
    },
    projects: {
      onChanged: (handler: (projects: Project[]) => void): (() => void) => subscribe('projects:changed', handler),
      list: (): Promise<Project[]> => invoke('projects:list'),
      canPickFromDisk: !!host.pickProjectFolder,
      importFromDisk: importProjectFromDisk,
      browse: (path?: string): Promise<ProjectFolderListing> => invoke('projects:browse', path ? { path } : {}),
      add: (path: string, workspaceId?: string): Promise<Project> => invoke('projects:add', { path, ...(workspaceId ? { workspaceId } : {}) }),
      clone: (url: string, workspaceId?: string): Promise<Project> => invoke('projects:clone', { url, ...(workspaceId ? { workspaceId } : {}) }),
      create: (name: string, workspaceId?: string): Promise<Project> => invoke('projects:create', { name, ...(workspaceId ? { workspaceId } : {}) }),
      update: (input: IpcRequests['projects:update']): Promise<Project | undefined> => invoke('projects:update', input),
      remove: (id: string): Promise<Project[]> => invoke('projects:remove', id),
      reveal: async (projectId: string): Promise<string> => {
        const path: string = await invoke('projects:reveal', projectId)
        return host.openPath(path)
      },
      gitStatus: (id: string): Promise<ProjectGitStatus> =>
        invoke('projects:git-status', id),
      gitInit: (id: string): Promise<ProjectGitStatus> => invoke('projects:git-init', id),
      branches: (id: string): Promise<ProjectBranches> => invoke('projects:branches', id),
      githubOwner: (id: string): Promise<string | null> => invoke('projects:github-owner', id),
      files: (input: IpcRequests['projects:files']): Promise<ProjectFileList> => invoke('projects:files', input),
      checkout: (input: IpcRequests['projects:checkout']): Promise<ProjectBranches> => invoke('projects:checkout', input),
      createBranch: (input: IpcRequests['projects:create-branch']): Promise<ProjectBranches> => invoke('projects:create-branch', input)
    },
    crews: {
      get: (taskId: string): Promise<CrewSnapshot> => invoke('crews:get', taskId),
      message: (input: IpcRequests['crews:message']): Promise<CrewMessage> => invoke('crews:message', input),
      answer: (input: IpcRequests['crews:answer']): Promise<void> => invoke('crews:answer', input),
      choose: (input: IpcRequests['crews:choose']): Promise<void> => invoke('crews:choose', input),
      pick: (input: IpcRequests['crews:pick']): Promise<void> => invoke('crews:pick', input),
      resolve: (input: IpcRequests['crews:resolve']): Promise<void> => invoke('crews:resolve', input),
      fix: (input: IpcRequests['crews:fix']): Promise<void> => invoke('crews:fix', input),
      skills: (): Promise<{ name: string; text: string }[]> => invoke('crews:skills'),
      onUpdated: (handler: (snapshot: CrewSnapshot) => void): (() => void) => subscribe<CrewSnapshot>('crew:updated', handler)
    },
    tasks: {
      list: (): Promise<Task[]> => invoke('tasks:list'),
      issues: (taskId: string): Promise<TaskIssueSnapshot | null> => invoke('tasks:issues', taskId),
      events: (taskId: string): Promise<TaskEvent[]> => invoke('tasks:events', taskId),
      eventsPage: (input: TaskEventsRequest): Promise<TaskEventsPage> => invoke('tasks:events-page', input),
      media: (taskId: string): Promise<TaskMediaEntry[]> => invoke('tasks:media', taskId),
      mediaUrl,
      diff: (taskId: string): Promise<TaskDiff> => invoke('tasks:diff', taskId),
      usageTurns: (taskId: string): Promise<TaskTurnUsage[]> => invoke('tasks:usage-turns', taskId),
      issueDiff: (input: IpcRequests['tasks:issue-diff']): Promise<TaskDiff> => invoke('tasks:issue-diff', input),
      start: (input: IpcRequests['tasks:start']): Promise<Task> => invoke('tasks:start', input),
      startOnMachine: (machineId: string, workspaceId: string, input: IpcRequests['tasks:start']): Promise<Task> =>
        router.start(machineId, input, workspaceId, (channel, value) => client.invoke(channel, ...([value] as IpcArgs<typeof channel>))),
      steer: (input: IpcRequests['tasks:steer']): Promise<void> => invoke('tasks:steer', input),
      removeQueued: (input: IpcRequests['tasks:queue:remove']): Promise<void> => invoke('tasks:queue:remove', input),
      editQueued: (input: IpcRequests['tasks:queue:edit']): Promise<void> => invoke('tasks:queue:edit', input),
      steerQueued: (input: IpcRequests['tasks:queue:steer']): Promise<void> => invoke('tasks:queue:steer', input),
      compact: (taskId: string): Promise<void> => invoke('tasks:compact', taskId),
      cancel: (taskId: string): Promise<boolean> => invoke('tasks:cancel', taskId),
      delete: (taskId: string): Promise<void> => invoke('tasks:delete', taskId),
      settle: (taskId: string): Promise<Task> => invoke('tasks:settle', taskId),
      mergePreview: (taskId: string): Promise<TaskMergePreview> => invoke('tasks:merge-preview', taskId),
      approve: (input: IpcRequests['tasks:approve']): Promise<Task> => invoke('tasks:approve', input),
      mergeAndPushPreview: (taskId: string): Promise<TaskMergeAndPushPreview> => invoke('tasks:merge-and-push-preview', taskId),
      mergeAndPush: (input: IpcRequests['tasks:merge-and-push']): Promise<Task> => invoke('tasks:merge-and-push', input),
      mergeConflict: (input: IpcRequests['tasks:merge-conflict']): Promise<TaskMergeConflictSnapshot> =>
        invoke('tasks:merge-conflict', input),
      saveMergeConflict: (input: IpcRequests['tasks:merge-conflict-save']): Promise<TaskMergeConflictSnapshot> =>
        invoke('tasks:merge-conflict-save', input),
      completeMergeConflict: (input: IpcRequests['tasks:merge-conflict-complete']): Promise<Task> =>
        invoke('tasks:merge-conflict-complete', input),
      fixMergeConflictWithAgent: (input: IpcRequests['tasks:merge-conflict-fix-agent']): Promise<Task> =>
        invoke('tasks:merge-conflict-fix-agent', input),
      abortMergeConflict: (input: IpcRequests['tasks:merge-conflict-abort']): Promise<Task> =>
        invoke('tasks:merge-conflict-abort', input),
      pushPreview: (taskId: string): Promise<TaskPushPreview> => invoke('tasks:push-preview', taskId),
      push: (input: IpcRequests['tasks:push']): Promise<Task> => invoke('tasks:push', input),
      syncStatus: (taskId: string): Promise<BranchSyncStatus> => invoke('tasks:sync-status', taskId),
      pull: (input: IpcRequests['tasks:pull']): Promise<BranchSyncStatus> => invoke('tasks:pull', input),
      commitLocal: (input: IpcRequests['tasks:commit-local']): Promise<Task> => invoke('tasks:commit-local', input),
      ship: (input: IpcRequests['tasks:ship']): Promise<Task> => invoke('tasks:ship', input),
      undoShip: (taskId: string): Promise<Task> => invoke('tasks:undo-ship', taskId),
      runChecks: (taskId: string): Promise<Task> => invoke('tasks:run-checks', taskId),
      draftCommitMessage: (input: IpcRequests['tasks:draft-commit-message']): Promise<string> =>
        invoke('tasks:draft-commit-message', input),
      onEvent: (handler: (event: TaskEvent) => void): (() => void) =>
        subscribe<TaskEvent>('task:event', handler),
      onUpdated: (handler: (task: Task) => void): (() => void) => subscribe<Task>('task:updated', handler),
      onDeleted: (handler: (taskId: string) => void): (() => void) => subscribe<string>('task:deleted', handler)
    },
    taskResultNotices: {
      list: (input: IpcRequests['task-result-notices:list']): Promise<TaskResultNotice[]> =>
        invoke('task-result-notices:list', input),
      markSeen: (input: IpcRequests['task-result-notices:seen']): Promise<TaskResultNotice> =>
        invoke('task-result-notices:seen', input),
      dismiss: (input: IpcRequests['task-result-notices:dismiss']): Promise<TaskResultNotice> =>
        invoke('task-result-notices:dismiss', input),
      onChanged: (handler: (change: TaskResultNoticeChange) => void): (() => void) =>
        subscribe('task-result-notice:changed', handler)
    },
    comments: {
      list: (taskId: string): Promise<TaskComment[]> => invoke('comments:list', taskId),
      add: (input: IpcRequests['comments:add']): Promise<TaskComment[]> => invoke('comments:add', input),
      remove: (input: IpcRequests['comments:remove']): Promise<TaskComment[]> =>
        invoke('comments:remove', input),
      send: (taskId: string): Promise<{ task: Task; comments: TaskComment[] }> =>
        invoke('comments:send', taskId)
    }
  }

}

export type AnvilApi = ReturnType<typeof createAnvilApi>
