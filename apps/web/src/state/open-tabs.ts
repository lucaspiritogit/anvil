import { create } from 'zustand'

const STORAGE_KEY = 'anvil.openTabs'
export const MAX_OPEN_TABS = 10

function storedTabs(): Record<string, string[]> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).map(([workspace, ids]) =>
      [workspace, Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []]))
  } catch {
    return {}
  }
}

export function withTab(ids: readonly string[], id: string): readonly string[] {
  if (ids.includes(id)) return ids
  return [...ids, id].slice(-MAX_OPEN_TABS)
}

export function tabAfterClosing(ids: readonly string[], id: string): string | undefined {
  const index = ids.indexOf(id)
  if (index === -1) return undefined
  return ids[index + 1] ?? ids[index - 1]
}

export const useOpenTabs = create<{
  byWorkspace: Record<string, readonly string[]>
  open: (workspaceId: string, taskId: string) => void
  close: (workspaceId: string, taskId: string) => void
}>((set, get) => {
  const save = (workspaceId: string, ids: readonly string[]): void => {
    const byWorkspace = { ...get().byWorkspace, [workspaceId]: ids }
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(byWorkspace)) } catch {}
    set({ byWorkspace })
  }
  return {
    byWorkspace: storedTabs(),
    open: (workspaceId, taskId) => {
      const current = get().byWorkspace[workspaceId] ?? []
      const next = withTab(current, taskId)
      if (next !== current) save(workspaceId, next)
    },
    close: (workspaceId, taskId) => save(workspaceId, (get().byWorkspace[workspaceId] ?? []).filter((id) => id !== taskId))
  }
})
