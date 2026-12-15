import { createCaffeineActivity } from './caffeine-activity'
import { hostname } from 'node:os'
import { EventEmitter } from 'node:events'
import { createHandlerRegistry, type HandlerContext } from './handler-registry'
import { createCredentialEncryption } from './credential-encryption'
import { TerminalSessionManager } from './terminal-sessions'
import { WorkspaceAccounts } from './agents/workspace-accounts'
import { registerAccountHandlers } from './handlers/agent-accounts'
import { invalidateWorkspaceModels, closeModelDiscovery, pauseWorkspaceModelDiscovery } from './agents/models'
import { watchWorkspaceAuthChanges } from './agents/workspace-auth-changes'
import { resolveTaskWorkspace, setWorkspaceCredentialEnvironment } from './agents/workspace-execution'
import { WallpaperLibrary } from './wallpapers'
import { join } from 'node:path'
import { AgentProcessManager } from './agents/process-manager'
import { GitDeliveryManager } from './git'
import { registerAgentHandlers } from './handlers/agents'
import { registerAgentCommandHandlers } from './handlers/agent-commands'
import { createAgentUpdates } from './agents/agent-updates'
import { registerAnalyticsHandlers } from './handlers/analytics'
import { registerDesignHandlers } from './handlers/designs'
import { createDesigns } from './design/designs'
import { registerGitHubHandlers } from './handlers/github'
import { GitHubCredentials, type CredentialEncryption } from './github-credentials'
import { githubCliAgentEnvironment, githubCliToken, githubRemoteGit } from './github-cli'
import { setGitIdentityFallback } from './git/command'
import { WorkspaceGitIdentity } from './git-identity'
import { GitHubPRPolling } from './github-pr-polling'
import { detectLandedTasks, LandedTaskDetection, type LandedTask } from './tasks/landed-detection'
import { GitHubClient } from './github-client'
import { registerProjectHandlers } from './handlers/projects'
import { registerReviewHandlers } from './handlers/review'
import { registerTaskHandlers } from './handlers/tasks'
import { resolveTaskMedia, TaskMediaTokens } from './task-media-storage'
import { registerSteeringHandlers } from './handlers/steering'
import { registerWorkspaceHandlers } from './handlers/workspaces'
import { registerConnectionsHandlers, registerSettingsHandlers } from './handlers/settings'
import { ServerAuth } from './server-auth'
import { createProjectMemory } from './memory/project-memory'
import { WorkspaceProjectMemory } from './memory/workspace-project-memory'
import { createTaskMemory } from './memory/task-memory'
import { createTaskCompletion, type TaskCompletion } from './tasks/completion'
import { createTaskChecks } from './tasks/task-checks'
import { taskRiskFlags, type RiskKind } from '@anvil/protocol/task-risk'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import type { Task } from '@anvil/protocol/types'

const AUTO_SHIP_BLOCKERS = new Set<RiskKind>(['secrets', 'migration', 'ci', 'deletion'])
import type { PublishEvent } from './tasks/context'
import { registerTaskEvents } from './tasks/events'
import { registerTaskExecution } from './tasks/task-execution'
import { AgentRunJournal } from './tasks/agent-runs'
import { createDurableResume } from './tasks/durable-resume'
import { Store } from './store'
import type { TailscaleConnection } from './tailscale'
import { TaskBranches } from './tasks/task-branch'
import { createSessionNaming } from './tasks/session-naming'
import type { HeadlessAccessMode } from '@anvil/protocol/types'
import { IssueToolServer } from './issue-tools/server'
import { CrewToolServer } from './orchestration/tools'
import { registerCrewEngine, type CrewEngine } from './orchestration/engine'
import { registerCrewHandlers } from './handlers/crews'
import { DesignToolServer, type DesignToolConnection } from './design-tools/server'
import { PortForwardManager } from './port-forwards'
import { PortToolServer, type PortToolConnection } from './port-tools/server'
import { ProjectToolServer, type ProjectToolConnection } from './project-tools/server'
import { createProjectToolHandler } from './project-tools/actions'
import { registerPortHandlers } from './handlers/ports'
import type { DesignCaptureRequest, DesignPdfRequest, DesignPdfResult, DesignRenderRequest, DesignRenderResult } from '@anvil/protocol/browser-host'
import { BrowserHostClient, type BrowserCapabilityConnection } from './browser-host-client'
import { RemoteBrowserHostTransport } from './remote-browser-host'
import { createServerUpdates, type ServerInstaller } from './server-update'
import { version } from '../package.json'

export interface BrowserCapabilityProvider {
  open(taskId: string, title: string): Promise<BrowserCapabilityConnection>
  render?(taskId: string, request: DesignRenderRequest): Promise<DesignRenderResult>
  capture?(taskId: string, request: DesignCaptureRequest): Promise<DesignRenderResult>
  pdf?(taskId: string, request: DesignPdfRequest): Promise<DesignPdfResult>
  close(): void
}

export interface RuntimeOptions {
  dataDirectory: string
  migrationsDirectory: string
  memoryMigrationsDirectory: string
  encryption?: CredentialEncryption
  openUrl?(url: string): Promise<void>
  rebindHttp?(allowOtherDevices: boolean): Promise<void>
  serverAuth?: ServerAuth
  tailscale?: TailscaleConnection
  headlessAccess?: HeadlessAccessMode
  browserTools?: BrowserCapabilityProvider
  serverInstaller?: ServerInstaller
  reservedPorts?(): number[]
}

/** Owns the domain services independently of Electron and HTTP. */
export function createAnvilRuntime(options: RuntimeOptions) {
  const { dataDirectory } = options
  const ipc = createHandlerRegistry()
  const events = new EventEmitter()
  events.setMaxListeners(0)
  const broadcast = (channel: string, payload: unknown): void => {
    events.emit('event', channel, payload)
  }
  const remoteBrowserTransport = new RemoteBrowserHostTransport((request) => broadcast('browser-host:request', request))
  const remoteBrowserTools = new BrowserHostClient(remoteBrowserTransport)
  ipc.handle('browser-host:register', (input, context) => remoteBrowserTransport.register(context.remoteAddress, input.addresses))
  ipc.handle('browser-host:response', (response, context) => remoteBrowserTransport.receive(response, context.remoteAddress))
  const encryption = options.encryption ?? createCredentialEncryption(join(dataDirectory, 'credentials.key'))
  const store = new Store(join(dataDirectory, 'config.json'), {
    migrationsFolder: options.migrationsDirectory
  })
  const stopTaskResultNotices = store.subscribeTaskResultNotices((change) => {
    broadcast('task-result-notice:changed', change)
  })
  const caffeineActivity = createCaffeineActivity(store)
  ipc.handle('app:machine-name', () => hostname().split('.')[0])
  ipc.handle('app:caffeine', () => caffeineActivity.snapshot())
  const stopCaffeineActivity = caffeineActivity.subscribe((state) => broadcast('app:caffeine', state))
  const serverUpdates = createServerUpdates({
    currentVersion: version,
    installer: options.serverInstaller,
    onChange: (state) => broadcast('app:update-changed', state)
  })
  ipc.handle('app:update-state', () => serverUpdates.state())
  ipc.handle('app:update-check', (input) => serverUpdates.check(input?.force === true))
  ipc.handle('app:update-install', () => serverUpdates.install())
  const terminals = new TerminalSessionManager(store, broadcast)
  ipc.handle('terminals:create', (input) => terminals.createProject(input))
  ipc.handle('terminals:attach', (id) => terminals.attach(id))
  ipc.handle('terminals:dispose', (id) => terminals.dispose(id))
  ipc.on('terminals:write', (input) => terminals.write(input.sessionId, input.data))
  ipc.on('terminals:resize', (input) => terminals.resize(input.sessionId, input.cols, input.rows))
  const issueTools = new IssueToolServer(store, (taskId) => {
    const task = store.getTask(taskId)
    if (task) broadcast('task:updated', task)
  }, { set: (...args) => taskBranches.set(...args) })
  let crewEngine: CrewEngine | undefined
  const crewTools = new CrewToolServer((owner, name, args) => {
    if (!crewEngine) throw new Error('Crews are not ready')
    return crewEngine.callTool(owner, name, args)
  })
  const portForwards: PortForwardManager = new PortForwardManager({
    broadcast,
    tailscale: options.tailscale,
    reservedPorts: (): number[] => [
      ...(options.reservedPorts?.() ?? []),
      ...[issueTools, crewTools, designTools, portTools, projectTools].map((server) => server.port()).filter((port): port is number => port !== undefined)
    ]
  })
  const portTools: PortToolServer = new PortToolServer((taskId, port, label) => portForwards.expose(port, { taskId, createdBy: 'agent', ...(label ? { label } : {}) }))
  const openPortTools = async (taskId: string): Promise<PortToolConnection | undefined> => {
    try {
      return await portTools.open(taskId)
    } catch (error) {
      console.warn('Could not open port tools for the agent turn:', error)
      return undefined
    }
  }
  const portServer = (connection: PortToolConnection | undefined) => connection
    ? [{ name: 'anvil_ports', url: connection.url, headers: connection.headers, required: false }]
    : []
  const projectTools: ProjectToolServer = new ProjectToolServer(createProjectToolHandler({
    store,
    invoke: (channel, input) => ipc.invoke(channel, input),
    initRepository: (path) => gitDelivery.init(path),
    recordSystemEvent: (taskId, text) => taskEvents.recordSystemEvent(taskId, text)
  }))
  const openProjectTools = async (taskId: string): Promise<ProjectToolConnection | undefined> => {
    try {
      return await projectTools.open(taskId)
    } catch (error) {
      console.warn('Could not open project tools for the agent turn:', error)
      return undefined
    }
  }
  const projectServer = (connection: ProjectToolConnection | undefined) => connection
    ? [{ name: 'anvil_projects', url: connection.url, headers: connection.headers, required: false }]
    : []
  const openWorkerTools = async (taskId: string, workerId: string) => {
    const worker = crewEngine?.crews.worker(taskId, workerId)
    if (!worker) throw new Error('Crew worker not found')
    const crewConnection = await crewTools.open({ taskId, workerId, role: worker.role, ...(worker.assignment.duty ? { duty: worker.assignment.duty } : {}) })
    const portConnection = await openPortTools(taskId)
    const projectConnection = await openProjectTools(taskId)
    return {
      mcpServers: [{ name: 'anvil_crew', url: crewConnection.url, headers: crewConnection.headers, required: true }, ...portServer(portConnection), ...projectServer(projectConnection)],
      close: () => {
        crewConnection.close()
        portConnection?.close()
        projectConnection?.close()
      }
    }
  }
  const openTaskTools = async (taskId: string, selection: { issueTracker: boolean; workerId?: string } = { issueTracker: true }) => {
    if (selection.workerId) return openWorkerTools(taskId, selection.workerId)
    const issueConnection = selection.issueTracker ? await issueTools.open(taskId) : undefined
    const designTask = store.getTask(taskId)
    let designConnection: DesignToolConnection | undefined
    try {
      designConnection = designTask?.designId ? await designTools.open(taskId) : undefined
    } catch (error) {
      issueConnection?.close()
      throw error
    }
    if (designTask && !designTask.designId && designs.list(designTask.workspaceId).length) {
      try {
        designConnection = await designTools.open(taskId)
      } catch (error) {
        console.warn('Could not open design tools for the agent turn:', error)
      }
    }
    let browserConnection: BrowserCapabilityConnection | undefined
    const browserTools = options.browserTools ?? remoteBrowserTools
    if (browserTools) {
      const task = store.getTask(taskId)
      try {
        browserConnection = await browserTools.open(taskId, task?.title ?? 'Agent task')
      } catch (error) {
        console.warn('Could not open browser tools for the agent turn:', error)
      }
    }
    const portConnection = await openPortTools(taskId)
    const projectConnection = await openProjectTools(taskId)
    return {
      mcpServers: [
        ...(issueConnection ? [{ name: 'anvil_issue_tracker', url: issueConnection.url, headers: issueConnection.headers, required: true }] : []),
        ...(designConnection ? [{ name: 'anvil_design', url: designConnection.url, headers: designConnection.headers, required: Boolean(designTask?.designId) }] : []),
        ...(browserConnection ? [{ name: 'anvil_browser', url: browserConnection.url, headers: browserConnection.headers, required: false }] : []),
        ...portServer(portConnection),
        ...projectServer(projectConnection)
      ],
      close: async () => {
        issueConnection?.close()
        portConnection?.close()
        projectConnection?.close()
        await designConnection?.close()
        await browserConnection?.close()
      }
    }
  }
  registerPortHandlers(ipc, portForwards, store)
  const releaseTaskPorts = (channel: string, payload: unknown): void => {
    const taskId = channel === 'task:deleted' && typeof payload === 'string'
      ? payload
      : channel === 'task:updated' && payload && typeof payload === 'object' && (payload as Task).settledAt !== undefined ? (payload as Task).id : undefined
    if (!taskId) return
    if (channel === 'task:deleted') {
      portTools.forgetTask(taskId)
      projectTools.forgetTask(taskId)
    }
    void portForwards.stopTask(taskId).catch((error: unknown) => console.warn('Could not stop task port forwards:', error))
  }
  events.on('event', releaseTaskPorts)
  const agentProcesses = new AgentProcessManager(undefined, undefined, undefined,
    (taskId) => resolveTaskWorkspace(store, taskId), openTaskTools,
    (taskId, media) => store.taskMedia.save(taskId, media))
  const worktreeOwners = new Map<string, string>()
  const rememberWorktreeOwners = (): void => {
    for (const task of store.getTasks()) worktreeOwners.set(task.id, task.workspaceId)
  }
  rememberWorktreeOwners()
  const stopRememberingWorktreeOwners = store.subscribeActivity(rememberWorktreeOwners)
  const gitDelivery = new GitDeliveryManager((taskId) => {
    const task = store.getTask(taskId)
    const workspaceId = task?.workspaceId ?? worktreeOwners.get(taskId)
    if (!workspaceId) throw new Error('Task workspace not found')
    worktreeOwners.set(taskId, workspaceId)
    return join(store.getWorkspaceDirectory(workspaceId), 'worktrees')
  }, githubRemoteGit)
  const taskBranches = new TaskBranches({ store, gitDelivery, send: broadcast })
  const projectMemory = new WorkspaceProjectMemory(store, (workspaceId, settings) => createProjectMemory({
    dataDirectory: join(store.getWorkspaceDirectory(workspaceId), 'memory'),
    workspaceId,
    migrationsFolder: options.memoryMigrationsDirectory,
    settings
  }))

  const send: PublishEvent = broadcast
  const context = { store, agentProcesses, gitDelivery, send }
  const journal = new AgentRunJournal(store)
  journal.attach(agentProcesses)
  const taskEvents = registerTaskEvents(context)
  const taskMemory = createTaskMemory(context, projectMemory, (workspaceId) => projectMemory.forWorkspace(workspaceId))
  let autoShip: (task: Task) => void = () => {}
  const taskChecks = createTaskChecks(context, taskEvents.recordSystemEvent, undefined, (task) => autoShip(task))
  const completeTask = createTaskCompletion(context, taskEvents.recordSystemEvent, taskMemory)
  const reportLanded = ({ task, targetBranch, origin }: LandedTask): void => {
    taskEvents.recordSystemEvent(task.id, `${origin ? `origin/${targetBranch}` : targetBranch} already contains ${task.headCommit!.slice(0, 8)}. Task marked as shipped.`)
    send('task:updated', task)
  }
  const finishTask: TaskCompletion = async (info, options) => {
    await completeTask(info, options)
    const task = store.getTask(info.taskId)
    if (task?.status !== 'succeeded' || task.deliveryStatus !== 'reviewable') return
    const landed = await detectLandedTasks(store, gitDelivery, task.workspaceId, [task.id]).catch(() => [])
    for (const item of landed) reportLanded(item)
    if (!landed.length) taskChecks.runIfConfigured(task.id)
  }
  ipc.handle('tasks:run-checks', (taskId: string) => taskChecks.run(taskId))
  const execution = registerTaskExecution({ ...context, recordSystemEvent: taskEvents.recordSystemEvent, journal }, finishTask)
  const crews = registerCrewEngine({ ...context, recordSystemEvent: taskEvents.recordSystemEvent, finishTask, journal })
  crewEngine = crews
  registerCrewHandlers(ipc, crews)

  const wallpaperLibraries = new Map<string, WallpaperLibrary>()
  registerSettingsHandlers(ipc, store, (workspaceId) => {
    let library = wallpaperLibraries.get(workspaceId)
    if (!library) {
      library = new WallpaperLibrary(store.getWorkspaceDirectory(workspaceId))
      wallpaperLibraries.set(workspaceId, library)
    }
    return library
  }, (change) => {
    projectMemory.settingsChanged(change.workspaceId)
    broadcast('settings:changed', change)
  })
  const connections = registerConnectionsHandlers(
    ipc,
    store,
    options.serverAuth ?? new ServerAuth(dataDirectory),
    options.rebindHttp ?? (async () => {}),
    (workspaceId, status) => broadcast('connections:changed', { workspaceId, status }),
    options.tailscale,
    options.headlessAccess
  )
  registerWorkspaceHandlers(ipc, store, broadcast, async (workspaceId, name) => {
    const release = agentProcesses.acquireAccountChange(workspaceId)
    let resumeAccounts: (() => void) | undefined
    let resumeModels: (() => void) | undefined
    try {
      resumeAccounts = await accounts.pauseWorkspace(workspaceId)
      resumeModels = await pauseWorkspaceModelDiscovery(workspaceId)
      await agentProcesses.invalidateWorkspaceClients(workspaceId)
      await projectMemory.closeWorkspace(workspaceId)
      const polling = polls.get(workspaceId)
      polls.delete(workspaceId)
      await polling?.close()
      const workspace = store.renameWorkspace(workspaceId, name)
      wallpaperLibraries.delete(workspaceId)
      invalidateWorkspaceModels(workspaceId)
      return workspace
    } finally {
      resumeModels?.()
      resumeAccounts?.()
      release()
    }
  }, () => terminals.disposeProjects(), (workspaceId, handlerContext) => {
    handlerContext.deferUntilResponse(async () => { await connections.activate(workspaceId) })
  }, async (workspaceId) => {
    const release = agentProcesses.acquireAccountChange(workspaceId)
    let resumeAccounts: (() => void) | undefined
    let resumeModels: (() => void) | undefined
    try {
      resumeAccounts = await accounts.pauseWorkspace(workspaceId)
      resumeModels = await pauseWorkspaceModelDiscovery(workspaceId)
      await agentProcesses.invalidateWorkspaceClients(workspaceId)
      await projectMemory.closeWorkspace(workspaceId)
      const polling = polls.get(workspaceId)
      polls.delete(workspaceId)
      await polling?.close()
      const workspace = store.removeWorkspace(workspaceId)
      wallpaperLibraries.delete(workspaceId)
      invalidateWorkspaceModels(workspaceId)
      return workspace
    } finally {
      resumeModels?.()
      resumeAccounts?.()
      release()
    }
  })
  const agentUpdates = createAgentUpdates({
    onChange: (states) => broadcast('agents:update-changed', states),
    onUpdated: () => {
      for (const workspace of store.getWorkspaces()) {
        invalidateWorkspaceModels(workspace.id)
        broadcast('agents:models:changed', workspace.id)
      }
    }
  })
  registerAgentHandlers(ipc, store, agentUpdates)
  const agentCommands = registerAgentCommandHandlers(ipc, store)
  registerAnalyticsHandlers(ipc, store)
  const designs = createDesigns(store, broadcast)
  const renderer = options.browserTools ?? remoteBrowserTools
  const designTools = new DesignToolServer(store, designs, renderer.render ? (taskId, request) => renderer.render!(taskId, request) : undefined,
    renderer.capture ? (taskId, request) => renderer.capture!(taskId, request) : undefined)
  registerDesignHandlers(ipc, designs, {
    ...(renderer.pdf ? { pdf: (taskId, request) => renderer.pdf!(taskId, request) } : {}),
    startTask: async (input, context) => await ipc.invoke('tasks:start', input, context) as Task
  })
  const accounts = new WorkspaceAccounts(store, {
    acquire: (workspaceId) => agentProcesses.acquireAccountChange(workspaceId),
    busy: (workspaceId) => agentProcesses.isWorkspaceBusy(workspaceId),
    invalidate: async (workspaceId) => {
      await agentProcesses.invalidateWorkspaceClients(workspaceId)
      invalidateWorkspaceModels(workspaceId)
      broadcast('agents:models:changed', workspaceId)
    },
    terminals,
    openBrowser: options.openUrl ?? (async (url) => { broadcast('open-url', url) }),
    changed: (state) => broadcast('accounts:changed', state)
  })
  registerAccountHandlers(ipc, accounts)
  const stopAuthWatcher = watchWorkspaceAuthChanges(store, (workspaceId) => {
    invalidateWorkspaceModels(workspaceId)
    agentCommands.invalidate(workspaceId)
    broadcast('agents:models:changed', workspaceId)
  })
  const closeProjectImports = registerProjectHandlers(ipc, { store, gitDelivery, agentProcesses, send: context.send, stopTask: execution.stopTask,
    deferTaskCleanup: execution.deferTaskCleanup, skipTaskCleanup: execution.skipTaskCleanup, projectMemory, projectsChanged: (workspaceId) => {
    agentCommands.invalidate(workspaceId)
    if (workspaceId === store.getActiveWorkspace().id) broadcast('projects:changed', store.getProjects(workspaceId))
  } })
  const mediaTokens = new TaskMediaTokens()
  registerTaskHandlers(ipc, {
    ...context,
    ...taskEvents,
    ...execution,
    crews,
    mediaTokens,
    promptWithProjectMemory: taskMemory.promptWithProjectMemory
  })
  const sessionNaming = createSessionNaming(context, taskEvents.recordSystemEvent)
  const reviewContext = {
    ...context,
    ...execution,
    recordSystemEvent: taskEvents.recordSystemEvent,
    requireFinishedTask: execution.requireFinishedTask
  }
  registerSteeringHandlers(ipc, { ...context, ...taskEvents, ...execution, crews })
  const review = registerReviewHandlers(ipc, reviewContext)
  autoShip = (task) => {
    const project = store.getProjects(task.workspaceId).find((item) => item.id === task.projectId)
    if (!project?.autoShip || task.checks?.status !== 'passed' || task.checks.headCommit !== task.headCommit) return
    if (task.deliveryStatus !== 'reviewable' || task.settledAt !== undefined) return
    void (async () => {
      const diff = isLocalTask(task)
        ? await gitDelivery.getWorkingTreeDiff(project.path, task.reviewPaths ?? [])
        : task.baseCommit && task.headCommit ? await gitDelivery.getDiff(project.path, task.baseCommit, task.headCommit) : undefined
      if (!diff) return
      const blocking = taskRiskFlags(diff.patch, task.expectedFiles).filter((flag) => AUTO_SHIP_BLOCKERS.has(flag.kind))
      if (blocking.length) {
        taskEvents.recordSystemEvent(task.id, `Not shipped automatically: ${blocking.map((flag) => flag.label.toLowerCase()).join(', ')} need a look first.`)
        return
      }
      taskEvents.recordSystemEvent(task.id, 'Checks passed, shipping automatically.')
      await review.shipTask(task.id)
    })().catch((error: unknown) => {
      taskEvents.recordSystemEvent(task.id, `Automatic ship failed: ${error instanceof Error ? error.message : String(error)}`, 'delivery', 'error')
    })
  }
  review.resumeMergeConflicts()
  const durableResume = createDurableResume({ ...context, journal, crews, execution, recordSystemEvent: taskEvents.recordSystemEvent })
  const resumedWorkspaces = new Set<string>()
  const resumeWorkspaces = (workspaceIds: string[]): void => {
    const pending = workspaceIds.filter((id) => !resumedWorkspaces.has(id))
    for (const id of pending) resumedWorkspaces.add(id)
    if (!pending.length) return
    void durableResume.resumeInterrupted(pending)
      .catch((error: unknown) => console.warn('Could not resume interrupted tasks:', error))
  }
  store.onWorkspaceOpened((workspaceId) => resumeWorkspaces([workspaceId]))
  setImmediate(() => resumeWorkspaces(store.getOpenedWorkspaces().map((workspace) => workspace.id)))
  const credentials = (workspaceId: string): GitHubCredentials => new GitHubCredentials(join(store.getWorkspaceDirectory(workspaceId), 'github-token.enc'), encryption, githubCliToken)
  const githubClient = new GitHubClient()
  const gitIdentity = new WorkspaceGitIdentity({
    workspaces: () => store.getOpenedWorkspaces().map((workspace) => ({
      id: workspace.id,
      directory: store.getWorkspaceDirectory(workspace.id),
      projectPaths: store.getProjects(workspace.id).map((project) => project.path)
    })),
    token: (workspaceId) => credentials(workspaceId).getToken(),
    identity: (token) => githubClient.identity(token)
  })
  setGitIdentityFallback((cwd) => gitIdentity.forPath(cwd))
  const agentGitHubEnvironment = githubCliAgentEnvironment()
  setWorkspaceCredentialEnvironment(() => agentGitHubEnvironment)
  for (const workspace of store.getOpenedWorkspaces()) {
    void gitIdentity.prepareAgentHome(workspace.id, store.getWorkspaceDirectory(workspace.id)).catch(() => {})
  }
  const polls = new Map<string, GitHubPRPolling>()
  const workspacePolling = (workspaceId: string): GitHubPRPolling => {
    let polling = polls.get(workspaceId)
    if (!polling) {
      polling = new GitHubPRPolling({
        getPullRequestsToRefresh: () => store.getPullRequestsToRefresh(workspaceId),
        approveMergedPullRequest: (merge) => store.approveMergedPullRequest(merge, workspaceId)
      }, credentials(workspaceId), githubClient, (task, merge) => {
        taskEvents.recordSystemEvent(task.id, `GitHub merged ${merge.repository}#${merge.number} into ${merge.targetBranch}. Task merged.`)
        send('task:updated', task)
      }, (message) => console.warn(`GitHub PR refresh: ${message}`))
      polls.set(workspaceId, polling)
      polling.start()
    }
    return polling
  }
  const githubPolling = {
    refreshIfStale: (): void => {
      for (const workspace of store.getOpenedWorkspaces()) workspacePolling(workspace.id).refreshIfStale()
    },
    close: async (): Promise<void> => {
      stopPollingUpdates()
      await Promise.all([...polls.values()].map((polling) => polling.close()))
    }
  }
  const landedDetection = new LandedTaskDetection(
    () => store.getOpenedWorkspaces().map((workspace) => workspace.id),
    (workspaceId) => detectLandedTasks(store, gitDelivery, workspaceId),
    reportLanded
  )
  landedDetection.start()
  const stopPollingUpdates = store.subscribeActivity(() => {
    githubPolling.refreshIfStale()
    landedDetection.refreshIfStale()
  })
  githubPolling.refreshIfStale()
  registerGitHubHandlers(ipc, {
    ...reviewContext, credentials, client: githubClient,
    refreshPullRequests: (workspaceId) => { void workspacePolling(workspaceId).refresh() },
    githubCredentialsChanged: (workspaceId) => {
      gitIdentity.invalidate(workspaceId)
      void gitIdentity.prepareAgentHome(workspaceId, store.getWorkspaceDirectory(workspaceId)).catch(() => {})
      void workspacePolling(workspaceId).credentialsChanged()
    }
  })

  let closing: Promise<void> | undefined
  const close = (): Promise<void> => {
    closing ??= (async () => {
      sessionNaming.close()
      designs.close()
      stopCaffeineActivity()
      stopAuthWatcher()
      stopPollingUpdates()
      stopRememberingWorktreeOwners()
      stopTaskResultNotices()
      events.off('event', releaseTaskPorts)
      setGitIdentityFallback(undefined)
      setWorkspaceCredentialEnvironment(undefined)
      const results = await Promise.allSettled([
        closeProjectImports(),
        connections.close(),
        Promise.resolve().then(() => taskChecks.close()),
        Promise.resolve().then(() => terminals.disposeAll()),
        Promise.resolve().then(() => agentProcesses.close()),
        Promise.resolve().then(() => accounts.close()),
        Promise.resolve().then(() => closeModelDiscovery()),
        Promise.resolve().then(() => issueTools.close()),
        Promise.resolve().then(() => crewTools.close()),
        Promise.resolve().then(() => designTools.close()),
        Promise.resolve().then(() => portTools.close()),
        Promise.resolve().then(() => projectTools.close()),
        Promise.resolve().then(() => portForwards.close()),
        Promise.resolve().then(() => options.browserTools?.close()),
        Promise.resolve().then(() => remoteBrowserTools.close()),
        Promise.resolve().then(() => remoteBrowserTransport.close()),
        Promise.resolve().then(() => githubPolling.close()),
        Promise.resolve().then(() => landedDetection.close()),
        Promise.resolve().then(() => projectMemory.close())
      ])
      store.close()
      events.removeAllListeners()
      const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason)
      if (errors.length) throw new AggregateError(errors, 'Could not close Anvil runtime')
    })()
    return closing
  }

  return {
    invoke: (channel: string, input?: unknown, context?: HandlerContext): unknown => {
      if (closing) throw new Error('Anvil runtime is closing')
      return ipc.invoke(channel, input, context)
    },
    channels: ipc.channels,
    designFile: designs.file,
    designAuthorized: designs.authorized,
    designPreview: designs.preview,
    taskMedia: (token: string, taskId: string, mediaId: string) =>
      resolveTaskMedia({ tokens: mediaTokens, storage: store.taskMedia, hasTask: (id) => !!store.getTask(id) }, token, taskId, mediaId),
    portForwards,
    subscribe(channel: string, listener: (payload: unknown) => void): () => void {
      const receive = (name: string, payload: unknown): void => { if (name === channel) listener(payload) }
      events.on('event', receive)
      return () => { events.off('event', receive) }
    },
    subscribeAll(listener: (channel: string, payload: unknown) => void): () => void {
      events.on('event', listener)
      return () => { events.off('event', listener) }
    },
    close,
    initializeConnections: connections.initialize,
    connectionsStatus: connections.status,
    terminals,
    agentProcesses,
    projectMemory
  }
}
