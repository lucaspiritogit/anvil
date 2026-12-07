import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { compareTasksByInboxOrder, taskActivityAt } from '@anvil/protocol/task-review'

export interface SidebarTaskItem {
  task: Task
  project?: Project
}

export interface SidebarTasksResult {
  active: SidebarTaskItem[]
  archived: SidebarTaskItem[]
}

export function sidebarTasks({ workspaceId, projects, tasks, query, snapshots, taskSeenAt }: {
  workspaceId: string | null
  projects: Project[]
  tasks: Task[]
  query: string
  snapshots: ReadonlyMap<string, TaskIssueSnapshot | null>
  taskSeenAt: Record<string, number>
}): SidebarTasksResult {
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const search = query.trim().toLowerCase()
  const active: SidebarTaskItem[] = []
  const archived: SidebarTaskItem[] = []

  for (const task of tasks) {
    if (task.workspaceId !== workspaceId || task.designId) continue
    const project = task.projectId ? projectById.get(task.projectId) : undefined
    if (search) {
      const searchable = [
        task.title,
        task.prompt.trim().split('\n')[0],
        task.branchName,
        project?.name,
        ...(snapshots.get(task.id)?.children.map((issue) => issue.title) ?? [])
      ]
      if (!searchable.some((text) => text?.toLowerCase().includes(search))) continue
    }
    if (task.settledAt === undefined) active.push({ task, project })
    else archived.push({ task, project })
  }

  active.sort((first, second) => compareTasksByInboxOrder(first.task, second.task, taskSeenAt))
  archived.sort((first, second) =>
    (second.task.settledAt! - first.task.settledAt!) || (taskActivityAt(second.task) - taskActivityAt(first.task))
  )

  return { active, archived }
}
