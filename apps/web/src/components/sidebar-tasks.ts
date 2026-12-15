import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { compareTasksInInboxGroup, taskActivityAt, taskInboxGroup } from '@anvil/protocol/task-review'
import { isSessionTask } from '@anvil/protocol/task-sessions'

export interface SidebarTaskItem {
  task: Task
  project?: Project
  origin?: Task
}

export interface SidebarSessionItem {
  task: Task
  project?: Project
  working: number
  needsYou: number
}

export interface SidebarTasksResult {
  sessions: SidebarSessionItem[]
  needsYou: SidebarTaskItem[]
  working: SidebarTaskItem[]
  done: SidebarTaskItem[]
  archived: SidebarTaskItem[]
}

export function sidebarTasks({ workspaceId, projects, tasks, query, snapshots, taskSeenAt, scope = null }: {
  workspaceId: string | null
  projects: Project[]
  tasks: Task[]
  query: string
  snapshots: ReadonlyMap<string, TaskIssueSnapshot | null>
  taskSeenAt: Record<string, number>
  scope?: string | null
}): SidebarTasksResult {
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const workspaceTasks = tasks.filter((task) => task.workspaceId === workspaceId)
  const taskById = new Map(workspaceTasks.map((task) => [task.id, task]))
  const search = query.trim().toLowerCase()
  const sessionById = new Map<string, SidebarSessionItem>()
  const result: SidebarTasksResult = { sessions: [], needsYou: [], working: [], done: [], archived: [] }
  const groups = { 'needs-you': result.needsYou, working: result.working, done: result.done }

  for (const task of workspaceTasks) {
    if (!isSessionTask(task) || task.settledAt !== undefined) continue
    const project = task.projectId ? projectById.get(task.projectId) : undefined
    sessionById.set(task.id, { task, project, working: 0, needsYou: 0 })
  }

  for (const task of workspaceTasks) {
    const project = task.projectId ? projectById.get(task.projectId) : undefined
    const origin = task.parentTaskId ? taskById.get(task.parentTaskId) : undefined
    const session = isSessionTask(task) && task.settledAt === undefined
    const group = task.settledAt === undefined ? taskInboxGroup(task, taskSeenAt[task.id]) : undefined
    const parentSession = origin ? sessionById.get(origin.id) : undefined
    if (parentSession && !session && group === 'working') parentSession.working += 1
    if (parentSession && !session && group === 'needs-you') parentSession.needsYou += 1

    if (search) {
      const searchable = [
        task.title,
        task.prompt.trim().split('\n')[0],
        task.branchName,
        project?.name,
        origin?.title,
        ...(snapshots.get(task.id)?.children.map((issue) => issue.title) ?? [])
      ]
      if (!searchable.some((text) => text?.toLowerCase().includes(search))) continue
    }
    if (session) {
      result.sessions.push(sessionById.get(task.id)!)
      continue
    }
    if (scope && task.parentTaskId !== scope) continue
    if (group === undefined) result.archived.push({ task, project, origin })
    else groups[group].push({ task, project, origin })
  }

  result.sessions.sort((first, second) => second.task.startedAt - first.task.startedAt)
  for (const group of Object.values(groups)) {
    group.sort((first, second) => compareTasksInInboxGroup(first.task, second.task))
  }
  result.archived.sort((first, second) =>
    (second.task.settledAt! - first.task.settledAt!) || (taskActivityAt(second.task) - taskActivityAt(first.task))
  )

  return result
}
