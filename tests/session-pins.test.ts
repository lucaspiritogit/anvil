import { expect, test } from 'vitest'
import { DEFAULT_KEYBINDINGS, normalizeKeybindings, SHORTCUTS } from '@anvil/protocol/keybindings'
import type { Task } from '@anvil/protocol/types'
import { activePins } from '../apps/web/src/state/session-pins'

const task = (id: string, changes: Partial<Task> = {}): Task => ({
  id, agentId: 'codex', agentLabel: 'Codex', title: id, cwd: '.', prompt: '', workspaceId: 'ws',
  status: 'succeeded', startedAt: 10, deliveryStatus: 'no_changes', inputTokens: 0, outputTokens: 0,
  cachedTokens: 0, totalTokens: 0, costUsd: null, filesChanged: 0, additions: 0, deletions: 0, ...changes
})
test('fills new shortcuts in old profiles and only activates pins for open sessions', () => {
  expect(normalizeKeybindings({ focusTaskComposer: 'Mod+G' })).toMatchObject({ focusTaskComposer: 'Mod+G', palette: 'Mod+K', pin9: 'Mod+9' })
  expect(new Set(Object.values(DEFAULT_KEYBINDINGS)).size).toBe(SHORTCUTS.length)
  expect(activePins(['stale', 'closed', 'task', 'open'], [task('closed', { kind: 'session', settledAt: 1 }), task('open', { kind: 'session' }), task('task')])).toEqual(['open'])
})
