import { useEffect, useState } from 'react'
import { useStore } from '../state/store'

export function useCheckoutBranches(now: number): Readonly<Record<string, string>> {
  const projectIds = useStore((state) => [...new Set(state.tasks
    .filter((task) => task.workspaceId === state.activeWorkspaceId && task.settledAt === undefined && task.checkoutMode === 'local')
    .flatMap((task) => task.projectId ?? []))].sort().join('\n'))
  const [branches, setBranches] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!projectIds) return
    let current = true
    const refresh = (): void => {
      if (document.visibilityState !== 'visible') return
      for (const id of projectIds.split('\n')) {
        void window.anvil.projects.branches(id).then(({ currentBranch }) => {
          if (current) setBranches((previous) => previous[id] === (currentBranch ?? '') ? previous : { ...previous, [id]: currentBranch ?? '' })
        }, () => undefined)
      }
    }
    refresh()
    window.addEventListener('focus', refresh)
    const unsubscribe = window.anvil.projects.onChanged(refresh)
    return () => {
      current = false
      window.removeEventListener('focus', refresh)
      unsubscribe()
    }
  }, [projectIds, now])

  return branches
}
