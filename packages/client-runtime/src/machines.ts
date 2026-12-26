import { createSubscriptions } from './subscriptions'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import type { DesktopMachine } from '@anvil/protocol/desktop-requests'
import type { Project, Task, WorkspaceSnapshot } from '@anvil/protocol/types'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { createHttpClient, createRpcInvoker } from './http-client'

type HttpClient = ReturnType<typeof createHttpClient>

export interface MachinesHost {
  list(): Promise<DesktopMachine[]>
  add(url: string): Promise<DesktopMachine[]>
  remove(id: string): Promise<DesktopMachine[]>
  onChanged(handler: (machines: DesktopMachine[]) => void): () => void
}

export interface RemoteTaskRecord {
  taskId: string
  machineId: string
  workspaceId: string
  projectId?: string
  sourceProjectId?: string
  sourceWorkspaceId?: string
  task: Task
}

const STORAGE_KEY = 'anvil.remote-tasks'
const FORWARDED_CHANNELS = ['task:updated', 'task:event', 'task:deleted', 'task:rewound', 'crew:updated', 'terminals:output', 'terminals:exit', 'ports:changed'] as const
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
  let homeId: string | undefined
  const machineListeners = new Set<(machines: DesktopMachine[]) => void>()

  const save = (): void => {
    try { storage?.setItem(STORAGE_KEY, JSON.stringify([...records.values()])) } catch {}
  }
  const { emit } = subscriptions
  const deleted = new Set<string>()
  const unmatchedProjects = new Set<string>()
  const pendingProjects = new Map<string, Promise<string | undefined>>()
  const home = createRpcInvoker(baseUrl)
  const localize = (record: RemoteTaskRecord, task: Task): Task => {
    record.sourceProjectId = task.projectId
    record.sourceWorkspaceId = task.workspaceId
    const { projectId: _projectId, ...rest } = task
    return {
      ...rest,
      workspaceId: record.workspaceId,
      ...(record.projectId ? { projectId: record.projectId } : {}),
      machineId: record.machineId
    }
  }
  const track = (record: RemoteTaskRecord): Task => {
    records.set(record.taskId, record)
    save()
    return record.task
  }

  const projectKey = (record: RemoteTaskRecord): string => [record.machineId, record.workspaceId, record.sourceProjectId].join('\n')

  const matchHomeProject = async (record: RemoteTaskRecord, remote: HttpClient): Promise<string | undefined> => {
    const key = projectKey(record)
    const sourceId = record.sourceProjectId!
    const snapshot = await home<WorkspaceSnapshot>('workspaces:snapshot', undefined)
    if (snapshot.workspace.id !== record.workspaceId) return undefined
    const originUrl = await remote.invoke<'projects:origin-url', string | null>('projects:origin-url', sourceId)
    const source = originUrl ? undefined
      : (await remote.invoke<'projects:list', Project[]>('projects:list')).find((project) => project.id === sourceId)
    const matches: string[] = []
    for (const project of snapshot.projects) {
      if (!originUrl && project.name !== source?.name) continue
      if (await home<string | null>('projects:origin-url', project.id) === originUrl) matches.push(project.id)
    }
    if (matches.length && (originUrl || matches.length === 1)) return matches[0]
    unmatchedProjects.add(key)
    return undefined
  }

  const mapProject = (record: RemoteTaskRecord): void => {
    if (record.projectId || !record.sourceProjectId) return
    const key = projectKey(record)
    const known = [...records.values()].find((other) => other.projectId && projectKey(other) === key)
    if (known) {
      record.projectId = known.projectId
      record.task = { ...record.task, projectId: known.projectId }
      return
    }
    const remote = clients.get(record.machineId)
    if (!remote || unmatchedProjects.has(key)) return
    let pending = pendingProjects.get(key)
    if (!pending) {
      pending = matchHomeProject(record, remote).catch(() => undefined).finally(() => { pendingProjects.delete(key) })
      pendingProjects.set(key, pending)
    }
    void pending.then((projectId) => {
      if (disposed || !projectId || record.projectId || records.get(record.taskId) !== record || projectKey(record) !== key) return
      record.projectId = projectId
      record.task = { ...record.task, projectId }
      save()
      if (record.machineId !== homeId) emit('task:updated', record.task)
    })
  }

  const update = (machineId: string, task: Task): RemoteTaskRecord | undefined => {
    if (deleted.has(task.id)) return undefined
    let record = records.get(task.id)
    if (!record) {
      const session = task.parentTaskId ? records.get(task.parentTaskId) : undefined
      if (!session || session.machineId !== machineId || !isSessionTask(session.task)) return undefined
      record = { taskId: task.id, machineId, workspaceId: session.workspaceId, task }
      records.set(task.id, record)
    }
    if (record.machineId !== machineId) return undefined
    record.task = localize(record, task)
    mapProject(record)
    return record
  }

  const refresh = async (machineId: string, client: HttpClient): Promise<void> => {
    const children = [...records.values()].filter((record) => record.machineId === machineId && record.task.parentTaskId)
    const tasks = await client.invoke<'tasks:list', Task[]>('tasks:list').catch(() => undefined)
    if (!tasks || clients.get(machineId) !== client) return
    for (const key of unmatchedProjects) if (key.startsWith(`${machineId}\n`)) unmatchedProjects.delete(key)
    for (const task of [...tasks].sort((first, second) => first.startedAt - second.startedAt)) {
      const record = update(machineId, task)
      if (!record) continue
      emit('task:updated', record.task)
      emit('task:rewound', { taskId: task.id })
    }
    const listed = new Set(tasks.map((task) => task.id))
    const workspaces = new Set(tasks.map((task) => task.workspaceId))
    for (const { taskId, sourceWorkspaceId } of children) {
      if (listed.has(taskId) || !sourceWorkspaceId || !workspaces.has(sourceWorkspaceId) || !records.delete(taskId)) continue
      deleted.add(taskId)
      emit('task:deleted', taskId)
    }
    save()
  }

  const receive = (machineId: string, channel: typeof FORWARDED_CHANNELS[number], payload: unknown): void => {
    if (channel === 'task:updated') {
      const record = update(machineId, payload as Task)
      if (!record) return
      save()
      emit(channel, record.task)
    } else if (channel === 'task:deleted') {
      deleted.add(payload as string)
      const record = records.get(payload as string)
      if (!record || record.machineId !== machineId) return
      records.delete(record.taskId)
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
    clients.set(machineId, created)
    existing = created
    return existing
  }

  const routed = (machineId: string | undefined): string | undefined => machineId && machineId !== homeId ? machineId : undefined

  const setMachines = (list: DesktopMachine[]): void => {
    if (disposed) return
    const next = list.filter((machine) => !machine.home)
    homeId = list.find((machine) => machine.home)?.id
    machines = next
    const known = new Set(next.map((machine) => machine.id))
    for (const [id, existing] of clients) {
      if (known.has(id)) continue
      existing.close()
      clients.delete(id)
    }
    for (const record of records.values()) if (known.has(record.machineId)) client(record.machineId)
    for (const listener of machineListeners) listener(next)
  }

  let changed = false
  const unsubscribe = host?.onChanged(list => { changed = true; setMachines(list) })
  void host?.list().then(list => { if (!changed) setMachines(list) }, () => {})

  const machineOf = (input: unknown, channel: string): string | undefined => {
    if (typeof input === 'string') return routed(SESSION_CHANNELS.has(channel) ? sessions.get(input) : records.get(input)?.machineId)
    const sessionId = stringField(input, 'sessionId')
    if (sessionId && channel.startsWith('terminals:')) return routed(sessions.get(sessionId))
    const taskId = stringField(input, 'taskId')
    return taskId ? routed(records.get(taskId)?.machineId) : undefined
  }

  const tasksFor = (workspaceId: string, present: Task[]): Task[] => {
    const ids = new Set(present.map((task) => task.id))
    return [...records.values()]
      .filter((record) => record.workspaceId === workspaceId && !ids.has(record.taskId))
      .map((record) => record.task)
  }

  const withRemoteTasks = (snapshot: WorkspaceSnapshot): WorkspaceSnapshot => {
    for (const record of records.values()) if (record.workspaceId === snapshot.workspace.id) mapProject(record)
    const remote = tasksFor(snapshot.workspace.id, snapshot.tasks)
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
    machines: (): DesktopMachine[] => machines,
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
      return record.machineId === homeId ? value : record.task as unknown as T
    },
    clientFor: (machineId: string): HttpClient => client(machineId),
    taskMachine: (taskId: string): string | undefined => routed(records.get(taskId)?.machineId),
    taskOrigin: (taskId: string): string | undefined => records.get(taskId)?.machineId,
    isLocal: (machineId: string): boolean => machines.some((machine) => machine.id === machineId && machine.local),
    tracks: (taskId: string): boolean => records.has(taskId),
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
    withRemoteTasks,
    tasksFor,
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
      record.task = localize(record, task)
      return track(record)
    },
    close(): void {
      if (disposed) return
      disposed = true
      unsubscribe?.()
      machineListeners.clear()
      subscriptions.clear()
      for (const existing of clients.values()) existing.close()
      clients.clear()
    }
  }
}
