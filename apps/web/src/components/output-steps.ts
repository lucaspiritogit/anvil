import { CONTEXT_COMPACTED } from '@anvil/protocol/task-context'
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
  | { type: 'fold'; key: string; rows: Row[]; label: string; open: boolean; kind?: StepKind }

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

export const USER_TURN = /^You(?: \([^)\n]*\))?:\n/
const PERMISSION_EVENT = /^(Allowed|Cancelled) tool permission: (.*)$/
const PERMISSION_LOOKBACK = 6
const MCP_TOOL_NAME = /^[^\S\n]*(?:anvil_issue_tracker|anvil_browser|anvil_crew)(?:[/_]|[^\S\n]*(?:\n|$))/
const READ_TOOL = /^(?:read|view)\b/i
const SEARCH_TOOL = /^(?:grep|glob|search|find|ls|list|web ?search|web ?fetch|fetch|codebase_search|rg|ripgrep)\b/i
const SHELL_TOOL = /^(?:bash|shell|terminal|exec|execute|run|command|powershell|sh)\b/i
const EDIT_TOOL = /^(?:edit|multi_?edit|write|notebook_?edit|apply_?patch|str_replace|create)/i
const SHARED_KINDS: ReadonlySet<StepKind> = new Set(['read', 'search', 'think'])
export const CHAIN_KEEP = 12
const FOLD_NOUN: Partial<Record<StepKind, [string, string]>> = {
  shell: ['command', 'commands'],
  read: ['read', 'reads'],
  search: ['search', 'searches'],
  tool: ['tool call', 'tool calls'],
  think: ['thought', 'thoughts'],
  system: ['system event', 'system events']
}

export function isCompaction(event: TaskEvent): boolean {
  return event.category === 'system' && event.text === CONTEXT_COMPACTED
}

export function userTurnPrefix(event: TaskEvent): string | undefined {
  return event.category === 'system' && event.stream === 'system' ? USER_TURN.exec(event.text)?.[0] : undefined
}

export function isToolResult(event: TaskEvent): boolean {
  return event.category === 'tool_result' || event.id.startsWith('tool-result:')
}

export function isMcpTool(event: TaskEvent): boolean {
  return event.category === 'tool_use' && MCP_TOOL_NAME.test(event.text)
}

const MCP_NAME = /^(?:mcp__(.+?)__|([\w-]+)\/)(.+)$/

export function toolName(name: string): { server?: string; tool: string } {
  const match = MCP_NAME.exec(name)
  if (!match) return { tool: name }
  const words = (text: string): string => text.replace(/^anvil_/, '').replace(/[_-]+/g, ' ')
  const server = words(match[1] ?? match[2])
  return { server: server[0].toUpperCase() + server.slice(1), tool: words(match[3]) }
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

const toolKinds = new WeakMap<TaskEvent, StepKind>()

export function toolUseKind(use: TaskEvent): StepKind {
  let kind = toolKinds.get(use)
  if (!kind) toolKinds.set(use, kind = toolKind(firstLine(use.text), isMcpTool(use), !!use.edits?.length))
  return kind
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

export function isChainRow(row: Row): boolean {
  if (row.kind === 'tool') return true
  return rowStepKind(row) !== 'msg' && !userTurnPrefix(row.event) && !isCompaction(row.event)
}

export function isStepRow(row: Row): boolean {
  if (row.kind === 'tool' || row.event.category === 'tool_use') return true
  return row.event.category === 'thinking' || row.event.category === 'error'
}

export function isFailedRow(row: Row): boolean {
  return row.permission === 'cancelled' || (row.kind === 'tool' ? row.result : row.event).category === 'error'
}

function hasMedia(row: Row): boolean {
  return !!(row.kind === 'tool' ? row.use.media?.length || row.result.media?.length : row.event.media?.length)
}

function sharesNode(row: Row, first: Row): boolean {
  const kind = rowStepKind(row)
  return SHARED_KINDS.has(kind) && kind === rowStepKind(first) && rowHead(row).workerId === rowHead(first).workerId
    && [row, first].every((candidate) => !candidate.permission && !isFailedRow(candidate) && !hasMedia(candidate))
}

export function foldLabel(rows: readonly Row[]): string {
  const counts = new Map<StepKind, number>()
  for (const row of rows) {
    const step = rowStepKind(row)
    const kind = step === 'mcp' ? 'tool' : step
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const last: StepKind[] = ['think', 'system']
  const kinds = [...counts.keys()].sort((a, b) => last.indexOf(a) - last.indexOf(b))
  return kinds.map((kind) => {
    const count = counts.get(kind) ?? 0
    const [one, many] = FOLD_NOUN[kind] ?? ['step', 'steps']
    return `${count} ${count === 1 ? one : many}`
  }).join(', ')
}

export function foldStream(rows: readonly Row[], options: { mode: OutputMode; open: ReadonlySet<string>; visibleFrom?: string }): StreamItem[] {
  const items: StreamItem[] = []
  const pushRow = (row: Row): void => { items.push({ type: 'row', key: rowId(row), row }) }
  if (options.mode !== 'focus') {
    rows.forEach(pushRow)
    return items
  }
  const pushFold = (key: string, run: Row[], kind?: StepKind): boolean => {
    const open = options.open.has(key)
    items.push({ type: 'fold', key, rows: run, label: foldLabel(run), open, ...(kind && { kind }) })
    return open
  }
  const pushNode = (node: Row[]): void => {
    if (node.length === 1 || pushFold(`group:${rowId(node[0])}`, node, rowStepKind(node[0]))) node.forEach(pushRow)
  }
  for (let index = 0; index < rows.length;) {
    if (!isChainRow(rows[index])) {
      pushRow(rows[index++])
      continue
    }
    const nodes: Row[][] = []
    for (; index < rows.length && isChainRow(rows[index]); index++) {
      const node = nodes.at(-1)
      if (node && sharesNode(rows[index], node[0])) node.push(rows[index])
      else nodes.push([rows[index]])
    }
    const seen = options.visibleFrom ? nodes.findIndex((node) => node.some((row) => rowId(row) === options.visibleFrom)) : -1
    const cutoff = seen < 0 ? nodes.length - CHAIN_KEEP : Math.min(seen, nodes.length - CHAIN_KEEP)
    let earlier: Row[][] = []
    const flush = (): void => {
      if (earlier.length < 2 || pushFold(`fold:${rowId(earlier[0][0])}`, earlier.flat())) earlier.forEach(pushNode)
      earlier = []
    }
    nodes.forEach((node, position) => {
      if (position < cutoff && !isFailedRow(node[0]) && !hasMedia(node[0])) {
        earlier.push(node)
        return
      }
      flush()
      pushNode(node)
    })
  }
  return items
}

export function chainVisibleFrom(items: readonly StreamItem[]): string | undefined {
  let first: string | undefined
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item.type === 'fold' ? !item.kind : !isChainRow(item.row)) break
    first = rowId(item.type === 'fold' ? item.rows[0] : item.row)
  }
  return first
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
