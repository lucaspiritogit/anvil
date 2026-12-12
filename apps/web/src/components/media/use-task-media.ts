import { useEffect, useState } from 'react'
import type { TaskEvent, TaskMediaEntry } from '@anvil/protocol/types'

function ordered(entries: Map<string, TaskMediaEntry>): TaskMediaEntry[] {
  return [...entries.values()].sort((left, right) => left.sequence - right.sequence || left.ts - right.ts)
}

export function useTaskMedia(taskId: string): TaskMediaEntry[] {
  const [state, setState] = useState<{ taskId: string; entries: TaskMediaEntry[] }>({ taskId, entries: [] })

  useEffect(() => {
    let cancelled = false
    const entries = new Map<string, TaskMediaEntry>()
    const live = new Set<string>()
    let highest = 0
    const publish = (): void => {
      if (!cancelled) setState({ taskId, entries: ordered(entries) })
    }
    const off = window.anvil.tasks.onEvent((event: TaskEvent) => {
      if (event.taskId !== taskId) return
      const known = entries.get(event.id)
      if (!event.media?.length) {
        if (!known) return
        live.add(event.id)
        entries.delete(event.id)
        publish()
        return
      }
      live.add(event.id)
      highest = Math.max(highest, event.sequence ?? known?.sequence ?? highest + 1)
      entries.set(event.id, {
        eventId: event.id, sequence: event.sequence ?? known?.sequence ?? highest, ts: event.ts, source: event.media[0].source, media: event.media,
        ...(event.workerId ? { workerId: event.workerId } : {})
      })
      publish()
    })
    window.anvil.tasks.media(taskId).then((loaded) => {
      for (const entry of loaded) {
        highest = Math.max(highest, entry.sequence)
        if (!live.has(entry.eventId)) entries.set(entry.eventId, entry)
      }
      publish()
    }, () => undefined)
    return () => {
      cancelled = true
      off()
    }
  }, [taskId])

  return state.taskId === taskId ? state.entries : []
}
