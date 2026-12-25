import { describe, expect, test } from 'vitest'
import { CONTEXT_COMPACTED } from '@anvil/protocol/task-context'
import type { TaskEvent } from '@anvil/protocol/types'
import {
  buildRows, chainVisibleFrom, CHAIN_KEEP, countStepTypes, filterRowsByType, finalResultId, foldContaining, foldLabel, foldStream, rawLines, rowId, rowStepKind, rowStepType, tailLines, toolName,
  type StreamItem
} from '../apps/web/src/components/output-steps'

let clock = 0
const event = (id: string, category: TaskEvent['category'], text: string, patch: Partial<TaskEvent> = {}): TaskEvent => ({
  id, taskId: 't', ts: ++clock, stream: 'stdout', kind: 'output', category, text, ...patch
})
const tool = (id: string, text: string, result = 'ok', patch: Partial<TaskEvent> = {}): TaskEvent[] => [
  event(id, 'tool_use', text, patch),
  event(`tool-result:${id}`, 'tool_result', result)
]
const shape = (items: StreamItem[]) => items.map((item) => item.type === 'fold' ? `fold(${item.label})${item.open ? ':open' : ''}` : item.key)

const prompt = event('m1', 'message', 'I will look at the export route.')
const stream = [
  prompt,
  ...tool('r1', 'Read\nsrc/a.ts'),
  event('th1', 'thinking', 'Considering the parser'),
  ...tool('r2', 'Read\nsrc/b.ts'),
  ...tool('g1', 'Grep\nexportRoute'),
  ...tool('sh1', 'Bash\nnpm test', 'line 1\nline 2\nline 3\nline 4\n'),
  ...tool('e1', 'Edit\nsrc/a.ts', 'ok', { edits: [{ path: 'src/a.ts', additions: 2, deletions: 1, lines: [] } as never] }),
  ...tool('r3', 'Read\nsrc/c.ts'),
  event('m2', 'message', 'Fixed the export route and added tests.')
]

describe('output step chain', () => {
  test('Git commands recorded during automatic commits appear under Shell and count as commands', () => {
    const rows = buildRows([
      event('add', 'system', '$ git add --all', { kind: 'did_not_commit' }),
      event('commit', 'system', '$ git commit -m "Build cinema ticket collection web app"', { kind: 'did_not_commit' }),
      event('note', 'system', 'No commit', { kind: 'did_not_commit' }),
      event('example', 'message', '$ git status')
    ])
    expect(rows.map(rowStepKind)).toEqual(['shell', 'shell', 'note', 'msg'])
    expect(countStepTypes(rows).get('command')).toBe(2)
    expect(filterRowsByType(rows, new Set(['command'])).map(rowId)).toEqual(['note', 'example'])
  })

  test('Focus keeps every step on the chain and lists steps of one kind on a shared node', () => {
    expect(shape(foldStream(buildRows(stream), { mode: 'focus', open: new Set() }))).toEqual(['m1', 'r1', 'th1', 'r2', 'g1', 'sh1', 'e1', 'r3', 'm2'])
    const reads = buildRows([...tool('a', 'Read\nx'), ...tool('b', 'Read\ny'), ...tool('c', 'Bash\nls'), ...tool('d', 'Bash\npwd')])
    expect(shape(foldStream(reads, { mode: 'focus', open: new Set() }))).toEqual(['fold(2 reads)', 'c', 'd'])
    expect(shape(foldStream(reads, { mode: 'focus', open: new Set(['group:a']) }))).toEqual(['fold(2 reads):open', 'a', 'b', 'c', 'd'])
  })

  const commands = (count: number, failed: number[] = []) => buildRows(Array.from({ length: count }, (_, index) => failed.includes(index)
    ? [event(`c${index}`, 'tool_use', 'Bash\nfalse'), event(`tool-result:c${index}`, 'error', 'failed')]
    : tool(`c${index}`, `Bash\necho ${index}`)).flat())

  test('a long run keeps its latest and failed steps behind an earlier-steps node', () => {
    const rows = commands(20, [3])
    const items = foldStream(rows, { mode: 'focus', open: new Set() })
    expect(shape(items)).toEqual(['fold(3 commands)', 'c3', 'fold(4 commands)', ...Array.from({ length: CHAIN_KEEP }, (_, index) => `c${index + 8}`)])
    const opened = foldStream(rows, { mode: 'focus', open: new Set(['fold:c0', 'fold:c4']) })
    expect(shape(opened).filter((key) => !key.startsWith('fold('))).toEqual(rows.map(rowId))
    expect(foldContaining(items, 'tool-result:c5')).toBe('fold:c4')
  })

  test('steps a reader can still see are not folded while the chain grows', () => {
    const before = foldStream(commands(14), { mode: 'focus', open: new Set() })
    expect(shape(before).slice(0, 2)).toEqual(['fold(2 commands)', 'c2'])
    const visibleFrom = chainVisibleFrom(before)
    expect(visibleFrom).toBe('c2')
    expect(shape(foldStream(commands(30), { mode: 'focus', open: new Set(), visibleFrom })).slice(0, 2)).toEqual(['fold(2 commands)', 'c2'])
    expect(chainVisibleFrom(foldStream(buildRows([prompt, ...tool('a', 'Read\nx'), ...tool('b', 'Bash\ny')]), { mode: 'focus', open: new Set() }))).toBe('a')
  })

  test('fold labels count each kind in order of first appearance, with thoughts last', () => {
    const rows = buildRows([...tool('a', 'Read\nx'), ...tool('b', 'Read\ny'), ...tool('c', 'Read\nz'), event('t', 'thinking', 'hmm')])
    expect(foldLabel(rows)).toBe('3 reads, 1 thought')
    expect(foldLabel(buildRows([...tool('g', 'Grep\nx'), ...tool('h', 'Glob\n*.ts')]))).toBe('2 searches')
  })

  test('tool calls fold with the steps around them and count thoughts and system events last', () => {
    const rows = buildRows([event('s', 'system', 'Resumed'), event('t', 'thinking', 'hmm'), ...tool('a', 'mcp__browser__snapshot\nList'), ...tool('b', 'anvil_browser/browser_open\n{}')])
    expect(foldLabel(rows)).toBe('2 tool calls, 1 thought, 1 system event')
  })

  test('a context compaction splits the run and stays visible', () => {
    const rows = buildRows([...tool('a', 'Read\nx'), ...tool('b', 'Read\ny'), event('compact', 'system', CONTEXT_COMPACTED), ...tool('c', 'Read\nz'), ...tool('d', 'Read\nw')])
    expect(shape(foldStream(rows, { mode: 'focus', open: new Set() }))).toEqual(['fold(2 reads)', 'compact', 'fold(2 reads)'])
  })

  test('MCP names read as a server and a tool', () => {
    expect(toolName('mcp__browser__take_snapshot')).toEqual({ server: 'Browser', tool: 'take snapshot' })
    expect(toolName('anvil_issue_tracker/anvil_get_plan')).toEqual({ server: 'Issue tracker', tool: 'get plan' })
    expect(toolName('TodoWrite')).toEqual({ tool: 'TodoWrite' })
  })

  test('All steps shows every row unfolded in time order', () => {
    const rows = buildRows(stream)
    expect(shape(foldStream(rows, { mode: 'all', open: new Set() }))).toEqual(rows.map(rowId))
  })

  test('failed and permission steps keep a node of their own', () => {
    const rows = buildRows([
      ...tool('a', 'Read\nx'),
      event('b', 'tool_use', 'Read\ny'), event('tool-result:b', 'error', 'ENOENT'),
      ...tool('e', 'Read\nv'),
      event('perm', 'system', 'Allowed tool permission: Read'),
      ...tool('f', 'Read\nu'),
      ...tool('g', 'Read\nt')
    ])
    expect(shape(foldStream(rows, { mode: 'focus', open: new Set() }))).toEqual(['a', 'b', 'e', 'fold(2 reads)'])
  })

  test('shared nodes break across crew workers', () => {
    const rows = buildRows([...tool('a', 'Read\nx'), ...tool('b', 'Read\ny', 'ok', { workerId: 'w2' }), ...tool('c', 'Read\nz', 'ok', { workerId: 'w2' })])
    expect(shape(foldStream(rows, { mode: 'focus', open: new Set() }))).toEqual(['a', 'fold(2 reads)'])
  })
})

describe('output type chips', () => {
  test('rows map onto chip types and counts', () => {
    const rows = buildRows([...stream, event('x', 'error', 'boom'), ...tool('mcp', 'anvil_issue_tracker/anvil_get_plan\n{}')])
    expect(rows.map(rowStepType)).toEqual(['message', 'read', 'thought', 'read', 'search', 'command', 'edit', 'read', 'message', 'error', 'mcp'])
    expect(Object.fromEntries(countStepTypes(rows))).toEqual({ message: 2, read: 3, thought: 1, search: 1, command: 1, edit: 1, error: 1, mcp: 1 })
  })

  test('hiding a type removes its rows without reordering the rest', () => {
    const rows = buildRows(stream)
    expect(filterRowsByType(rows, new Set(['read', 'thought'])).map(rowId)).toEqual(['m1', 'g1', 'sh1', 'e1', 'm2'])
    expect(filterRowsByType(rows, new Set()).map(rowId)).toEqual(rows.map(rowId))
  })
})

describe('output stream helpers', () => {
  test('the final assistant message is the result only once the task stops', () => {
    const rows = buildRows([...stream, event('done', 'system', 'Task finished')])
    expect(finalResultId(rows, false)).toBe('m2')
    expect(finalResultId(rows, true)).toBeNull()
    expect(finalResultId(buildRows([prompt, ...tool('z', 'Bash\nls')]), false)).toBeNull()
  })

  test('command tails show the last lines and count what came before', () => {
    expect(tailLines('line 1\nline 2\nline 3\nline 4\n', 3)).toEqual({ lines: ['line 2', 'line 3', 'line 4'], hidden: 1 })
    expect(tailLines('only', 3)).toEqual({ lines: ['only'], hidden: 0 })
    expect(tailLines('  \n', 3)).toEqual({ lines: [], hidden: 0 })
  })

  test('raw lines keep every event in order with its category', () => {
    const lines = rawLines([prompt, ...tool('mcp', 'anvil_browser/browser_open\n{}'), event('nc', 'system', 'No commit', { kind: 'did_not_commit' })])
    expect(lines.map((line) => [line.id, line.label])).toEqual([['m1', 'message'], ['mcp', 'mcp_tool'], ['tool-result:mcp', 'tool_result'], ['nc', 'system.did_not_commit']])
  })
})
