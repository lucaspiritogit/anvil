import { useEffect, useState } from 'react'
import type { CrewSnapshot } from '@anvil/protocol/crews'

const CREW_CACHE_SIZE = 16
const crewCache = new Map<string, CrewSnapshot>()

function remember(snapshot: CrewSnapshot): void {
  const taskId = snapshot.crew.taskId
  crewCache.delete(taskId)
  crewCache.set(taskId, snapshot)
  while (crewCache.size > CREW_CACHE_SIZE) crewCache.delete(crewCache.keys().next().value!)
}

/** Live crew snapshot for one task, refreshed from crew:updated pushes. */
export function useCrew(taskId: string, enabled: boolean): { snapshot: CrewSnapshot | null; error: string | null } {
  const [snapshot, setSnapshot] = useState<CrewSnapshot | null>(() => enabled ? crewCache.get(taskId) ?? null : null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setSnapshot(enabled ? crewCache.get(taskId) ?? null : null)
    setError(null)
    if (!enabled) return
    let active = true
    const stop = window.anvil.crews.onUpdated((next) => {
      if (next.crew.taskId !== taskId) return
      remember(next)
      if (active) setSnapshot(next)
    })
    window.anvil.crews.get(taskId).then((next) => {
      if (!active) return
      setSnapshot((current) => {
        const latest = current && current.crew.updatedAt > next.crew.updatedAt ? current : next
        remember(latest)
        return latest
      })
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
