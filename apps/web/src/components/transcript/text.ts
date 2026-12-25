export function headLines(text: string, lines: number, chars: number): string {
  let end = -1
  for (let line = 0; line < lines; line++) {
    const next = text.indexOf('\n', end + 1)
    if (next < 0 ? text.length > chars : next > chars) return text.slice(0, end > 0 ? end : chars)
    if (next < 0) return text
    end = next
  }
  return end >= text.length - 1 ? text : text.slice(0, end)
}

export function countLines(text: string): number {
  if (!text) return 0
  let count = 1
  for (let index = text.indexOf('\n'); index >= 0 && index < text.length - 1; index = text.indexOf('\n', index + 1)) count++
  return count
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
}

export function relativePath(path: string, cwd: string): string {
  const root = cwd.endsWith('/') ? cwd : `${cwd}/`
  return path.startsWith(root) ? path.slice(root.length) : path
}

export function splitPath(path: string): { name: string; folder: string } {
  const trimmed = path.replace(/\/+$/, '')
  const slash = trimmed.lastIndexOf('/')
  return { name: trimmed.slice(slash + 1) || path, folder: slash > 0 ? trimmed.slice(0, slash) : '' }
}
