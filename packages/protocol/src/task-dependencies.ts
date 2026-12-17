import type { Task } from './types'

export function taskDependencies(task: Task, find: (id: string) => Task | undefined) {
  const upstream: Task[] = []
  let waiting: string | undefined
  let blocked: string | undefined
  for (const id of task.factoryRun?.dependsOn ?? []) {
    const source = find(id)
    if (!source || source.parentTaskId !== task.parentTaskId || source.workspaceId !== task.workspaceId) {
      blocked = 'Blocked by a missing prerequisite'
      continue
    }
    upstream.push(source)
    if (source.status === 'running' || source.factoryRun?.waitingFor || ['finalizing', 'did_not_commit'].includes(source.deliveryStatus)) {
      waiting ??= 'Waiting for ' + source.title
    } else if (source.status !== 'succeeded' || !['reviewable', 'approved', 'no_changes'].includes(source.deliveryStatus)) {
      blocked ??= 'Blocked by ' + source.title + ' · ' + (source.error || source.deliveryError || source.status)
    } else if (source.checks?.status === 'failed' && (!source.checks.headCommit || source.headCommit === source.checks.headCommit)) {
      blocked ??= 'Blocked by failed checks on ' + source.title
    } else if (source.checks?.status === 'running') {
      waiting ??= 'Waiting for checks on ' + source.title
    }
  }
  const local = upstream.filter(source => source.projectId === task.projectId && source.headCommit)
  const heads = Object.fromEntries(local.map(source => [source.id, source.headCommit!]))
  const stale = local.filter(source => task.factoryRun?.dependencyHeads && task.factoryRun.dependencyHeads[source.id] !== source.headCommit)
  return { upstream, local, heads, stale, reason: blocked ?? waiting }
}

export function overlappingFiles(task: Task, tasks: Task[]) {
  const paths = new Set([...(task.expectedFiles ?? []), ...(task.reviewPaths ?? [])])
  if (!task.projectId || !paths.size) return []
  return tasks.flatMap(other => {
    if (other.id === task.id || other.projectId !== task.projectId || other.workspaceId !== task.workspaceId ||
      other.settledAt || other.status === 'cancelled' || ['approved', 'no_changes'].includes(other.deliveryStatus) ||
      task.factoryRun?.dependsOn?.includes(other.id) || other.factoryRun?.dependsOn?.includes(task.id)) return []
    const files = [...new Set([...(other.expectedFiles ?? []), ...(other.reviewPaths ?? [])])].filter(path => paths.has(path))
    return files.length ? [{ task: other, files }] : []
  })
}
