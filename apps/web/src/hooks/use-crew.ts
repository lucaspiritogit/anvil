import { useEffect, useState } from 'react'
import type { CrewSnapshot } from '@anvil/protocol/crews'

/** Live crew snapshot for one task, refreshed from crew:updated pushes. */
export function useCrew(taskId: string, enabled: boolean): { snapshot: CrewSnapshot | null; error: string | null } {
  const [snapshot, setSnapshot] = useState<CrewSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setSnapshot(null)
    setError(null)
    if (!enabled) return
    let active = true
    const stop = window.anvil.crews.onUpdated((next) => {
      if (active && next.crew.taskId === taskId) setSnapshot(next)
    })
    window.anvil.crews.get(taskId).then((next) => {
      if (active) setSnapshot((current) => current && current.crew.updatedAt > next.crew.updatedAt ? current : next)
    }, (failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => {
      active = false
      stop()
    }
  }, [enabled, taskId])
  return { snapshot, error }
}
