import type { BoardCard } from '@anvil/protocol/board'
import type { Issue, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { isTaskWorking, taskActivityAt } from '@anvil/protocol/task-review'
import { isSessionTask } from '@anvil/protocol/task-sessions'

export const BOARD_COLUMNS = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'todo', label: 'Todo' },
  { id: 'in-progress', label: 'In Progress' },
  { id: 'in-review', label: 'In Review' },
  { id: 'done', label: 'Done' },
  { id: 'canceled', label: 'Canceled' }
] as const

export type BoardColumnId = typeof BOARD_COLUMNS[number]['id']

export type BoardItem =
  | { kind: 'card'; id: string; at: number; card: BoardCard }
  | { kind: 'task'; id: string; at: number; task: Task; column: BoardColumnId; issues?: Issue[] }
  | { kind: 'issue'; id: string; at: number; issue: Issue; task: Task; step: number }

const ISSUE_COLUMN: Record<Issue['status'], BoardColumnId> = {
  queued: 'todo',
  working: 'in-progress',
  blocked: 'in-progress',
  complete: 'done'
}

export function taskFailed(task: Task): boolean {
  return task.status === 'failed' || task.deliveryStatus === 'failed' || task.deliveryStatus === 'agent_failed'
}

export function taskColumn(task: Task): BoardColumnId {
  if (task.settledAt === undefined) {
    if (isTaskWorking(task) || task.status === 'pending') return 'in-progress'
    if (taskFailed(task) || (task.status === 'succeeded' && task.deliveryStatus === 'reviewable')) return 'in-review'
  }
  return task.status === 'cancelled' || taskFailed(task) ? 'canceled' : 'done'
}

export function boardItems({ workspaceId, tasks, cards, snapshots, sessionId }: {
  workspaceId: string | null
  tasks: Task[]
  cards: BoardCard[]
  snapshots: ReadonlyMap<string, TaskIssueSnapshot | null>
  sessionId?: string
}): Record<BoardColumnId, BoardItem[]> {
  const columns = Object.fromEntries(BOARD_COLUMNS.map(({ id }) => [id, [] as BoardItem[]])) as Record<BoardColumnId, BoardItem[]>
  if (!sessionId) {
    for (const card of cards) columns[card.status].push({ kind: 'card', id: card.id, at: card.createdAt, card })
  }
  for (const task of tasks) {
    if (task.workspaceId !== workspaceId || isSessionTask(task)) continue
    if (sessionId && task.parentTaskId !== sessionId) continue
    const column = taskColumn(task)
    const issues = snapshots.get(task.id)?.children
    columns[column].push({ kind: 'task', id: task.id, at: taskActivityAt(task), task, column, issues })
    issues?.forEach((issue, step) => {
      const issueColumn = column === 'canceled' && issue.status !== 'complete' ? 'canceled' : ISSUE_COLUMN[issue.status]
      columns[issueColumn].push({ kind: 'issue', id: issue.id, at: issue.completedAt ?? issue.startedAt ?? task.startedAt, issue, task, step })
    })
  }
  for (const items of Object.values(columns)) items.sort((first, second) => second.at - first.at)
  return columns
}

export type WorkItem = Exclude<BoardItem, { kind: 'card' }>
export type BoardPlacements = Record<string, { source: BoardColumnId; target: BoardColumnId }>

export function boardKey(item: BoardItem): string {
  if (item.kind === 'issue') return `issue:${item.task.id}:${item.id}`
  return `${item.kind}:${item.id}`
}

export function placeBoardItems(original: Record<BoardColumnId, BoardItem[]>, placements: BoardPlacements) {
  const stale: string[] = []
  if (!Object.keys(placements).length) return { columns: original, stale }
  const columns = { ...original }
  for (const { id } of BOARD_COLUMNS) columns[id] = []
  for (const { id } of BOARD_COLUMNS) {
    for (const item of original[id]) {
      const key = boardKey(item)
      const placement = placements[key]
      if (placement && item.kind !== 'card' && placement.source === id && BOARD_COLUMNS.some(({ id }) => id === placement.target)) {
        columns[placement.target].push(item)
      } else {
        if (placement) stale.push(key)
        columns[id].push(item)
      }
    }
  }
  for (const items of Object.values(columns)) items.sort((first, second) => second.at - first.at)
  return { columns, stale }
}
