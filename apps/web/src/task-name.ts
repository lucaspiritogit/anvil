import type { Task } from '@anvil/protocol/types'

export function taskName(task: Pick<Task, 'title' | 'titlePending'>): string {
  return task.titlePending ? 'New session' : task.title
}
