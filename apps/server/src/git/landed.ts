import { git } from './command'

interface FileChange {
  text: string
  result?: string
  lines: string[]
}

async function fileChanges(projectPath: string, from: string, to: string): Promise<Map<string, FileChange>> {
  const { stdout } = await git(projectPath, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--full-index', '--unified=0', from, to, '--'])
  const files = new Map<string, FileChange>()
  for (const section of stdout.split(/^(?=diff --git )/m).filter(Boolean)) {
    const rows = section.split('\n')
    const firstHunk = rows.findIndex((row) => row.startsWith('@@'))
    const body = firstHunk < 0 ? [] : rows.slice(firstHunk)
    const meaningful = (sign: string): string[] => body
      .filter((row) => row.startsWith(sign) && /[\p{L}\p{N}]/u.test(row))
      .map((row) => sign + row.slice(1).trim())
    const added = meaningful('+')
    files.set(rows[0], {
      text: section,
      result: /^index [0-9a-f]+\.\.([0-9a-f]+)/m.exec(rows.slice(0, firstHunk < 0 ? undefined : firstHunk).join('\n'))?.[1],
      lines: added.length ? added : meaningful('-')
    })
  }
  return files
}

function sharedLines(task: FileChange, landed: FileChange): number {
  const available = new Map<string, number>()
  for (const row of landed.text.split('\n')) {
    const line = row.slice(0, 1) + row.slice(1).trim()
    available.set(line, (available.get(line) ?? 0) + 1)
  }
  return task.lines.filter((line) => {
    const count = available.get(line) ?? 0
    if (count) available.set(line, count - 1)
    return count > 0
  }).length
}

function sameResult(task: FileChange, landed: FileChange): boolean {
  return task.text === landed.text || Boolean(task.result && task.result === landed.result)
}

export async function resolveCommit(projectPath: string, commit: string): Promise<string | null> {
  const found = await git(projectPath, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{commit}`], [0, 1, 128])
  return found.exitCode === 0 ? found.stdout.trim() : null
}

export async function unrelatedLandedCommit(
  projectPath: string,
  task: { baseCommit?: string; headCommit: string },
  landedCommit: string
): Promise<string | null> {
  const name = landedCommit.slice(0, 8)
  const fork = (await git(projectPath, ['merge-base', task.headCommit, landedCommit], [0, 1])).stdout.trim()
  const parent = await resolveCommit(projectPath, `${landedCommit}^1`)
  if (!fork || !parent) return `${name} shares no history with this task`
  const ownBase = task.baseCommit &&
    (await git(projectPath, ['merge-base', '--is-ancestor', task.baseCommit, fork], [0, 1])).exitCode !== 0 ? task.baseCommit : fork
  const [changes, landed, commit] = await Promise.all([
    fileChanges(projectPath, ownBase, task.headCommit),
    fileChanges(projectPath, fork, landedCommit),
    fileChanges(projectPath, parent, landedCommit)
  ])
  let contributes = false
  let missing = 0
  for (const [file, change] of changes) {
    const inTarget = landed.get(file)
    if (!inTarget || !sameResult(change, inTarget) && !(change.lines.length && sharedLines(change, inTarget) * 2 >= change.lines.length)) missing++
    const inCommit = commit.get(file)
    if (inCommit && (sameResult(change, inCommit) || sharedLines(change, inCommit) > 0)) contributes = true
  }
  if (!contributes) return `${name} does not contain this task's changes`
  if (missing) return `${missing} of the ${changes.size} files this task changed do not have its changes at ${name}`
  return null
}
