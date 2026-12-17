import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import type { FactoryExecution } from '@anvil/protocol/factories'
import { appendQuote, formatMemory, memoryEntries, serializeMemory } from '@anvil/protocol/session-memory'
import { factoryPipeline, trackFactoryAttempts } from '../apps/server/src/tasks/factory-pipeline'
import type { TaskContext } from '../apps/server/src/tasks/context'
import { canRetryStage } from '../apps/web/src/components/retry-stage'

test('tracks stage usage independently across failures and retries without attributing wait time', () => {
  const blueprint = { worker: 'router', start: { to: 'build' }, stages: { build: { worker: 'coder', prompt: 'Implement', to: 'end' } } }
  const run = { id: 'f', name: 'Factory', revision: 'original', stage: 'build' }
  let factory: FactoryExecution = { blueprint, run, history: ['plan: accepted'], workers: {}, answered: [], steps: 0 }
  const agents = new EventEmitter()
  const task = { factoryRun: run, totalTokens: 10, agentLabel: 'Codex', model: 'small' }
  const store = {
    getTask: () => task, getTaskExecution: () => ({ factory }),
    saveTaskExecution: (state: { factory: FactoryExecution }) => { factory = state.factory }
  }
  trackFactoryAttempts(store as unknown as TaskContext['store'], agents as TaskContext['agentProcesses'], vi.fn())
  const clock = vi.spyOn(Date, 'now')
  try {
    clock.mockReturnValue(100)
    agents.emit('turn-start', { taskId: 'task' })
    task.totalTokens = 32
    clock.mockReturnValue(140)
    agents.emit('exit', { taskId: 'task', code: 1 })
    clock.mockReturnValue(900)
    agents.emit('turn-start', { taskId: 'task' })
    task.totalTokens = 68
    clock.mockReturnValue(960)
    agents.emit('exit', { taskId: 'task', code: 0, cancelled: false })
    const pipeline = factoryPipeline(factory)
    expect(pipeline.attempts).toMatchObject([
      { startedAt: 100, endedAt: 140, failed: true, tokens: 22, historyIndex: 1 },
      { startedAt: 900, endedAt: 960, failed: false, tokens: 36, model: 'small' }
    ])
    expect(pipeline.stages).toMatchObject([{ worker: 'coder', prompt: 'Implement' }])
    expect(canRetryStage({ status: 'failed', factoryRun: run } as Task)).toBe(true)
    expect(canRetryStage({ status: 'pending', factoryRun: run, error: 'Lost connection' } as Task)).toBe(true)
    expect(canRetryStage({ status: 'pending', factoryRun: run, error: 'Budget paused · tokens' } as Task)).toBe(false)
    expect(canRetryStage({ status: 'failed', factoryRun: { ...run, waitingFor: 'Approve?' } } as Task)).toBe(false)
  } finally {
    clock.mockRestore()
  }
})

test('structured memory preserves provenance, prioritizes pins, and keeps user quotes verbatim', () => {
  const notes = serializeMemory([
    ...memoryEntries('Original\nnotes'),
    { text: 'Avoid migrations', category: 'Constraint', pinned: true, source: 'User' },
    { text: 'Review scope', category: 'Open question', pinned: false, source: 'Agent suggestion' }
  ])
  expect(formatMemory(notes)).toMatch(/^\[Pinned · Constraint · User\] Avoid migrations/)
  expect(formatMemory(notes)).toContain('[Open question · Agent suggestion] Review scope')
  const next = appendQuote(notes, 'Only tests\nplease')
  expect(appendQuote(next, 'Only tests\nplease')).toBe(next)
  expect(memoryEntries(next).at(-1)).toMatchObject({ source: 'User quote', text: 'Only tests\nplease' })
  expect(memoryEntries(next)[0].text).toEqual('Original\nnotes')
  expect(serializeMemory([])).toBe('')
})
