import { describe, expect, test } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import { formatTokensCompact, taskTokenTotal } from '../apps/web/src/format'
import { taskBreadcrumb } from '../apps/web/src/components/task-header'

const makeTask = (id: string, patch: Partial<Task> = {}): Task => ({
  workspaceId: 'ws-1', id, projectId: 'proj-a', title: `Task ${id}`, prompt: `Prompt for ${id}`,
  agentId: 'codex', agentLabel: 'Codex', cwd: '/tmp/proj-a', status: 'succeeded', deliveryStatus: 'no_changes',
  startedAt: 100, endedAt: 200, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0,
  filesChanged: 0, additions: 0, deletions: 0, ...patch
})

describe('formatTokensCompact', () => {
  test('keeps three significant digits with lowercase thousands', () => {
    expect(formatTokensCompact(0)).toBe('0')
    expect(formatTokensCompact(842)).toBe('842')
    expect(formatTokensCompact(1_000)).toBe('1k')
    expect(formatTokensCompact(13_842)).toBe('13.8k')
    expect(formatTokensCompact(138_420)).toBe('138k')
    expect(formatTokensCompact(1_384_200)).toBe('1.38M')
    expect(formatTokensCompact(2_000_000_000)).toBe('2B')
  })

  test('treats invalid values as zero', () => {
    expect(formatTokensCompact(-5)).toBe('0')
    expect(formatTokensCompact(Number.NaN)).toBe('0')
  })

  test('totals input and output tokens', () => {
    expect(taskTokenTotal({ inputTokens: 1_200_000, outputTokens: 184_200 })).toBe(1_384_200)
  })
})

describe('taskBreadcrumb', () => {
  const session = makeTask('s', { kind: 'session', title: 'UI polish' })

  test('sessions show only the project', () => {
    expect(taskBreadcrumb(session, [session], 'Anvil')).toEqual({ project: 'Anvil', tail: { kind: 'none' } })
  })

  test('child tasks link to their parent session', () => {
    const child = makeTask('c', { parentTaskId: 's' })
    expect(taskBreadcrumb(child, [session, child], 'Anvil').tail).toEqual({ kind: 'session', id: 's', title: 'UI polish' })
  })

  test('tasks without a live parent session are standalone', () => {
    const archived = makeTask('a', { kind: 'session', settledAt: 5 })
    expect(taskBreadcrumb(makeTask('t'), [], 'Anvil').tail).toEqual({ kind: 'standalone' })
    expect(taskBreadcrumb(makeTask('t', { parentTaskId: 'missing' }), [], 'Anvil').tail).toEqual({ kind: 'standalone' })
    expect(taskBreadcrumb(makeTask('t', { parentTaskId: 'a' }), [archived], 'Anvil').tail).toEqual({ kind: 'standalone' })
    expect(taskBreadcrumb(makeTask('t', { parentTaskId: 'p' }), [makeTask('p')], 'Anvil').tail).toEqual({ kind: 'standalone' })
  })
})
