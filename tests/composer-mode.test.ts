import { expect, test, vi } from 'vitest'
import { composerModeInput } from '../apps/web/src/components/ComposerMode'
import { useStore } from '../apps/web/src/state/store'

test('session modes apply to each message and never leak onto direct tasks', () => {
  expect(composerModeInput('auto', true)).toEqual({ sessionMode: 'auto' })
  expect(composerModeInput('chat', true)).toEqual({ sessionMode: 'chat' })
  expect(composerModeInput('factory:chat', true)).toEqual({ sessionMode: 'factory', factoryId: 'chat' })
  expect(composerModeInput('auto', false)).toEqual({})
  expect(composerModeInput('factory:auto', false)).toEqual({ factoryId: 'auto' })
})

test('session creation, queued messages and direct child tasks forward independent routing choices', async () => {
  const start = vi.fn(async () => ({ id: 'created' }))
  const steer = vi.fn()
  vi.stubGlobal('window', { anvil: { tasks: { start, steer } } })
  const original = useStore.getState()
  try {
    useStore.setState({ ready: true, activeWorkspaceId: 'workspace' })
    const state = useStore.getState()
    await state.startTask({ agentId: 'codex', kind: 'session', prompt: 'Discuss', ...composerModeInput('chat', true) })
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', sessionMode: 'chat' }))
    await state.steerTask('created', 'Implement', 'queue', composerModeInput('factory:build', true))
    expect(steer).toHaveBeenCalledWith({ taskId: 'created', message: 'Implement', mode: 'queue', sessionMode: 'factory', factoryId: 'build' })
    await state.startTask({ agentId: 'codex', parentTaskId: 'created', prompt: 'Review', ...composerModeInput('factory:review', false) })
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ parentTaskId: 'created', factoryId: 'review' }))
    expect(start).not.toHaveBeenLastCalledWith(expect.objectContaining({ sessionMode: expect.anything() }))
  } finally {
    useStore.setState(original)
    vi.unstubAllGlobals()
  }
})
