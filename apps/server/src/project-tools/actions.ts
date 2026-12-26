import { randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { Project, Task } from '@anvil/protocol/types'
import { isSessionTask, MAX_OPEN_SESSION_QUESTIONS, MAX_SESSION_QUESTIONS, openSessionQuestions } from '@anvil/protocol/task-sessions'
import { appendSessionQuote, delegationPrompt, latestUserMessage } from '../tasks/session-context'
import type { MarkShippedResult } from '../tasks/landed-detection'
import type { Store } from '../store'
import type { FactoryChoice, ProjectSource, ProjectToolHandler } from './server'

export const TASKS_PER_TASK = 10

export interface ProjectToolDependencies {
  store: Pick<Store, 'readConversation' | 'getTask' | 'getTasks' | 'getProjects' | 'getActiveWorkspace' | 'updateTask' | 'getTaskReport' | 'getConversationState'>
  invoke(channel: string, input: unknown): unknown
  initRepository(path: string): Promise<unknown>
  steerWorker(sessionId: string, childId: string, message: string): Promise<void>
  markShipped(taskId: string, commit?: string): Promise<MarkShippedResult>
  onSessionChanged?(task: Task): void
  recordSystemEvent(taskId: string, text: string): void
}

const summary = (project: Project) => ({ id: project.id, name: project.name, path: project.path })

async function missing(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isDirectory()) throw new Error(`${path} is a file, not a folder`)
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

export function createProjectToolHandler(deps: ProjectToolDependencies): ProjectToolHandler {
  const started = new Map<string, number>()

  const caller = (taskId: string): Task => {
    const task = deps.store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    return task
  }

  const addProject = async (task: Task, source: ProjectSource): Promise<Project> => {
    const workspaceId = task.workspaceId
    if (source.kind === 'new') return await deps.invoke('projects:create', { name: source.name, workspaceId }) as Project
    if (source.kind === 'clone') return await deps.invoke('projects:clone', { url: source.url, workspaceId }) as Project
    if (!isAbsolute(source.path)) throw new Error('path must be an absolute folder')
    const existing = deps.store.getProjects(workspaceId).find((project) => project.path === source.path)
    if (existing) return existing
    if (await missing(source.path)) {
      await mkdir(source.path, { recursive: true })
      await deps.initRepository(source.path)
    }
    return await deps.invoke('projects:add', { path: source.path, workspaceId }) as Project
  }

  const startTask = async (task: Task, project: Project, prompt: string, choice: FactoryChoice, title?: string): Promise<Task> => {
    const routing = deps.store.getConversationState(task.id).routing
    const selection = routing?.factoryId ? { factoryId: routing.factoryId }
      : isSessionTask(task) && choice.factoryId ? { factoryId: choice.factoryId, routingReason: choice.routingReason }
        : {}
    const count = started.get(task.id) ?? 0
    if (isSessionTask(task)) {
      const inFlight = deps.store.getTasks(task.workspaceId).filter((candidate) => candidate.parentTaskId === task.id &&
        candidate.settledAt === undefined && (candidate.status === 'running' || candidate.status === 'pending')).length
      if (inFlight >= TASKS_PER_TASK) throw new Error(`This session already has ${TASKS_PER_TASK} tasks in flight; wait for one to finish`)
    } else if (count >= TASKS_PER_TASK) {
      throw new Error(`This task already started ${TASKS_PER_TASK} tasks; ask the user to start more`)
    }
    if (deps.store.getActiveWorkspace().id !== task.workspaceId) {
      throw new Error('The user switched Anvil to another workspace; ask them to switch back to start the task')
    }
    started.set(task.id, count + 1)
    try {
      const created = await deps.invoke('tasks:start', {
        workspaceId: task.workspaceId, projectId: project.id, agentId: task.agentId, parentTaskId: task.id,
        prompt: isSessionTask(task) ? delegationPrompt(latestUserMessage(deps.store, task), prompt) : prompt,
        ...(isSessionTask(task) && title ? { runTitle: title } : {}),
        ...(isSessionTask(task) && choice.dependsOn?.length ? { dependsOn: choice.dependsOn } : {}),
        ...(isSessionTask(task) && choice.expectedFiles?.length ? { expectedFiles: choice.expectedFiles } : {}),
        ...selection,
        ...(task.model ? { model: task.model } : {}),
        ...(task.reasoningEffort ? { reasoningEffort: task.reasoningEffort } : {})
      }) as Task
      deps.recordSystemEvent(task.id, `${created.factoryRun?.dependsOn?.length ? 'Queued' : 'Started'} task "${created.title}" in ${project.name}`)
      deps.recordSystemEvent(created.id, `Started by task "${task.title}"`)
      return created
    } catch (error) {
      started.set(task.id, count)
      throw error
    }
  }

  return async (taskId, call) => {
    const task = caller(taskId)
    if (call.name === 'anvil_list_projects') return { projects: deps.store.getProjects(task.workspaceId).map(summary) }
    if (call.name === 'anvil_write_notes') {
      if (!isSessionTask(task)) throw new Error('Only sessions keep notes')
      const sessionNotes = appendSessionQuote(task, call.notes, latestUserMessage(deps.store, task))
      const updated = deps.store.updateTask(task.id, { sessionNotes })
      if (updated) deps.onSessionChanged?.(updated)
      return { ok: true, characters: sessionNotes.length }
    }
    if (call.name === 'anvil_get_task_report') {
      const child = deps.store.getTask(call.taskId)
      if (!isSessionTask(task) || child?.parentTaskId !== task.id) throw new Error('Task not found among the tasks this session started')
      return { report: deps.store.getTaskReport(child.id) ?? `Task ${child.id} is still running.` }
    }
    if (call.name === 'anvil_mark_task_shipped') {
      const child = deps.store.getTask(call.taskId)
      if (!isSessionTask(task) || child?.parentTaskId !== task.id || child.workspaceId !== task.workspaceId) {
        throw new Error('Task not found among the tasks this session started on this machine')
      }
      const result = await deps.markShipped(child.id, call.landedCommit)
      if (result.status === 'already_shipped') return { status: result.status, title: child.title }
      const { targetBranch, origin, landedCommit } = result.landed
      return { status: result.status, title: child.title, branch: targetBranch, commit: landedCommit ?? child.headCommit, pushed: origin }
    }
    if (call.name === 'anvil_ask_user') {
      if (!isSessionTask(task)) throw new Error('Only sessions can ask the user this way')
      const { name: _, ...question } = call
      if (question.taskId && deps.store.getTask(question.taskId)?.parentTaskId !== task.id) throw new Error('Task not found among the tasks this session started')
      const open = openSessionQuestions(task)
      if (open.some((entry) => entry.title === question.title)) throw new Error('This question is already waiting for the user')
      if (open.length >= MAX_OPEN_SESSION_QUESTIONS) throw new Error(`${MAX_OPEN_SESSION_QUESTIONS} questions are already waiting for the user`)
      const closed = (task.sessionQuestions ?? []).filter((entry) => entry.closedAt !== undefined).slice(open.length + 1 - MAX_SESSION_QUESTIONS)
      const updated = deps.store.updateTask(task.id, { sessionQuestions: [...closed, ...open, { id: randomUUID(), askedAt: Date.now(), ...question }] })
      if (updated) deps.onSessionChanged?.(updated)
      return { status: 'waiting_for_user', next: 'End your turn. The answer arrives as a user message.' }
    }
    if (task.factoryRun) throw Error('Factory workers cannot create projects or delegate tasks')
    if (isSessionTask(task) && deps.store.getConversationState(task.id).routing?.sessionMode === 'chat') {
      throw Error('Chat mode cannot create projects or start tasks')
    }
    if (call.name === 'anvil_steer_task') {
      const child = deps.store.getTask(call.taskId)
      if (!isSessionTask(task) || child?.parentTaskId !== task.id || child.workspaceId !== task.workspaceId) {
        throw Error('Task not found among the tasks this session started')
      }
      if (child.factoryRun?.waitingFor) throw Error('Only the user can answer this gate on the run card')
      if (child.status !== 'running' || child.settledAt !== undefined) throw Error('Task is no longer running')
      const correction = latestUserMessage(deps.store, task)
      if (!correction?.trim()) throw Error('A user message is required to steer a task')
      await deps.steerWorker(task.id, child.id, correction)
      return { delivered: true, title: child.title, stage: child.factoryRun?.stage }
    }
    if (call.name === 'anvil_start_task') {
      const project = deps.store.getProjects(task.workspaceId).find((entry) => entry.id === call.projectId)
      if (!project) throw new Error('Project not found; call anvil_list_projects for the ids')
      const created = await startTask(task, project, call.prompt, call, call.title)
      return { task: { id: created.id, title: created.title, project: project.name } }
    }
    const project = await addProject(task, call.source)
    deps.recordSystemEvent(task.id, `Added project ${project.name} at ${project.path}`)
    if (!call.prompt) return { project: summary(project) }
    try {
      const created = await startTask(task, project, call.prompt, call)
      return { project: summary(project), task: { id: created.id, title: created.title } }
    } catch (error) {
      return { project: summary(project), taskError: error instanceof Error ? error.message : String(error) }
    }
  }
}
