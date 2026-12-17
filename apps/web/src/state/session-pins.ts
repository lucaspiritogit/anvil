import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Task } from '@anvil/protocol/types'

export function activePins(ids: readonly string[], tasks: readonly Task[]) {
  const sessions = new Set(tasks.filter(task => task.kind === 'session' && task.settledAt === undefined).map(task => task.id))
  return ids.filter(id => sessions.has(id)).slice(0, 9)
}

type Pins = {
  byWorkspace: Record<string, string[]>
  toggle: (task: Task, tasks: Task[]) => void
}

export const useSessionPins = create<Pins>()(persist((set) => ({
  byWorkspace: {},
  toggle: (task, tasks) => set(state => {
    const pins = activePins(state.byWorkspace[task.workspaceId] ?? [], tasks)
    const next = pins.includes(task.id) ? pins.filter(id => id !== task.id) : [...pins, task.id]
    return { byWorkspace: { ...state.byWorkspace, [task.workspaceId]: next.slice(0, 9) } }
  })
}), { name: 'anvil.session-pins' }))
