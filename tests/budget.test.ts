import { expect, test } from 'vitest'
import type { Task } from '@anvil/protocol/types'
import { budgetReason, budgetUsage } from '@anvil/protocol/budget'

test('session counts direct children, separates reported costs from estimates and pauses on missing prices', () => {
  const session = { id: 'session', kind: 'session', totalTokens: 125, costUsd: 0.02, budget: { maxUsd: 0.05 } } as Task
  const task = { id: 'run', parentTaskId: session.id, totalTokens: 10000, costUsd: null } as Task
  const tasks = [session, task, { ...task, id: 'other', parentTaskId: undefined }]
  expect(budgetReason(task, tasks)).toContain('unavailable')
  session.budget!.usdPerMillion = 3
  expect(budgetUsage(session, tasks)).toEqual({ tokens: 10125, reported: 0.02, estimated: 0.03, missing: false })
  expect(budgetReason(task, tasks)).toContain('USD limit')
  task.budget = { maxTokens: 10000 }
  expect(budgetReason(task, tasks)).toContain('Task token limit')
})

test('preparing workers reserve capacity, waiting dependencies do not', () => {
  const session = { id: 'session', kind: 'session', budget: { maxWorkers: 1 } } as Task
  const task = { id: 'run', parentTaskId: session.id, status: 'running', deliveryStatus: 'preparing' } as Task
  const tasks = [task, session, { ...task, id: 'other' }]
  expect(budgetReason(task, tasks)).toBeUndefined()
  expect(budgetReason(task, tasks, new Set(['other']))).toContain('free session worker')
})
