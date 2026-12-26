import type { Project, Task, TaskIssueSnapshot } from '@anvil/protocol/types'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import { isTaskShipped } from '@anvil/protocol/task-settlement'
import { taskActivityAt } from '@anvil/protocol/task-review'
import { sessionRunAttention } from './session-notifications'
import { isRunningRun } from './session-runs'
import { needsAttention, taskStatusKind, type TaskStatusKind } from './task-status'

export type SidebarFilter = 'all' | 'active' | 'needs-you' | 'done' | 'snoozed'

export const SIDEBAR_FILTERS: readonly { id: SidebarFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'needs-you', label: 'Needs you' },
  { id: 'done', label: 'Done' },
  { id: 'snoozed', label: 'Snoozed' }
]

export type OrphanReason = 'missing' | 'archived' | 'not-session'

export interface SidebarTreeTask {
  task: Task
  project?: Project
  status: TaskStatusKind
  orphan?: OrphanReason
}

export interface SidebarTreeSession {
  session: Task
  project?: Project
  status: TaskStatusKind
  children: SidebarTreeTask[]
  totalChildren: number
  runningChildren: number
  waitingChildren: number
  current: SidebarTreeTask[]
  attention: SidebarTreeTask[]
}

export interface SidebarTree {
  sessions: SidebarTreeSession[]
  standalone: SidebarTreeTask[]
  archived: SidebarTreeTask[]
  counts: Record<SidebarFilter, number>
}

export function matchesSidebarFilter(status: TaskStatusKind, filter: SidebarFilter, snoozed = false, unread = false): boolean {
  if (filter === 'snoozed') return snoozed
  switch (filter) {
    case 'all':
      return true
    case 'active':
      return status === 'running' || status === 'needs-input'
    case 'needs-you':
      return !snoozed && (unread || needsAttention(status))
    case 'done':
      return status === 'done'
  }
}

export function normalizeSidebarQuery(query: string): string {
  return query.trim().toLowerCase()
}

export function matchesSidebarSearch(task: Task, project: Project | undefined, query: string, extra: readonly string[] = []): boolean {
  const search = normalizeSidebarQuery(query)
  if (!search) return true
  const fields = [task.title, task.prompt.trim().split('\n')[0], task.branchName, project?.name, ...extra]
  return fields.some((text) => text?.toLowerCase().includes(search))
}

function reviewTime(item: SidebarTreeTask): number | undefined {
  return item.status === 'review' ? taskActivityAt(item.task) : undefined
}

function compareReviews(first?: number, second?: number): number {
  if (first === undefined) return second === undefined ? 0 : 1
  if (second === undefined) return -1
  return second - first
}

function byActivity(first: SidebarTreeTask, second: SidebarTreeTask): number {
  return compareReviews(reviewTime(first), reviewTime(second)) ||
    taskActivityAt(second.task) - taskActivityAt(first.task)
}

export type SidebarPriority = 'attention' | 'working' | 'other' | 'shipped'

const PRIORITIES: readonly SidebarPriority[] = ['attention', 'working', 'other', 'shipped']

export function sidebarPriority({ task, status }: SidebarTreeTask, now: number): SidebarPriority {
  if (isTaskShipped(task)) return 'shipped'
  if (needsAttention(status)) return (task.triage?.snoozedUntil ?? 0) > now ? 'other' : 'attention'
  return status === 'running' ? 'working' : 'other'
}

interface SidebarRank { priority: number; activityAt: number }

function compareRanks(first: SidebarRank, second: SidebarRank): number {
  return first.priority - second.priority || second.activityAt - first.activityAt
}

function sortByRank<Item>(items: readonly Item[], rank: (item: Item) => SidebarRank): Item[] {
  return items.map((item) => ({ item, rank: rank(item) })).sort((first, second) => compareRanks(first.rank, second.rank)).map(({ item }) => item)
}

function byCurrent(first: SidebarTreeTask, second: SidebarTreeTask): number {
  return Number(second.status === 'needs-input') - Number(first.status === 'needs-input') || byActivity(first, second)
}

export function sidebarSessionStatus({ status, waitingChildren, runningChildren }: Pick<SidebarTreeSession, 'status' | 'waitingChildren' | 'runningChildren'>): { status: TaskStatusKind; text?: string } {
  if (waitingChildren > 0) return { status: 'needs-input', text: `${waitingChildren} waiting` }
  if (runningChildren > 0 && (status === 'idle' || status === 'review' || status === 'done')) return { status: 'running', text: `${runningChildren} running` }
  return { status }
}

export function sidebarTree({ workspaceId, projects, tasks, query = '', filter = 'all', taskSeenAt = {}, snapshots, now = Date.now() }: {
  now?: number
  workspaceId: string | null
  projects: Project[]
  tasks: Task[]
  query?: string
  filter?: SidebarFilter
  taskSeenAt?: Record<string, number>
  snapshots?: ReadonlyMap<string, TaskIssueSnapshot | null>
}): SidebarTree {
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const taskRank = (item: SidebarTreeTask): SidebarRank =>
    ({ priority: PRIORITIES.indexOf(sidebarPriority(item, now)), activityAt: taskActivityAt(item.task) })
  const live = tasks.filter((task) => task.workspaceId === workspaceId && task.settledAt === undefined)
  const all = new Map(tasks.filter((task) => task.workspaceId === workspaceId).map((task) => [task.id, task]))
  const counts: Record<SidebarFilter, number> = { all: 0, active: 0, 'needs-you': 0, done: 0, snoozed: 0 }
  const sessions = new Map<string, SidebarTreeSession & { matches: boolean }>()
  const standalone: SidebarTreeTask[] = []
  const narrowing = normalizeSidebarQuery(query) !== '' || filter !== 'all'
  const projectOf = (task: Task) => task.projectId ? projectById.get(task.projectId) : undefined
  const matches = (task: Task, status: TaskStatusKind, tab: SidebarFilter) =>
    matchesSidebarFilter(status, tab, (task.triage?.snoozedUntil ?? 0) > now, task.triage?.seenAt === 0)
  const passes = (task: Task, status: TaskStatusKind) =>
    matches(task, status, filter)
    && matchesSidebarSearch(task, projectOf(task), query, snapshots?.get(task.id)?.children.map((issue) => issue.title))
  const tally = (task: Task, status: TaskStatusKind) => {
    for (const option of SIDEBAR_FILTERS) if (matches(task, status, option.id)) counts[option.id] += 1
  }

  for (const task of live) {
    if (!isSessionTask(task)) continue
    const status = taskStatusKind(task, taskSeenAt[task.id])
    tally(task, status)
    sessions.set(task.id, {
      session: task, project: projectOf(task), status, children: [], totalChildren: 0, runningChildren: 0, waitingChildren: 0, current: [], attention: [],
      matches: passes(task, status)
    })
  }

  for (const task of live) {
    if (isSessionTask(task)) continue
    const status = taskStatusKind(task, taskSeenAt[task.id])
    tally(task, status)
    const item: SidebarTreeTask = { task, project: projectOf(task), status }
    const parent = task.parentTaskId ? sessions.get(task.parentTaskId) : undefined
    if (!parent) {
      if (task.parentTaskId) {
        const ancestor = all.get(task.parentTaskId)
        item.orphan = !ancestor ? 'missing' : ancestor.settledAt !== undefined ? 'archived' : 'not-session'
      }
      if (passes(task, status)) standalone.push(item)
      continue
    }
    parent.totalChildren += 1
    if (isRunningRun(task)) {
      parent.runningChildren += 1
      parent.current.push(item)
    }
    if (status === 'needs-input' && (task.triage?.snoozedUntil ?? 0) <= now) {
      parent.waitingChildren += 1
      parent.current.push(item)
    }
    const attention = sessionRunAttention(task, now)
    if (attention) parent.attention.push({ ...item, status: attention })
    parent.children.push(item)
  }

  const result: SidebarTreeSession[] = []
  const sessionRanks = new Map<string, SidebarRank>()
  for (const { matches, ...group } of sessions.values()) {
    const visible = narrowing ? group.children.filter((child) => passes(child.task, child.status)) : group.children
    if (!matches && visible.length === 0) continue
    sessionRanks.set(group.session.id, [{ task: group.session, status: group.status }, ...group.children].map(taskRank).sort(compareRanks)[0])
    result.push({ ...group, children: sortByRank(visible, taskRank), current: [...group.current].sort(byCurrent), attention: [...group.attention].sort(byActivity) })
  }

  const archived = tasks
    .filter((task) => task.workspaceId === workspaceId && task.settledAt !== undefined && matchesSidebarSearch(task, projectOf(task), query))
    .sort((first, second) => second.settledAt! - first.settledAt!)
    .map((task) => ({ task, project: projectOf(task), status: taskStatusKind(task) }))
  return {
    sessions: sortByRank(result, (group) => sessionRanks.get(group.session.id)!),
    standalone: sortByRank(standalone, taskRank),
    archived,
    counts
  }
}

export function sessionChildNeedsYou(group: Pick<SidebarTreeSession, 'attention'>): boolean {
  return group.attention.length > 0
}

export function formatDiffStat(task: Pick<Task, 'additions' | 'deletions'>): string | undefined {
  if (task.additions <= 0 && task.deletions <= 0) return undefined
  return `+${task.additions} −${task.deletions}`
}

export type TaskRowMeta =
  | { kind: 'diff'; additions: number; deletions: number; label: string }
  | { kind: 'steps'; steps: number; label: string }

export function taskRowMeta(task: Pick<Task, 'additions' | 'deletions'>, steps?: number): TaskRowMeta | undefined {
  const diff = formatDiffStat(task)
  if (diff) return { kind: 'diff', additions: task.additions, deletions: task.deletions, label: diff }
  if (steps === undefined || steps <= 0) return undefined
  return { kind: 'steps', steps, label: `${steps} step${steps === 1 ? '' : 's'}` }
}

export function relativeAge(timestamp: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}
