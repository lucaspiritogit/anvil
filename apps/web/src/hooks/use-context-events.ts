import { useEffect, useMemo, useState } from 'react'
import { MAX_TASK_EVENT_PAGE_SIZE, type Task, type TaskEvent, type TaskEventCursor } from '@anvil/protocol/types'
import { mergeTaskEvents } from '../components/context-view'
import { useStore } from '../state/store'

const MAX_PAGES = 4
const LIVE_INTERVAL_MS = 500
const NO_EVENTS: TaskEvent[] = []

interface SavedEvents {
  events: TaskEvent[]
  newest: TaskEventCursor | null
  complete: boolean
}

export function useContextEvents(task: Task): { events: TaskEvent[]; complete: boolean; loading: boolean; error: string } {
  const [saved, setSaved] = useState<SavedEvents | null>(null)
  const [error, setError] = useState('')
  const [live, setLive] = useState<TaskEvent[]>(() => useStore.getState().eventsByTask[task.id] ?? NO_EVENTS)

  useEffect(() => {
    let current = true
    const load = async (): Promise<void> => {
      let events: TaskEvent[] = []
      let newest: TaskEventCursor | null = null
      let before: TaskEventCursor | undefined
      for (let index = 0; index < MAX_PAGES; index++) {
        const page = await window.anvil.tasks.eventsPage({ taskId: task.id, limit: MAX_TASK_EVENT_PAGE_SIZE, ...(before ? { before } : {}) })
        if (!current) return
        events = [...page.events, ...events]
        newest ??= page.newestCursor
        before = page.hasOlder && page.oldestCursor ? page.oldestCursor : undefined
        if (!before) break
      }
      setSaved({ events, newest, complete: !before })
    }
    load().catch((cause: unknown) => { if (current) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { current = false }
  }, [task.id])

  const newest = saved?.newest
  useEffect(() => {
    if (!newest) return
    let current = true
    const timer = window.setTimeout(() => {
      void window.anvil.tasks.eventsPage({ taskId: task.id, limit: MAX_TASK_EVENT_PAGE_SIZE, after: newest }).then((page) => {
        if (!current || !page.events.length) return
        setSaved((state) => state && { ...state, events: mergeTaskEvents(state.events, page.events), newest: page.newestCursor ?? state.newest })
      }).catch(() => {})
    }, LIVE_INTERVAL_MS)
    return () => { current = false; window.clearTimeout(timer) }
  }, [newest, task.id, task.contextUsed, task.status])

  useEffect(() => {
    let timer = 0
    const read = (): void => {
      timer = 0
      setLive(useStore.getState().eventsByTask[task.id] ?? NO_EVENTS)
    }
    const unsubscribe = useStore.subscribe((state, previous) => {
      if (!timer && state.eventsByTask[task.id] !== previous.eventsByTask[task.id]) timer = window.setTimeout(read, LIVE_INTERVAL_MS)
    })
    return () => { unsubscribe(); window.clearTimeout(timer) }
  }, [task.id])

  const events = useMemo(() => saved ? mergeTaskEvents(saved.events, live) : live, [saved, live])
  return { events, complete: saved?.complete ?? false, loading: !saved && !error, error }
}
