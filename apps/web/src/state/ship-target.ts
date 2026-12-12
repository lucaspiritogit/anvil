import { useEffect } from 'react'
import { create } from 'zustand'
import type { ProjectBranches, Task } from '@anvil/protocol/types'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { useStore } from './store'

const useProjectBranches = create<{ byProject: Record<string, ProjectBranches> }>(() => ({ byProject: {} }))
const loading = new Map<string, Promise<void>>()
let listening = false

export function refreshProjectBranches(projectId: string): Promise<void> {
  const pending = loading.get(projectId)
  if (pending) return pending
  const request = window.anvil.projects.branches(projectId).then(
    (branches) => useProjectBranches.setState((state) => ({ byProject: { ...state.byProject, [projectId]: branches } })),
    () => undefined
  ).finally(() => { loading.delete(projectId) })
  loading.set(projectId, request)
  return request
}

function listen(): void {
  if (listening) return
  listening = true
  const refreshAll = (): void => {
    for (const projectId of Object.keys(useProjectBranches.getState().byProject)) void refreshProjectBranches(projectId)
  }
  window.addEventListener('focus', refreshAll)
  window.anvil.projects.onChanged(refreshAll)
}

export function useProjectBranchList(projectId: string | undefined): ProjectBranches | undefined {
  const branches = useProjectBranches((state) => projectId ? state.byProject[projectId] : undefined)
  useEffect(() => {
    listen()
    if (projectId) void refreshProjectBranches(projectId)
  }, [projectId])
  return branches
}

export function useShipTarget(task: Task): string | null {
  const configured = useStore((state) => state.projects.find((project) => project.id === task.projectId)?.shipBranch)
  const branches = useProjectBranchList(task.projectId)
  if (isLocalTask(task)) return branches?.currentBranch ?? null
  return configured || branches?.defaultBranch || null
}
