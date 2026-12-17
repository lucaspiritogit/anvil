import type { Task } from './types'

export const SESSION_PREVIEW_LENGTH = 200
export const MAX_SESSION_NOTES_LENGTH = 4000

export function isSessionTask(task: Pick<Task, 'kind'>): boolean {
  return task.kind === 'session'
}

function previewLines(message: string): string[] {
  const lines: string[] = []
  let fenced = false
  for (const raw of message.split('\n')) {
    if (raw.trimStart().startsWith('```')) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*`~]+|(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (line) lines.push(line)
  }
  return lines
}

export function sessionPreview(message: string | null | undefined): string | undefined {
  if (!message) return undefined
  const lines = previewLines(message)
  if (!lines.length) return undefined
  const last = lines[lines.length - 1]
  const line = last.endsWith('?') ? last : lines[0]
  return line.length > SESSION_PREVIEW_LENGTH ? `${line.slice(0, SESSION_PREVIEW_LENGTH - 1).trimEnd()}…` : line
}

export function sessionAsksQuestion(task: Pick<Task, 'lastMessage'>): boolean {
  const message = task.lastMessage?.trim()
  if (!message?.endsWith('?')) return false
  return !/^(?:(?:hello|hi|hey)[!,. ]+)?(?:how can i help(?: you)?(?: today)?|what can i help you with|what would you like to work on(?: today)?)\?$/i.test(message)
}
