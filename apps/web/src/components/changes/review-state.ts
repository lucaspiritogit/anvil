import type { FileDiffMetadata } from '@pierre/diffs'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { hasRunningTaskDiff, isLocalTask } from '@anvil/protocol/task-checkout'

export type ChangesEmptyState = 'diff' | 'session' | 'running' | 'idle' | 'no_changes' | 'failed' | 'unavailable'

export type FileChangeKind = 'A' | 'M' | 'D' | 'R'

export interface ViewedStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

type ChangesTask = Pick<Task, 'id' | 'kind' | 'status' | 'deliveryStatus' | 'checkoutMode' | 'reviewPaths' | 'baseCommit' | 'headCommit' | 'filesChanged'> & Partial<Pick<Task, 'error'>>

export function taskShowsDiff(task: ChangesTask): boolean {
  return task.deliveryStatus === 'reviewable' || task.deliveryStatus === 'approved' || hasRunningTaskDiff(task)
}

export function changesEmptyState(task: ChangesTask, children: readonly Pick<Task, 'parentTaskId'>[] = []): ChangesEmptyState {
  if (taskShowsDiff(task)) return 'diff'
  if (task.kind === 'session' || children.some((child) => child.parentTaskId === task.id)) return 'session'
  if (task.status === 'running' || task.deliveryStatus === 'finalizing' || task.deliveryStatus === 'did_not_commit') return 'running'
  if (task.status === 'pending' && !task.error?.trim()) return 'idle'
  if (task.status === 'failed' || task.status === 'cancelled' || task.status === 'pending' || task.deliveryStatus === 'agent_failed') return 'failed'
  if (task.status === 'succeeded' && (task.deliveryStatus === 'no_changes' || isLocalTask(task))) return 'no_changes'
  return 'unavailable'
}

export function childTasksWithChanges<T extends Pick<Task, 'id' | 'parentTaskId' | 'filesChanged' | 'additions' | 'deletions'>>(task: Pick<Task, 'id'>, tasks: readonly T[]): T[] {
  return tasks.filter((child) => child.parentTaskId === task.id && child.id !== task.id && (child.filesChanged > 0 || child.additions > 0 || child.deletions > 0))
}

export function latestStep(task: Pick<Task, 'lastMessage'>, event?: Pick<TaskEvent, 'category' | 'text'>): { label: string; detail?: string } {
  const detail = task.lastMessage?.trim() || undefined
  switch (event?.category) {
    case 'tool_use': {
      const tool = event.text.split('\n', 1)[0].trim()
      return { label: tool ? `Running ${tool}` : 'Running a tool', detail }
    }
    case 'thinking': return { label: 'Thinking', detail }
    case 'message': return { label: 'Writing a response', detail }
    case 'tool_result': return { label: 'Reading tool output', detail }
    default: return { label: 'Working', detail }
  }
}

export function fileChangeKind(file: Pick<FileDiffMetadata, 'type'>): FileChangeKind {
  switch (file.type) {
    case 'new': return 'A'
    case 'deleted': return 'D'
    case 'rename-pure':
    case 'rename-changed': return 'R'
    default: return 'M'
  }
}

export function fileLineStats(file: Pick<FileDiffMetadata, 'hunks'>): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const hunk of file.hunks) {
    additions += hunk.additionLines
    deletions += hunk.deletionLines
  }
  return { additions, deletions }
}

export function reviewProgress(files: readonly Pick<FileDiffMetadata, 'name'>[], viewed: ReadonlySet<string>): { viewed: number; total: number; fraction: number } {
  const total = files.length
  const count = files.filter((file) => viewed.has(file.name)).length
  return { viewed: count, total, fraction: total === 0 ? 0 : count / total }
}

export function patchKey(patch: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < patch.length; index++) {
    hash ^= patch.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${patch.length.toString(36)}-${(hash >>> 0).toString(36)}`
}

export function fileFingerprint(file: FileDiffMetadata): string {
  return patchKey(JSON.stringify([file.type, file.prevName, file.mode, file.prevMode, file.prevObjectId, file.newObjectId,
    file.hunks, file.additionLines, file.deletionLines]))
}

export function unviewedTarget(files: readonly { name: string }[], viewed: ReadonlySet<string>, current: string | undefined, direction: 1 | -1) {
  const index = files.findIndex(file => file.name === current)
  const start = index === -1 && direction === -1 ? 0 : index
  for (let offset = 1; offset <= files.length; offset++) {
    const file = files[(start + direction * offset + files.length) % files.length]
    if (!viewed.has(file.name)) return file.name
  }
}

const VIEWED_KEY_PREFIX = 'anvil.changesViewed.'

function defaultStorage(): ViewedStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

export function loadViewed(taskId: string, key: string, storage: ViewedStorage | null = defaultStorage()): Set<string> {
  try {
    const raw = storage?.getItem(VIEWED_KEY_PREFIX + taskId)
    if (!raw) return new Set()
    const saved = JSON.parse(raw) as { patch?: unknown; files?: unknown }
    if (saved.patch !== key || !Array.isArray(saved.files)) return new Set()
    return new Set(saved.files.filter((file): file is string => typeof file === 'string'))
  } catch {
    return new Set()
  }
}

export function saveViewed(taskId: string, key: string, viewed: ReadonlySet<string>, storage: ViewedStorage | null = defaultStorage()): void {
  try { storage?.setItem(VIEWED_KEY_PREFIX + taskId, JSON.stringify({ patch: key, files: [...viewed] })) } catch {}
}

export function splitPath(path: string): { dir: string; base: string } {
  const index = path.lastIndexOf('/')
  return index < 0 ? { dir: '', base: path } : { dir: path.slice(0, index + 1), base: path.slice(index + 1) }
}

export function withMember(set: ReadonlySet<string>, name: string, member: boolean): Set<string> {
  const next = new Set(set)
  if (member) next.add(name)
  else next.delete(name)
  return next
}

export function jumpToFile(
  files: readonly Pick<FileDiffMetadata, 'name'>[],
  name: string,
  state: { rendered: number; collapsed: ReadonlySet<string>; viewed: ReadonlySet<string> }
): { rendered: number; collapsed: ReadonlySet<string> } | null {
  const index = files.findIndex((file) => file.name === name)
  if (index < 0) return null
  const expand = state.collapsed.has(name) && !state.viewed.has(name)
  return {
    rendered: Math.max(state.rendered, index + 1),
    collapsed: expand ? withMember(state.collapsed, name, false) : state.collapsed
  }
}
