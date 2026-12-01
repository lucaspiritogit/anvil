import type { Task } from '@anvil/protocol/types'

export function taskName(task: Pick<Task, 'title'>): string {
  return task.title
}
