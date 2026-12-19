import type { TaskEvent } from '@anvil/protocol/types'

export type Permission = 'allowed' | 'cancelled'

export type Row =
  | { kind: 'event'; event: TaskEvent; permission?: Permission; permissionId?: string }
  | { kind: 'tool'; use: TaskEvent; result: TaskEvent; permission?: Permission; permissionId?: string }

export type StepKind = 'think' | 'search' | 'read' | 'edit' | 'shell' | 'msg' | 'tool' | 'mcp' | 'system' | 'error' | 'note' | 'result'

export type StepType = 'command' | 'edit' | 'read' | 'search' | 'thought' | 'tool' | 'mcp' | 'message' | 'system' | 'error'

export type OutputMode = 'focus' | 'all' | 'raw'

export type StreamItem =
  | { type: 'row'; key: string; row: Row }
  | { type: 'fold'; key: string; rows: Row[]; label: string; open: boolean }

export const STEP_TYPES: StepType[] = ['command', 'edit', 'read', 'search', 'thought', 'tool', 'mcp', 'message', 'system', 'error']

export const STEP_TYPE_LABEL: Record<StepType, string> = {
  command: 'Commands',
  edit: 'Edits',
  read: 'Reads',
  search: 'Searches',
  thought: 'Thoughts',
  tool: 'Tools',
  mcp: 'MCP',
  message: 'Messages',
  system: 'System',
  error: 'Errors'
}

const PERMISSION_EVENT = /^(Allowed|Cancelled) tool permission: (.*)$/
const PERMISSION_LOOKBACK = 6
const MCP_TOOL_NAME = /^[^\S\n]*(?:anvil_issue_tracker|anvil_browser|anvil_crew)(?:[/_]|[^\S\n]*(?:\n|$))/
const READ_TOOL = /^(?:read|view)\b/i
const SEARCH_TOOL = /^(?:grep|glob|search|find|ls|list|web ?search|web ?fetch|fetch|codebase_search|rg|ripgrep)\b/i
const SHELL_TOOL = /^(?:bash|shell|terminal|exec|execute|run|command|powershell|sh)\b/i
const EDIT_TOOL = /^(?:edit|multi_?edit|write|notebook_?edit|apply_?patch|str_replace|create)/i
const ROUTINE_KINDS: ReadonlySet<StepKind> = new Set(['read', 'search', 'think', 'system', 'shell'])
const FOLD_NOUN: Partial<Record<StepKind, [string, string]>> = {
  shell: ['command', 'commands'],
  read: ['read', 'reads'],
  search: ['search', 'searches'],
  think: ['thought', 'thoughts'],
  system: ['system event', 'system events']
}

export function isToolResult(event: TaskEvent): boolean {
  return event.category === 'tool_result' || event.id.startsWith('tool-result:')
}

export function isMcpTool(event: TaskEvent): boolean {
  return event.category === 'tool_use' && MCP_TOOL_NAME.test(event.text)
}

export function firstLine(text: string): string {
  return text.split('\n', 1)[0].trim()
}

export function buildRows(events: TaskEvent[] | undefined): Row[] {
  if (!events) return []
  const rows: Row[] = []
  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    const next = events[index + 1]
    const permission = event.category === 'system' ? PERMISSION_EVENT.exec(event.text) : null
    const owner = permission ? permissionOwner(rows, event, permission[2]) : undefined
    if (owner && permission) {
      owner.permission = permission[1] === 'Allowed' ? 'allowed' : 'cancelled'
      owner.permissionId = event.id
      continue
    }
    if (event.category === 'tool_use' && next && isToolResult(next)) {
      rows.push({ kind: 'tool', use: event, result: next })
      index++
    } else {
      rows.push({ kind: 'event', event })
    }
  }
  return rows
}

function permissionOwner(rows: Row[], event: TaskEvent, title: string): Row | undefined {
  let nearest: Row | undefined
  for (let index = rows.length - 1; index >= Math.max(0, rows.length - PERMISSION_LOOKBACK); index--) {
    const row = rows[index]
    const use = row.kind === 'tool' ? row.use : row.event.category === 'tool_use' ? row.event : null
    if (!use || row.permission || use.workerId !== event.workerId) continue
    if (use.text.includes(title) || use.title === title) return row
    nearest ??= row
  }
  return nearest
}

export function rowHead(row: Row): TaskEvent {
  return row.kind === 'tool' ? row.use : row.event
}

export function rowId(row: Row): string {
  return rowHead(row).id
}

export function rowContains(row: Row, id: string): boolean {
  return row.permissionId === id || (row.kind === 'tool' ? row.use.id === id || row.result.id === id : row.event.id === id)
}

export function toolKind(verb: string, mcp: boolean, edits: boolean): StepKind {
  if (mcp) return 'mcp'
  if (edits) return 'edit'
  const name = verb.replace(/^mcp__.+?__/, '')
  if (READ_TOOL.test(name)) return 'read'
  if (EDIT_TOOL.test(name)) return 'edit'
  if (SHELL_TOOL.test(name)) return 'shell'
  if (SEARCH_TOOL.test(name)) return 'search'
  return 'tool'
}

export function toolUseKind(use: TaskEvent): StepKind {
  return toolKind(firstLine(use.text), isMcpTool(use), !!use.edits?.length)
}

export function rowStepKind(row: Row): StepKind {
  if (row.kind === 'tool') return toolUseKind(row.use)
  const event = row.event
  if (event.category === 'tool_use') return toolUseKind(event)
  if (isToolResult(event)) return event.category === 'error' ? 'error' : 'result'
  if (event.kind === 'did_not_commit') return event.text.startsWith('$ git ') ? 'shell' : 'note'
  if (event.category === 'message') return 'msg'
  if (event.category === 'thinking') return 'think'
  if (event.category === 'error') return 'error'
  return 'system'
}

export function stepType(kind: StepKind): StepType {
  switch (kind) {
    case 'shell': return 'command'
    case 'think': return 'thought'
    case 'msg': return 'message'
    case 'result': return 'tool'
    case 'note': return 'system'
    default: return kind
  }
}

export function rowStepType(row: Row): StepType {
  return stepType(rowStepKind(row))
}

export function countStepTypes(rows: readonly Row[]): Map<StepType, number> {
  const counts = new Map<StepType, number>()
  for (const row of rows) {
    const type = rowStepType(row)
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  return counts
}

export function filterRowsByType(rows: readonly Row[], hidden: ReadonlySet<StepType>): Row[] {
  if (!hidden.size) return [...rows]
  return rows.filter((row) => !hidden.has(rowStepType(row)))
}

export function isRoutineRow(row: Row): boolean {
  if (row.permission || !ROUTINE_KINDS.has(rowStepKind(row))) return false
  if (row.kind === 'tool') {
    const { use, result } = row
    return result.category === 'tool_result' && !!result.text && !result.media?.length && !use.media?.length && !use.edits?.length
  }
  return row.event.category !== 'tool_use' && !row.event.media?.length && row.event.kind !== 'did_not_commit'
}

export function foldLabel(rows: readonly Row[]): string {
  const counts = new Map<StepKind, number>()
  for (const row of rows) {
    const kind = rowStepKind(row)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return [...counts].map(([kind, count]) => {
    const [one, many] = FOLD_NOUN[kind] ?? ['step', 'steps']
    return `${count} ${count === 1 ? one : many}`
  }).join(', ')
}

export function foldKey(row: Row): string {
  return `fold:${rowId(row)}`
}

export function foldStream(rows: readonly Row[], options: { mode: OutputMode; open: ReadonlySet<string>; live?: boolean; minRun?: number }): StreamItem[] {
  const items: StreamItem[] = []
  const minRun = options.minRun ?? 2
  const folding = options.mode === 'focus'
  const lastIndex = rows.length - 1
  const routine = (index: number): boolean => folding && isRoutineRow(rows[index]) && !(options.live && index === lastIndex)
  for (let index = 0; index < rows.length;) {
    const first = rows[index]
    let end = index + 1
    if (routine(index)) {
      const commands = rowStepKind(first) === 'shell'
      while (end < rows.length && routine(end) && rowHead(rows[end]).workerId === rowHead(first).workerId
        && (rowStepKind(rows[end]) === 'shell') === commands) end++
    }
    if (end - index >= minRun) {
      const run = rows.slice(index, end)
      const key = foldKey(first)
      const open = options.open.has(key)
      items.push({ type: 'fold', key, rows: run, label: foldLabel(run), open })
      if (open) for (const row of run) items.push({ type: 'row', key: rowId(row), row })
    } else {
      for (let i = index; i < end; i++) items.push({ type: 'row', key: rowId(rows[i]), row: rows[i] })
    }
    index = end
  }
  return items
}

export function foldContaining(items: readonly StreamItem[], id: string): string | null {
  for (const item of items) {
    if (item.type === 'fold' && !item.open && item.rows.some((row) => rowContains(row, id))) return item.key
  }
  return null
}

export function finalResultId(rows: readonly Row[], running: boolean): string | null {
  if (running) return null
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]
    if (row.kind === 'event' && row.event.category === 'message' && row.event.kind !== 'did_not_commit' && row.event.text.trim()) return row.event.id
    if (row.kind === 'tool' || row.event.category === 'tool_use') return null
  }
  return null
}

export function tailLines(text: string, count: number): { lines: string[]; hidden: number } {
  const lines = text.replace(/\n+$/, '').split('\n')
  if (!text.trim()) return { lines: [], hidden: 0 }
  const shown = lines.slice(-count)
  return { lines: shown, hidden: lines.length - shown.length }
}

export interface RawLine {
  id: string
  ts: number
  label: string
  text: string
}

export function rawLines(events: readonly TaskEvent[]): RawLine[] {
  return events.map((event) => ({
    id: event.id,
    ts: event.ts,
    label: isMcpTool(event) ? 'mcp_tool' : event.kind === 'output' ? event.category : `${event.category}.${event.kind}`,
    text: event.text
  }))
}

export function rawText(lines: readonly RawLine[]): string {
  return lines.map((line) => `${new Date(line.ts).toISOString()}  ${line.label}  ${line.text}`).join('\n')
}
