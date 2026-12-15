import type { Task } from '@anvil/protocol/types'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { taskName } from '../task-name'

export type TaskBreadcrumbTail =
  | { kind: 'session'; id: string; title: string }
  | { kind: 'standalone' }
  | { kind: 'none' }

export interface TaskBreadcrumb {
  project: string
  tail: TaskBreadcrumbTail
}

export function taskBreadcrumb(task: Task, tasks: readonly Task[], projectName: string): TaskBreadcrumb {
  if (isSessionTask(task)) return { project: projectName, tail: { kind: 'none' } }
  const parent = task.parentTaskId ? tasks.find((item) => item.id === task.parentTaskId) : undefined
  if (parent && isSessionTask(parent) && parent.settledAt === undefined) {
    return { project: projectName, tail: { kind: 'session', id: parent.id, title: taskName(parent) } }
  }
  return { project: projectName, tail: { kind: 'standalone' } }
}
