import { budgetReason } from '@anvil/protocol/budget'
import type { Task } from '@anvil/protocol/types'
import type { Store } from '../store'

const reservations = new WeakMap<Store, Set<string>>()

export function budgetBlock(store: Store, task: Task, starting?: Set<string>) {
  if (starting) reservations.set(store, starting)
  const parentBudget = task.parentTaskId && store.getTask(task.parentTaskId)?.budget
  const reason = task.budget || parentBudget ? budgetReason(task, store.getTasks(task.workspaceId), reservations.get(store)) : undefined
  if (starting) {
    const state = store.getTaskExecution(task.id)
    if (state && Boolean(state.budgetQueued) !== Boolean(reason)) {
      store.saveTaskExecution({ ...state, budgetQueued: reason ? true : undefined })
    }
  }
  return reason
}

export function requireBudget(store: Store, task: Task) {
  const reason = budgetBlock(store, task)
  if (reason) throw Error('Budget paused · ' + reason)
}
