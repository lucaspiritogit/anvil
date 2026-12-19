import { describe, expect, test } from 'vitest'
import type { TaskEvent } from '@anvil/protocol/types'
import {
  buildRows, countStepTypes, filterRowsByType, finalResultId, foldContaining, foldLabel, foldStream, rawLines, rowId, rowStepKind, rowStepType, tailLines,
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

describe('output step folding', () => {
  test('completed commands group separately, leaving unpaired and failed tools visible', () => {
    const rows = buildRows([
      ...tool('a', 'Read\na'), ...tool('b', 'Read\nb'),
      ...tool('c', 'Bash\nls'), ...tool('d', 'Shell\npwd'),
      event('e', 'tool_use', 'Shell\nnpm test'), event('tool-result:e', 'error', 'failed'),
      event('f', 'tool_use', 'Read\nx'), event('g', 'tool_use', 'Read\ny')
    ])
    const items = foldStream(rows, { mode: 'focus', open: new Set(['fold:c']) })
    expect(shape(items)).toEqual(['fold(2 reads)', 'fold(2 commands):open', 'c', 'd', 'e', 'f', 'g'])
  })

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

  test('Focus folds runs of routine steps into one labelled line and keeps order', () => {
    const items = foldStream(buildRows(stream), { mode: 'focus', open: new Set() })
    expect(shape(items)).toEqual(['m1', 'fold(2 reads, 1 thought, 1 search)', 'sh1', 'e1', 'r3', 'm2'])
  })

  test('fold labels count each kind in order of first appearance', () => {
    const rows = buildRows([...tool('a', 'Read\nx'), ...tool('b', 'Read\ny'), ...tool('c', 'Read\nz'), event('t', 'thinking', 'hmm')])
    expect(foldLabel(rows)).toBe('3 reads, 1 thought')
    expect(foldLabel(buildRows([...tool('g', 'Grep\nx'), ...tool('h', 'Glob\n*.ts')]))).toBe('2 searches')
  })

  test('a single routine step is not folded', () => {
    const items = foldStream(buildRows([prompt, ...tool('solo', 'Read\nsrc/a.ts'), event('m3', 'message', 'done')]), { mode: 'focus', open: new Set() })
    expect(shape(items)).toEqual(['m1', 'solo', 'm3'])
  })

  test('an open fold keeps its summary line and lists its steps in place', () => {
    const rows = buildRows(stream)
    const closed = foldStream(rows, { mode: 'focus', open: new Set() })
    const fold = closed.find((item) => item.type === 'fold')!
    const opened = foldStream(rows, { mode: 'focus', open: new Set([fold.key]) })
    expect(shape(opened).slice(0, 6)).toEqual(['m1', 'fold(2 reads, 1 thought, 1 search):open', 'r1', 'th1', 'r2', 'g1'])
  })

  test('All steps shows every row unfolded in time order', () => {
    const rows = buildRows(stream)
    expect(shape(foldStream(rows, { mode: 'all', open: new Set() }))).toEqual(rows.map(rowId))
  })

  test('failures, permissions, pending and live tail steps stay visible', () => {
    const rows = buildRows([
      ...tool('a', 'Read\nx'),
      event('b', 'tool_use', 'Read\ny'), event('tool-result:b', 'error', 'ENOENT'),
      ...tool('c', 'Read\nz'),
      event('d', 'tool_use', 'Read\nw'), event('tool-result:d', 'tool_result', ''),
      ...tool('e', 'Read\nv'),
      event('perm', 'system', 'Allowed tool permission: Read'),
      ...tool('f', 'Read\nu'),
      ...tool('g', 'Read\nt')
    ])
    expect(shape(foldStream(rows, { mode: 'focus', open: new Set() }))).toEqual(['a', 'b', 'c', 'd', 'e', 'fold(2 reads)'])
    expect(shape(foldStream(rows, { mode: 'focus', open: new Set(), live: true }))).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
  })

  test('runs break across crew workers', () => {
    const rows = buildRows([...tool('a', 'Read\nx'), ...tool('b', 'Read\ny', 'ok', { workerId: 'w2' }), ...tool('c', 'Read\nz', 'ok', { workerId: 'w2' })])
    expect(shape(foldStream(rows, { mode: 'focus', open: new Set() }))).toEqual(['a', 'fold(2 reads)'])
  })

  test('foldContaining finds the closed fold that hides an event', () => {
    const items = foldStream(buildRows(stream), { mode: 'focus', open: new Set() })
    expect(foldContaining(items, 'tool-result:r2')).toBe('fold:r1')
    expect(foldContaining(items, 'sh1')).toBeNull()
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
