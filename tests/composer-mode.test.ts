import { expect, test, vi } from 'vitest'
import { checkoutChoices } from '../apps/web/src/components/new-task-checkout'
import { parse } from 'yaml'
import { setFactoryDescription } from '../apps/web/src/components/factory-models'
import { composerModeInput, factoryOptionDescription } from '../apps/web/src/components/ComposerMode'
import { useStore } from '../apps/web/src/state/store'

test('new folders default to an isolated task without requesting a branch that does not exist yet', () => {
  const folder = { isRepository: false, repoRoot: null, gitAvailable: true, pathExists: true }
  const choices = checkoutChoices(null, folder)
  expect(choices.map((choice) => choice.mode)).toEqual(['worktree', 'local'])
  expect(choices[0]).not.toHaveProperty('startBase')
  expect(checkoutChoices(null, { ...folder, gitAvailable: false }).map((choice) => choice.mode)).toEqual(['local'])
  expect(checkoutChoices(null, undefined, false).map((choice) => choice.mode)).toEqual(['local'])
})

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

test('workflow description edits preserve the blueprint and inform the factory override picker', () => {
  const source = 'name: Build\r\nblueprint: { worker: builder }\r\n'
  const description = 'Features: design, build & verify'
  const edited = setFactoryDescription(source, description)
  expect(edited).toContain('\r\n')
  expect(parse(edited)).toEqual({ ...parse(source), description })
  const option = { id: 'build', name: 'Build', stages: 3, description }
  expect(factoryOptionDescription(option, true)).toBe(description + ' · 3 stages · workspace default')
  expect(factoryOptionDescription({ ...option, error: 'Invalid worker' }, true)).toBe('Invalid worker')
  expect(parse(setFactoryDescription(edited, ''))).toEqual(parse(source))
})
