import { createSubscriptions } from './subscriptions'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import type { DesktopMachine, TailscaleDiscovery } from '@anvil/protocol/desktop-requests'
import type { Project, Task, Workspace, WorkspaceSnapshot } from '@anvil/protocol/types'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { createHttpClient, createRpcInvoker } from './http-client'

type HttpClient = ReturnType<typeof createHttpClient>

export interface MachinesHost {
  list(): Promise<DesktopMachine[]>
  add(url: string): Promise<DesktopMachine[]>
  remove(id: string): Promise<DesktopMachine[]>
  tailscaleDevices(): Promise<TailscaleDiscovery>
  probeTailscale(dnsName: string): Promise<string | null>
  onChanged(handler: (machines: DesktopMachine[]) => void): () => void
}

export interface RemoteTaskRecord {
  taskId: string
  machineId: string
  workspaceId: string
  projectId?: string
  sourceProjectId?: string
  sourceWorkspaceId?: string
  sourceWorkspaceName?: string
  imported?: boolean
  task: Task
}

export interface RemoteTasks {
  workspaceId: string
  tasks: Task[]
}

const STORAGE_KEY = 'anvil.remote-tasks'
const SAVE_DELAY = 500
const FORWARDED_CHANNELS = ['task:updated', 'task:event', 'task:deleted', 'task:rewound', 'crew:updated', 'terminals:output', 'terminals:exit', 'ports:changed'] as const
const REFRESH_CHANNELS = ['workspaces:selected', 'workspaces:changed'] as const
const SESSION_CHANNELS = new Set(['terminals:attach', 'terminals:dispose'])

function readRecords(storage: Storage | undefined): Map<string, RemoteTaskRecord> {
  try {
    const parsed = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '[]') as RemoteTaskRecord[]
    return new Map(Array.isArray(parsed)
      ? parsed.filter((record) => record && typeof record.taskId === 'string' && typeof record.machineId === 'string').map((record) => [record.taskId, record])
      : [])
  } catch {
    return new Map()
  }
}

function stringField(input: unknown, field: string): string | undefined {
  if (!input || typeof input !== 'object' || !(field in input)) return undefined
  const value = (input as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : undefined
}

export function createMachineRouter(baseUrl: string, host: MachinesHost | undefined, storage: Storage | undefined) {
  const records = readRecords(storage)
  const clients = new Map<string, HttpClient>()
  const sessions = new Map<string, string>()
  const subscriptions = createSubscriptions()
  let disposed = false
  let machines: DesktopMachine[] = []
  let known: Set<string> | undefined
  let homeId: string | undefined
  let homeWorkspaces: Workspace[] | undefined
  let activeHome: string | undefined
  let saving: ReturnType<typeof setTimeout> | undefined
  const machineListeners = new Set<(machines: DesktopMachine[]) => void>()
  const taskListeners = new Set<(remote: RemoteTasks) => void>()
  const { emit } = subscriptions
  const deleted = new Set<string>()
  const homeTasks = new Set<string>()
  const machineWorkspaces = new Map<string, { active: Workspace; others: string[] }>()
  const liveUpdates = new Map<string, Map<string, Task>>()
  const refreshes = new Map<string, number>()
  const matchedProjects = new Map<string, string>()
  const unmatchedProjects = new Set<string>()
  const pendingProjects = new Map<string, Promise<string | undefined>>()
  const homeOrigins = new Map<string, Promise<string | null>>()
  const home = createRpcInvoker(baseUrl)

  const save = (): void => {
    clearTimeout(saving)
    saving = undefined
    const kept = [...records.values()].filter((record) => !record.imported || record.task.settledAt === undefined)
    try { storage?.setItem(STORAGE_KEY, JSON.stringify(kept)) } catch {}
  }
  const saveSoon = (): void => { saving ??= setTimeout(save, SAVE_DELAY) }

  const projectKey = (record: RemoteTaskRecord): string => [record.machineId, record.workspaceId, record.sourceProjectId].join('\n')
  const localize = (record: RemoteTaskRecord, task: Task): Task => {
    record.sourceProjectId = task.projectId
    record.sourceWorkspaceId = task.workspaceId
    if (record.projectId && record.sourceProjectId) matchedProjects.set(projectKey(record), record.projectId)
    const { projectId: _projectId, ...rest } = task
    return {
      ...rest,
      workspaceId: record.workspaceId,
      ...(record.projectId ? { projectId: record.projectId } : {}),
      machineId: record.machineId
    }
  }
  const setProject = (record: RemoteTaskRecord, projectId: string | undefined): void => {
    const { projectId: _projectId, ...task } = record.task
    if (projectId) record.projectId = projectId
    else delete record.projectId
    record.task = { ...task, ...(projectId ? { projectId } : {}) }
  }

  const place = (record: RemoteTaskRecord): void => {
    if (!homeWorkspaces || !activeHome) return
    if (!record.imported && homeWorkspaces.some((workspace) => workspace.id === record.workspaceId)) return
    record.imported = true
    const named = homeWorkspaces.find((workspace) => workspace.name === record.sourceWorkspaceName)
    const workspaceId = named?.id ?? activeHome
    if (workspaceId === record.workspaceId) return
    record.workspaceId = workspaceId
    record.task = { ...record.task, workspaceId }
    setProject(record, undefined)
  }

  const tasksFor = (workspaceId: string, present: Task[]): Task[] => {
    const ids = new Set(present.map((task) => task.id))
    return [...records.values()]
      .filter((record) => record.workspaceId === workspaceId && !ids.has(record.taskId) && (!known || known.has(record.machineId)))
      .map((record) => record.task)
  }
  const publishTasks = (): void => {
    if (!activeHome) return
    const remote = { workspaceId: activeHome, tasks: tasksFor(activeHome, []) }
    for (const listener of taskListeners) listener(remote)
  }

  for (const record of records.values()) if (record.projectId && record.sourceProjectId) matchedProjects.set(projectKey(record), record.projectId)

  const homeOrigin = (projectId: string): Promise<string | null> => {
    let origin = homeOrigins.get(projectId)
    if (!origin) {
      origin = home<string | null>('projects:origin-url', projectId)
      homeOrigins.set(projectId, origin)
      origin.catch(() => homeOrigins.delete(projectId))
    }
    return origin
  }

  const matchHomeProject = async (record: RemoteTaskRecord, remote: HttpClient): Promise<string | undefined> => {
    const key = projectKey(record)
    const { workspaceId } = record
    const sourceId = record.sourceProjectId!
    const snapshot = await home<WorkspaceSnapshot>('workspaces:snapshot', undefined)
    if (snapshot.workspace.id !== workspaceId) return undefined
    const originUrl = await remote.invoke<'projects:origin-url', string | null>('projects:origin-url', sourceId)
    const source = originUrl ? undefined
      : (await remote.invoke<'projects:list', Project[]>('projects:list')).find((project) => project.id === sourceId)
    const matches: string[] = []
    for (const project of snapshot.projects) {
      if (!originUrl && project.name !== source?.name) continue
      if (await homeOrigin(project.id) === originUrl) matches.push(project.id)
    }
    if (matches.length && (originUrl || matches.length === 1)) return matches[0]
    unmatchedProjects.add(key)
    return undefined
  }

  const mapProject = (record: RemoteTaskRecord): void => {
    if (record.projectId || !record.sourceProjectId) return
    if (activeHome && record.workspaceId !== activeHome) return
    const key = projectKey(record)
    const match = matchedProjects.get(key)
    if (match) {
      setProject(record, match)
      return
    }
    const remote = clients.get(record.machineId)
    if (!remote || unmatchedProjects.has(key) || pendingProjects.has(key)) return
    pendingProjects.set(key, matchHomeProject(record, remote).catch(() => { unmatchedProjects.add(key); return undefined }).finally(() => { pendingProjects.delete(key) }))
    void pendingProjects.get(key)!.then((projectId) => {
      if (disposed || !projectId) return
      matchedProjects.set(key, projectId)
      let changed = false
      for (const other of records.values()) {
        if (other.projectId || projectKey(other) !== key) continue
        setProject(other, projectId)
        changed = true
      }
      if (!changed) return
      save()
      publishTasks()
    })
  }
  const mapProjects = (): void => { for (const record of records.values()) mapProject(record) }

  const update = (machineId: string, task: Task): RemoteTaskRecord | undefined => {
    if (deleted.has(task.id) || homeTasks.has(task.id)) return undefined
    let record = records.get(task.id)
    if (record && record.machineId !== machineId) return undefined
    const source = machineWorkspaces.get(machineId)?.active
    if (!record) {
      const session = task.parentTaskId ? records.get(task.parentTaskId) : undefined
      const pinned = session && !session.imported && session.machineId === machineId && isSessionTask(session.task) ? session : undefined
      if (!pinned && source?.id !== task.workspaceId) return undefined
      record = { taskId: task.id, machineId, workspaceId: pinned?.workspaceId ?? '', ...(pinned ? {} : { imported: true }), task }
      records.set(task.id, record)
    }
    if (source?.id === task.workspaceId) record.sourceWorkspaceName = source.name
    record.task = localize(record, task)
    place(record)
    mapProject(record)
    return record
  }

  const refresh = async (machineId: string, client: HttpClient): Promise<void> => {
    const run = (refreshes.get(machineId) ?? 0) + 1
    refreshes.set(machineId, run)
    const before = [...records.values()].filter((record) => record.machineId === machineId)
    const shown = new Map(before.map((record) => [record.taskId, JSON.stringify(record.task)]))
    const live = new Map<string, Task>()
    liveUpdates.set(machineId, live)
    const snapshot = await client.invoke<'workspaces:snapshot', WorkspaceSnapshot>('workspaces:snapshot').catch(() => undefined)
    if (liveUpdates.get(machineId) === live) liveUpdates.delete(machineId)
    if (!snapshot || clients.get(machineId) !== client || refreshes.get(machineId) !== run) return
    const { tasks, workspace } = snapshot
    machineWorkspaces.set(machineId, {
      active: workspace,
      others: snapshot.workspaces.filter((other) => other.id !== workspace.id).map((other) => other.name)
    })
    for (const key of unmatchedProjects) if (key.startsWith(`${machineId}\n`)) unmatchedProjects.delete(key)
    for (const task of [...tasks].sort((first, second) => first.startedAt - second.startedAt)) update(machineId, live.get(task.id) ?? task)
    for (const task of live.values()) update(machineId, task)
    const listed = new Set(tasks.map((task) => task.id))
    for (const { taskId, sourceWorkspaceId, imported } of before) {
      if (listed.has(taskId) || live.has(taskId)) continue
      if (sourceWorkspaceId === workspace.id) {
        if (!records.delete(taskId)) continue
        deleted.add(taskId)
        emit('task:deleted', taskId)
      } else if (imported) records.delete(taskId)
    }
    save()
    publishTasks()
    for (const { taskId } of before) {
      const record = records.get(taskId)
      if (!record) continue
      if (shown.get(taskId) !== JSON.stringify(record.task)) emit('task:updated', record.task)
      emit('task:rewound', { taskId })
    }
    publishMachines()
  }

  const receive = (machineId: string, channel: typeof FORWARDED_CHANNELS[number], payload: unknown): void => {
    if (channel === 'task:updated') {
      const task = payload as Task
      liveUpdates.get(machineId)?.set(task.id, task)
      const record = update(machineId, task)
      if (!record) return
      saveSoon()
      emit(channel, record.task)
    } else if (channel === 'task:deleted') {
      const taskId = payload as string
      liveUpdates.get(machineId)?.delete(taskId)
      deleted.add(taskId)
      if (records.get(taskId)?.machineId !== machineId) return
      records.delete(taskId)
      save()
      emit(channel, payload)
    } else if (channel === 'ports:changed') {
      emit(`ports:changed@${machineId}`, payload)
    } else if (channel === 'terminals:output' || channel === 'terminals:exit') {
      const sessionId = stringField(payload, 'sessionId')
      if (sessionId && sessions.get(sessionId) === machineId) emit(channel, payload)
    } else {
      const taskId = stringField(payload, 'taskId')
      if (taskId && records.get(taskId)?.machineId === machineId) emit(channel, payload)
    }
  }

  const client = (machineId: string): HttpClient => {
    let existing = clients.get(machineId)
    if (existing) return existing
    const created = createHttpClient(`${baseUrl}/machines/${machineId}`, () => { void refresh(machineId, created) }, () => {})
    for (const channel of FORWARDED_CHANNELS) created.subscribe(channel, (payload) => receive(machineId, channel, payload))
    for (const channel of REFRESH_CHANNELS) created.subscribe(channel, () => { void refresh(machineId, created) })
    clients.set(machineId, created)
    existing = created
    return existing
  }

  const routed = (machineId: string | undefined): string | undefined => machineId && machineId !== homeId ? machineId : undefined

  const listMachines = (): DesktopMachine[] => machines.map((machine) => {
    const workspaces = machineWorkspaces.get(machine.id)
    return workspaces ? { ...machine, workspace: workspaces.active.name, otherWorkspaces: workspaces.others } : machine
  })
  const publishMachines = (): void => { for (const listener of machineListeners) listener(listMachines()) }

  const setMachines = (list: DesktopMachine[]): void => {
    if (disposed) return
    machines = list.filter((machine) => !machine.home)
    homeId = list.find((machine) => machine.home)?.id
    known = new Set(machines.map((machine) => machine.id))
    for (const [id, existing] of clients) {
      if (known.has(id)) continue
      existing.close()
      clients.delete(id)
      machineWorkspaces.delete(id)
    }
    for (const record of [...records.values()]) {
      if (record.machineId === homeId || (record.imported && !known.has(record.machineId))) records.delete(record.taskId)
    }
    save()
    for (const id of known) client(id)
    publishMachines()
    publishTasks()
  }

  let changed = false
  const unsubscribe = host?.onChanged(list => { changed = true; setMachines(list) })
  const ready = Promise.resolve(host?.list().then(list => { if (!changed) setMachines(list) }, () => {}))

  const machineOf = (input: unknown, channel: string): string | undefined => {
    if (typeof input === 'string') return routed(SESSION_CHANNELS.has(channel) ? sessions.get(input) : records.get(input)?.machineId)
    const sessionId = stringField(input, 'sessionId')
    if (sessionId && channel.startsWith('terminals:')) return routed(sessions.get(sessionId))
    const taskId = stringField(input, 'taskId')
    return taskId ? routed(records.get(taskId)?.machineId) : undefined
  }

  const claim = (taskId: string): void => {
    homeTasks.add(taskId)
    if (records.delete(taskId)) saveSoon()
  }

  const setHomeWorkspaces = (workspaces: Workspace[]): void => {
    homeWorkspaces = workspaces
    for (const record of records.values()) place(record)
  }

  const dropMissingProjects = (projects: Project[]): void => {
    const present = new Set(projects.map((project) => project.id))
    for (const record of records.values()) {
      if (record.workspaceId !== activeHome || !record.projectId || present.has(record.projectId)) continue
      matchedProjects.delete(projectKey(record))
      setProject(record, undefined)
    }
  }

  const withRemoteTasks = (snapshot: WorkspaceSnapshot): WorkspaceSnapshot => {
    activeHome = snapshot.workspace.id
    for (const task of snapshot.tasks) claim(task.id)
    setHomeWorkspaces(snapshot.workspaces)
    dropMissingProjects(snapshot.projects)
    mapProjects()
    saveSoon()
    const remote = tasksFor(activeHome, snapshot.tasks)
    return remote.length ? { ...snapshot, tasks: [...snapshot.tasks, ...remote] } : snapshot
  }

  const resolveProject = async (remote: HttpClient, local: Project | undefined, originUrl: string | null): Promise<string> => {
    const projects = await remote.invoke<'projects:list', Project[]>('projects:list')
    if (originUrl) {
      for (const project of projects) {
        const url = await remote.invoke<'projects:origin-url', string | null>('projects:origin-url', project.id).catch(() => null)
        if (url === originUrl) return project.id
      }
      const cloned = await remote.invoke<'projects:clone', Project>('projects:clone', { url: originUrl })
      return cloned.id
    }
    const named = local ? projects.find((project) => project.name === local.name) : undefined
    if (named) return named.id
    throw new Error(`${local?.name ?? 'This project'} is not on that machine and has no Git remote to clone from.`)
  }

  return {
    ready: (): Promise<void> => ready,
    machines: listMachines,
    visible: (list: DesktopMachine[]): DesktopMachine[] => list.filter((machine) => !machine.home),
    onMachinesChanged(handler: (machines: DesktopMachine[]) => void): () => void {
      machineListeners.add(handler)
      return () => { machineListeners.delete(handler) }
    },
    machineOf,
    adopt<T>(value: T): T {
      const id = stringField(value, 'id')
      const record = id ? records.get(id) : undefined
      if (!record || stringField(value, 'workspaceId') === undefined) return value
      record.task = localize(record, value as unknown as Task)
      mapProject(record)
      save()
      return record.task as unknown as T
    },
    clientFor: (machineId: string): HttpClient => client(machineId),
    taskMachine: (taskId: string): string | undefined => routed(records.get(taskId)?.machineId),
    onPortsChanged(machineId: string, listener: (payload: unknown) => void): () => void {
      client(machineId)
      return subscriptions.subscribe(`ports:changed@${machineId}`, listener)
    },
    trackSession(sessionId: string, machineId: string): void {
      sessions.set(sessionId, machineId)
    },
    forget(taskId: string): void {
      deleted.add(taskId)
      if (records.delete(taskId)) save()
    },
    claim,
    withRemoteTasks,
    tasksFor,
    onTasksChanged(handler: (remote: RemoteTasks) => void): () => void {
      taskListeners.add(handler)
      return () => { taskListeners.delete(handler) }
    },
    homeWorkspacesChanged(workspaces: Workspace[]): void {
      setHomeWorkspaces(workspaces)
      mapProjects()
      saveSoon()
      publishTasks()
    },
    homeProjectsChanged(projects: Project[]): void {
      unmatchedProjects.clear()
      homeOrigins.clear()
      dropMissingProjects(projects)
      mapProjects()
      publishTasks()
    },
    isForwarded: (channel: string): boolean => (FORWARDED_CHANNELS as readonly string[]).includes(channel),
    subscribe: subscriptions.subscribe,
    async start(
      machineId: string,
      input: IpcRequests['tasks:start'],
      workspaceId: string,
      local: (channel: 'projects:origin-url' | 'projects:list', input?: string) => Promise<unknown>
    ): Promise<Task> {
      const remote = client(machineId)
      const { workspaceId: _workspaceId, projectId: localProjectId, ...rest } = input
      let projectId: string | undefined
      if (localProjectId) {
        const projects = await local('projects:list') as Project[]
        const project = projects.find((item) => item.id === localProjectId)
        const originUrl = await local('projects:origin-url', localProjectId).catch(() => null) as string | null
        projectId = await resolveProject(remote, project, originUrl)
      }
      const task = await remote.invoke<'tasks:start', Task>('tasks:start', { ...rest, ...(projectId ? { projectId } : {}) })
      const record: RemoteTaskRecord = { taskId: task.id, machineId, workspaceId, ...(localProjectId ? { projectId: localProjectId } : {}), task }
      if (homeTasks.has(task.id)) return task
      record.task = localize(record, task)
      records.set(record.taskId, record)
      save()
      return record.task
    },
    close(): void {
      if (disposed) return
      disposed = true
      if (saving) save()
      unsubscribe?.()
      machineListeners.clear()
      taskListeners.clear()
      subscriptions.clear()
      for (const existing of clients.values()) existing.close()
      clients.clear()
    }
  }
}
