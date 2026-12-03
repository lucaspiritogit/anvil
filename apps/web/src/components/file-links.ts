export type FileBadgeIcon = 'folder' | 'file-code' | 'file-text' | 'file'

export interface ParsedFileLink {
  name: string
  lines: string | null
  path: string
  isDirectory: boolean
  icon: FileBadgeIcon
}

const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts',
  'py', 'rs', 'go', 'java', 'kt', 'swift', 'c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'cs',
  'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql',
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'astro',
  'lua', 'zig', 'ex', 'exs', 'erl', 'hs', 'ml', 'scala', 'dart', 'r',
  'graphql', 'gql', 'prisma', 'proto', 'dockerfile'
])

const CODE_FILENAMES = new Set(['dockerfile', 'makefile', 'rakefile', 'gemfile', 'justfile'])

const TEXT_EXTENSIONS = new Set([
  'md', 'mdx', 'txt', 'json', 'jsonc', 'yaml', 'yml', 'toml',
  'ini', 'cfg', 'conf', 'xml', 'csv', 'tsv', 'log', 'env', 'lock'
])

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parseLineRef(fragment: string): string | null {
  const match = /^L?(\d+)(?:(?:-L?(\d+))|(?:[C:](\d+)))?$/i.exec(fragment.trim())
  if (!match) return null
  if (match[2]) return `${match[1]}-${match[2]}`
  if (match[3]) return `${match[1]}:${match[3]}`
  return match[1]
}

function labelIncludesLineRef(label: string, lineRef: string): boolean {
  if (label.includes(`:${lineRef}`) || label.includes(`#L${lineRef}`)) return true
  const start = lineRef.split(/[-:]/, 1)[0]
  return new RegExp(`(?:^|[^\\d])(?::|#L|L|lines?\\s+)${start}(?:$|[^\\d])`, 'i').test(label)
}

function isAbsoluteOrFileUrl(value: string): boolean {
  return /^file:\/\//i.test(value) || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)
}

function relativeToCwd(decodedPath: string, cwd?: string): string {
  if (!cwd) return decodedPath
  const pathNorm = decodedPath.replace(/\\/g, '/')
  const cwdNorm = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!cwdNorm) return decodedPath
  if (pathNorm === cwdNorm) return '.'
  if (pathNorm.startsWith(`${cwdNorm}/`)) return pathNorm.slice(cwdNorm.length + 1)
  return decodedPath
}

function pickIcon(basename: string, isDirectory: boolean): FileBadgeIcon {
  if (isDirectory) return 'folder'
  const lower = basename.toLowerCase()
  if (CODE_FILENAMES.has(lower)) return 'file-code'
  const dot = lower.lastIndexOf('.')
  const ext = dot > 0 ? lower.slice(dot + 1) : ''
  if (CODE_EXTENSIONS.has(ext)) return 'file-code'
  if (TEXT_EXTENSIONS.has(ext)) return 'file-text'
  return 'file'
}

export function parseFileLink(rawUrl: string, rawLabel?: string, cwd?: string): ParsedFileLink | null {
  if (!/^file:\/\//i.test(rawUrl)) return null
  let rest = rawUrl.slice('file://'.length)
  let fragment = ''
  const hashIndex = rest.indexOf('#')
  if (hashIndex >= 0) {
    fragment = rest.slice(hashIndex + 1)
    rest = rest.slice(0, hashIndex)
  }
  const queryIndex = rest.indexOf('?')
  if (queryIndex >= 0) rest = rest.slice(0, queryIndex)
  if (/^localhost\//i.test(rest)) rest = rest.slice('localhost'.length)

  let lineRef = fragment ? parseLineRef(fragment) : null
  if (!lineRef) {
    const slashIndex = Math.max(rest.lastIndexOf('/'), rest.lastIndexOf('\\'))
    const lastSeg = rest.slice(slashIndex + 1)
    const colonMatch = /^(.+?):(\d+(?:-\d+|:\d+)?)$/.exec(lastSeg)
    if (colonMatch) {
      rest = `${rest.slice(0, slashIndex + 1)}${colonMatch[1]}`
      lineRef = colonMatch[2]
    }
  }

  let decodedPath = safeDecode(rest)
  if (/^\/[A-Za-z]:[\\/]/.test(decodedPath)) decodedPath = decodedPath.slice(1)
  const isDirectory = decodedPath.endsWith('/') || decodedPath.endsWith('\\')
  const trimmed = decodedPath.replace(/[\\/]+$/, '')
  const segments = trimmed.split(/[\\/]/).filter(Boolean)
  if (segments.length === 0) return null

  const basename = segments[segments.length - 1]
  const cleanedLabel = rawLabel?.trim().replace(/^`+([^`]+)`+$/, '$1').trim()
  const name = cleanedLabel && !isAbsoluteOrFileUrl(cleanedLabel)
    ? cleanedLabel
    : isDirectory ? `${basename}/` : basename
  const lines = lineRef && !labelIncludesLineRef(name, lineRef) ? `:${lineRef}` : null
  const displayBase = relativeToCwd(decodedPath, cwd)
  const path = lineRef ? `${displayBase}:${lineRef}` : displayBase

  return {
    name,
    lines,
    path,
    isDirectory,
    icon: pickIcon(basename, isDirectory)
  }
}
