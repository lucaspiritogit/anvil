import type { Task } from '@anvil/protocol/types'
import type { CenterView, TaskPanel } from '../state/store'
import { dismissToast, showToast, useToasts } from '../state/toasts'
import { taskName } from '../task-name'

export function sessionRunAttention(task: Task, now = Date.now()) {
  if ((task.triage?.snoozedUntil ?? 0) > now) return undefined
  if (!task.parentTaskId || task.settledAt !== undefined || task.status === 'cancelled') return
  if (task.status === 'pending' && task.factoryRun?.waitingFor) return 'needs-input'
  if (task.status === 'failed') return 'failed'
  if (task.status !== 'succeeded') return
  if (task.deliveryStatus === 'failed' || task.deliveryStatus === 'agent_failed') return 'failed'
  if (task.deliveryStatus === 'reviewable') return 'review'
}

interface NotificationState {
  activeWorkspaceId: string | null
  tasks: Task[]
  view: CenterView
  openTask: (id: string, panel?: TaskPanel) => Promise<void>
}

const prefix = 'session-run:'

export function notifySessionRuns(current: NotificationState, previous: NotificationState) {
  if (current.tasks === previous.tasks && current.view === previous.view && current.activeWorkspaceId === previous.activeWorkspaceId) return
  const { openTask } = current
  const active = current.view.kind === 'task' ? current.view.taskId : undefined
  const tasks = new Map(current.tasks.map(task => [task.id, task]))
  const visible = (task: Task) => {
    if (task.workspaceId !== current.activeWorkspaceId || !task.parentTaskId || task.id === active || task.parentTaskId === active) return false
    const parent = tasks.get(task.parentTaskId)
    return parent?.kind === 'session' && parent.settledAt === undefined
  }
  for (const toast of useToasts.getState().toasts) {
    if (!toast.id.startsWith(prefix)) continue
    const task = tasks.get(toast.id.slice(prefix.length))
    if (!task || !visible(task) || !sessionRunAttention(task)) dismissToast(toast.id)
  }
  if (current.activeWorkspaceId !== previous.activeWorkspaceId || current.tasks === previous.tasks) return
  const before = new Map(previous.tasks.map(task => [task.id, task]))
  for (const task of current.tasks) {
    const prior = before.get(task.id)
    if (!prior || prior === task || prior.settledAt !== undefined || !visible(task)) continue
    const attention = sessionRunAttention(task)
    if (!attention || attention === sessionRunAttention(prior)) continue
    const review = attention === 'review'
    const title = review ? 'Run ready for review' : attention === 'failed' ? 'Run failed' : 'Run needs your input'
    showToast({
      id: prefix + task.id,
      title,
      body: taskName(task),
      actions: [{
        label: review ? 'Review changes' : 'Open run',
        onClick: () => { void openTask(task.id, review ? 'changes' : 'output') }
      }]
    })
  }
}
