import { describe, expect, test } from 'vitest'
import { CONTEXT_COMPACTED } from '@anvil/protocol/task-context'
import type { TaskEvent } from '@anvil/protocol/types'
import { analyzeContext, contextPercent, mergeTaskEvents } from '../apps/web/src/components/context-view'

let sequence = 0
const event = (category: TaskEvent['category'], text: string, patch: Partial<TaskEvent> = {}): TaskEvent => ({
  id: `event-${++sequence}`, sequence, taskId: 'task', ts: sequence * 1000, kind: 'output', stream: 'stdout', category, text, ...patch
})
const compaction = (): TaskEvent => event('system', CONTEXT_COMPACTED, { stream: 'system' })
const analyze = (events: TaskEvent[], patch: Partial<Parameters<typeof analyzeContext>[0]> = {}) =>
  analyzeContext({ events, prompt: '', complete: true, contextUsed: 10_000, contextSize: 100_000, ...patch })
const tokens = (result: ReturnType<typeof analyzeContext>): Record<string, number> =>
  Object.fromEntries(result.parts.map((part) => [part.key, part.tokens]))

describe('analyzeContext', () => {
  test('leaves the breakdown out when no total was measured', () => {
    for (const contextUsed of [null, undefined, Number.NaN]) {
      const result = analyze([event('message', 'a'.repeat(400))], { contextUsed, contextSize: null })
      expect(result).toMatchObject({ used: null, size: null, parts: [], other: 0, scaled: false })
      expect(contextPercent(result.used, result.size)).toBeNull()
    }
    expect(analyze([], { contextUsed: null })).toMatchObject({ parts: [], largest: [], growth: [] })
  })

  test('keeps the measured total when the window size is unknown', () => {
    const result = analyze([event('message', 'a'.repeat(400))], { contextSize: null })
    expect(result).toMatchObject({ used: 10_000, size: null, other: 9_900 })
    expect(contextPercent(result.used, result.size)).toBeNull()
    expect(contextPercent(25_000, 100_000)).toBe(25)
  })

  test('sorts each kind of event into its part and leaves the rest as a remainder', () => {
    const result = analyze([
      event('system', 'You (steered):\n' + 'u'.repeat(40), { kind: 'delivery', stream: 'system' }),
      event('system', 'Preparing worktree', { kind: 'delivery', stream: 'system' }),
      event('thinking', 't'.repeat(80)),
      event('tool_use', 'Read\n' + 'r'.repeat(35), { id: 'tool-use:1' }),
      event('tool_use', 'Bash\n' + 's'.repeat(35), { id: 'tool-use:2' }),
      event('tool_result', 'r'.repeat(400), { id: 'tool-result:1' }),
      event('error', 's'.repeat(800), { id: 'tool-result:2', stream: 'stderr' }),
      event('tool_use', 'mcp__docs__read\n' + 'm'.repeat(24)),
      event('tool_use', 'Edit\n' + 'e'.repeat(35), { edits: [{ path: 'a.ts', additions: 1, deletions: 0, hunks: 'h'.repeat(40) }] }),
      event('message', 'm'.repeat(40)),
      event('error', 'process warning', { stream: 'stderr' }),
      event('message', 'worker text', { workerId: 'builder' })
    ], { prompt: 'p'.repeat(40) })
    expect(tokens(result)).toEqual({ user: 20, thinking: 20, read: 110, shell: 210, tool: 10, edit: 20, reply: 10 })
    expect(result.other).toBe(10_000 - 400)
    expect(result.largest[0]).toMatchObject({ key: 'shell', eventId: 'tool-use:2', tokens: 210 })
  })

  test('joins streamed text into one item', () => {
    const chunks = [event('message', 'First '), event('message', 'second')]
    const result = analyze([...chunks, event('tool_use', 'Read\na.ts'), event('message', 'Next')])
    expect(result.largest.filter((item) => item.key === 'reply')).toHaveLength(2)
    expect(result.largest.find((item) => item.label === 'First')?.eventId).toBe(chunks[0].id)
  })

  test('counts images only when their size is known', () => {
    const media = { id: 'a', mimeType: 'image/png' as const, bytes: 10, source: 'browser_screenshot' }
    const use = (size: object): TaskEvent => event('tool_use', 'Shot', { media: [{ ...media, ...size }] })
    expect(tokens(analyze([use({ width: 750, height: 100 })])).image).toBe(100)
    expect(tokens(analyze([use({ width: 9000, height: 9000 })])).image).toBe(1600)
    expect(tokens(analyze([use({})])).image).toBeUndefined()
  })

  test('counts only what came after the last compaction', () => {
    const result = analyze([event('message', 'a'.repeat(4000)), compaction(), event('message', 'b'.repeat(400))], { prompt: 'p'.repeat(400) })
    expect(tokens(result)).toEqual({ reply: 100 })
    expect(result).toMatchObject({ compacted: true, partial: false, other: 9_900 })
    expect(result.growth.map((point) => point.tokens)).toEqual([1100, 1100, 0, 100])
    expect(result.growth.map((point) => Boolean(point.compacted))).toEqual([false, false, true, false])
  })

  test('scales estimates down so they never exceed the measured total', () => {
    const result = analyze([event('message', 'a'.repeat(4000)), event('thinking', 'b'.repeat(8000))], { contextUsed: 1000 })
    expect(result.scaled).toBe(true)
    expect(tokens(result)).toEqual({ reply: 333, thinking: 666 })
    expect(result.other).toBe(1)
    expect(result.largest.map((item) => item.tokens)).toEqual([666, 333])
    expect(analyze([event('message', 'text')], { contextUsed: 0 })).toMatchObject({ parts: [], other: 0, largest: [] })
  })

  test('marks a history without its start as partial unless a compaction covers the gap', () => {
    expect(analyze([event('message', 'text')], { complete: false, prompt: 'hidden' })).toMatchObject({ partial: true })
    expect(tokens(analyze([event('message', 'text')], { complete: false, prompt: 'hidden' })).user).toBeUndefined()
    expect(analyze([compaction(), event('message', 'text')], { complete: false }).partial).toBe(false)
  })

  test('samples long histories but keeps every compaction', () => {
    const events = Array.from({ length: 2000 }, (_, index) => index === 999 ? compaction() : event('message', 'text'))
    const { growth } = analyze(events)
    expect(growth.length).toBeLessThan(200)
    expect(growth.filter((point) => point.compacted)).toHaveLength(1)
    expect(growth.at(-1)?.tokens).toBe(1000)
  })
})

test('live events replace saved ones in place', () => {
  const saved = [event('tool_use', 'Read'), event('message', 'done')]
  const merged = mergeTaskEvents(saved, [{ ...saved[0], text: 'Read\nfull.ts', sequence: undefined }, event('message', 'new')])
  expect(merged.map((item) => item.text)).toEqual(['Read\nfull.ts', 'done', 'new'])
})
