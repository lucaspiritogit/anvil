import { afterEach, expect, test, vi } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import { notifySessionRuns, sessionRunAttention } from '../apps/web/src/components/session-notifications'
import { useToasts } from '../apps/web/src/state/toasts'
import type { CenterView } from '../apps/web/src/state/store'

const session = { workspaceId: 'ws', id: 'session', kind: 'session' } as Task
const running = { workspaceId: 'ws', parentTaskId: 'session', id: 'run', title: 'Fix parser', status: 'running', deliveryStatus: 'working' } as Task
const gate: Task = { ...running, status: 'pending', factoryRun: { id: 'f', revision: 'r', name: 'Factory', stage: 'plan', waitingFor: 'Proceed?' } }
const review: Task = { ...running, status: 'succeeded', deliveryStatus: 'reviewable' }
const openTask = vi.fn(async () => {})
const toasts = () => useToasts.getState().toasts
function state(task: Task, view: CenterView = { kind: 'home' }) {
  return { activeWorkspaceId: 'ws', view, tasks: [session, task], openTask }
}

afterEach(() => {
  useToasts.getState().clear()
  openTask.mockClear()
})

test('only real child decisions, failures and reviewable results require attention', () => {
  expect(sessionRunAttention(gate)).toBe('needs-input')
  expect(sessionRunAttention({ ...running, status: 'failed' })).toBe('failed')
  expect(sessionRunAttention({ ...review, deliveryStatus: 'failed' })).toBe('failed')
  expect(sessionRunAttention(review)).toBe('review')
  expect(sessionRunAttention({ ...gate, status: 'running' })).toBeUndefined()
  expect(sessionRunAttention({ ...gate, status: 'cancelled' })).toBeUndefined()
  expect(sessionRunAttention({ ...gate, settledAt: 123 })).toBeUndefined()
  expect(sessionRunAttention({ ...review, parentTaskId: undefined })).toBeUndefined()
  expect(sessionRunAttention({ ...review, lastMessage: 'Done?', deliveryStatus: 'no_changes' })).toBeUndefined()
})

test('alerts once per transition, clears resolved gates and opens the correct review', () => {
  notifySessionRuns(state(gate), state(running))
  expect(toasts().map(t => t.title)).toEqual(['Run needs your input'])
  const first = toasts()[0]
  notifySessionRuns(state({ ...gate, totalTokens: 100 }), state(gate))
  expect(toasts()[0]).toBe(first)
  notifySessionRuns(state(running), state(gate))
  expect(toasts()).toHaveLength(0)
  notifySessionRuns(state(review), state(running))
  expect(toasts().map(t => t.title)).toEqual(['Run ready for review'])
  toasts()[0].actions![0].onClick()
  expect(openTask).toHaveBeenCalledWith('run', 'changes')
  notifySessionRuns(state(review, { kind: 'task', taskId: 'run' }), state(review))
  expect(toasts()).toHaveLength(0)
})

test('ignores initial data, visible sessions, workspace switches and non-session parents', () => {
  notifySessionRuns(state(review), { ...state(running), tasks: [] })
  notifySessionRuns(state(gate, { kind: 'task', taskId: 'session' }), state(running))
  notifySessionRuns(state(gate), { ...state(running), activeWorkspaceId: 'other' })
  notifySessionRuns({ ...state(review), tasks: [review] }, state(running))
  expect(toasts()).toHaveLength(0)
})
