import { clipMiddle, contextCharacters } from '../context/budget'
import { factoryMessage } from '@anvil/protocol/factories'
import type { Issue } from '@anvil/protocol/anvil-issue-tracker'
import type { Task } from '@anvil/protocol/types'
import { leftOutSlices } from './factory-slices'

export const MAX_TASK_REPORT_CHARACTERS = contextCharacters.taskReport
const MAX_LISTED_ISSUES = 3

export { clipMiddle }

function field(value: string, limit: number): string {
  return clipMiddle(value.replace(/\s+/g, ' ').trim(), limit)
}

function issueLines(issues: Issue[]): string[] {
  if (!issues.length) return []
  const unfinished = issues.filter((issue) => issue.status !== 'complete')
    .sort((left, right) => Number(right.status === 'blocked') - Number(left.status === 'blocked'))
  return [
    `Issues: ${issues.length - unfinished.length}/${issues.length} complete`,
    ...unfinished.slice(0, MAX_LISTED_ISSUES).map((issue) => `- ${issue.status}: ${field(issue.title, 70)}`),
    ...(unfinished.length > MAX_LISTED_ISSUES ? [`- ${unfinished.length - MAX_LISTED_ISSUES} more unfinished`] : [])
  ]
}

export function formatTaskReport(task: Task, summary: string | null, issues: Issue[]): string {
  const error = task.status === 'succeeded' ? undefined : task.error
  const slices = task.factoryRun?.slices
  const leftOut = task.factoryRun ? leftOutSlices(task.factoryRun) : []
  const facts = [
    `Task ${task.id}: ${field(task.title, 100)}`,
    `Status: ${task.status === 'pending' ? 'paused' : task.status}; delivery ${task.deliveryStatus}`,
    ...(error ? [`Error: ${field(error, 240)}`] : []),
    ...(task.deliveryError && task.deliveryError !== error ? [`Delivery error: ${field(task.deliveryError, 240)}`] : []),
    `Changes: ${task.filesChanged} files, +${task.additions}/-${task.deletions}`,
    ...(task.branchName ? [`Branch: ${field(task.branchName, 100)}${task.headCommit ? ` at ${task.headCommit.slice(0, 12)}` : ''}`] : []),
    ...(task.checks ? [`Checks: ${task.checks.status} (${field(task.checks.command, 100)})`] : []),
    ...(slices ? [`Slices: ${slices.filter(slice => slice.status === 'done').length}/${slices.length} built`] : []),
    ...(leftOut.length ? [`Left out of the approved plan, not built: ${field(leftOut.join(', '), 240)}`] : []),
    ...issueLines(issues),
    'Last agent message:'
  ].join('\n')
  const answer = task.factoryRun && summary ? factoryMessage(summary) : summary
  const message = answer?.trim() || 'None in this run.'
  return `${facts}\n${clipMiddle(message, MAX_TASK_REPORT_CHARACTERS - facts.length - 1)}`
}
