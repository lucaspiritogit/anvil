import type { Task, TaskIssueSnapshot } from './types'

export function issuePresentation(issue: TaskIssueSnapshot['children'][number]) {
  const status = issue.status
  const label = { queued: 'Queued', working: 'Working', blocked: 'Blocked', complete: 'Done' }[status]
  return { status, label }
}

export function taskIssuePresentation(task: Task, snapshot?: TaskIssueSnapshot | null) {
  if (!snapshot?.children.length || task.status === 'succeeded' || task.status === 'cancelled') return null
  const current = snapshot.children.find((issue) => issue.id === snapshot.execution?.currentIssueId)
  const issue = current
    ?? snapshot.children.find((issue) => issue.status === 'working')
    ?? snapshot.children.find((issue) => issue.status === 'blocked')
    ?? snapshot.children.find((issue) => issue.status === 'queued')
    ?? snapshot.children.at(-1)!
  const display = issuePresentation(issue)
  const status = snapshot.execution?.phase === 'blocked' ? 'blocked' : display.status
  const label = status === 'blocked' ? 'Blocked' : status === 'working' ? 'Working' : display.label
  const detail = status === 'complete' ? 'Subtask complete' : label
  return { issue, status, label, detail }
}
