import { MAX_TASK_EVENT_PAGE_SIZE, type TaskEvent, type TaskEventCursor, type TaskEventsPage } from '@anvil/protocol/types'

const MAX_LINES_IN_MEMORY = MAX_TASK_EVENT_PAGE_SIZE

export type HistoryDirection = 'initial' | 'older' | 'newer' | 'latest'
export interface TaskEventHistory {
  taskId: string
  oldestCursor: TaskEventCursor | null
  newestCursor: TaskEventCursor | null
  hasOlder: boolean
  hasNewer: boolean
  followingLatest: boolean
  loaded: boolean
  loading: HistoryDirection | null
  error: string | null
}
export interface HistoryRequest {
  live: Map<string, TaskEvent>
  direction: HistoryDirection
  before?: number
  after?: number
  newestLiveSequence: number
  background?: boolean
}

export const emptyHistory = (taskId: string): TaskEventHistory => ({
  taskId, oldestCursor: null, newestCursor: null, hasOlder: false, hasNewer: false,
  followingLatest: true, loaded: false, loading: null, error: null
})
const mergeEvents = (...groups: TaskEvent[][]): TaskEvent[] => {
  const events = new Map<string, TaskEvent>()
  for (const group of groups) for (const event of group) events.set(event.id, event)
  return [...events.values()].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
}
export const eventCursor = (event: TaskEvent | undefined): TaskEventCursor | null =>
  event?.sequence === undefined ? null : { taskId: event.taskId, sequence: event.sequence }

export function projectTaskEvent(history: TaskEventHistory, existing: TaskEvent[], event: TaskEvent, historyRequest: HistoryRequest | null) {
  if (history.taskId !== event.taskId) return undefined
  const eventIndex = existing.findIndex((entry) => entry.id === event.id)
  const previous = existing[eventIndex]
  if (event.sequence === undefined && previous?.sequence === undefined) return undefined
  const ordered = { ...event, sequence: event.sequence ?? previous!.sequence }
  if (historyRequest) {
    const request = historyRequest
    request.newestLiveSequence = Math.max(request.newestLiveSequence, ordered.sequence!)
    if ((request.before === undefined || ordered.sequence! < request.before) &&
      (request.after === undefined || ordered.sequence! > request.after)) {
      request.live.set(event.id, ordered)
      if (request.live.size > MAX_LINES_IN_MEMORY) {
        let discard: TaskEvent = ordered
        for (const candidate of request.live.values()) {
          if (request.direction === 'newer'
            ? candidate.sequence! > discard.sequence!
            : candidate.sequence! < discard.sequence!) discard = candidate
        }
        request.live.delete(discard.id)
      }
    }
  }
  const beyondTail = ordered.sequence! > (history.newestCursor?.sequence ?? 0)
  if (!previous && beyondTail && historyRequest?.background) return undefined
  const append = history.followingLatest && beyondTail
  if (!previous && !append) {
    if (!beyondTail || history.hasNewer) return undefined
    return { history: { ...history, hasNewer: true } }
  }
  const merged = previous ? existing.map((entry, index) => index === eventIndex ? ordered : entry) : [...existing, ordered]
  const events = merged.slice(-MAX_LINES_IN_MEMORY)
  return {
    events,
    history: { ...history, oldestCursor: eventCursor(events[0]), newestCursor: eventCursor(events.at(-1)),
      hasOlder: history.hasOlder || merged.length > events.length }
  }
}

export function projectTaskPage(history: TaskEventHistory, retained: TaskEvent[], page: TaskEventsPage, request: HistoryRequest) {
  const { direction } = request
  const live = [...request.live.values()]
  const replacing = direction === 'initial' || direction === 'latest'
  const ids = new Set(page.events.map(event => event.id))
  const fetched = mergeEvents(page.events, live.filter((event) =>
    ids.has(event.id) ||
    ((replacing || (direction === 'newer' && !page.hasNewer)) &&
      event.sequence! > (page.newestCursor?.sequence ?? request.after ?? 0))))
  const merged = replacing ? fetched : mergeEvents(fetched, retained)
  const events = direction === 'older' ? merged.slice(0, MAX_LINES_IN_MEMORY) : merged.slice(-MAX_LINES_IN_MEMORY)
  const trimmed = merged.length > events.length
  const hasOlder = direction === 'older' ? page.hasOlder :
    replacing ? page.hasOlder || trimmed : history.hasOlder || trimmed
  const hasNewer = direction === 'older' ? history.hasNewer || trimmed :
    page.hasNewer || request.newestLiveSequence > (events.at(-1)?.sequence ?? 0)
  return { events, history: {
    taskId: history.taskId, oldestCursor: eventCursor(events[0]), newestCursor: eventCursor(events.at(-1)),
    hasOlder, hasNewer, followingLatest: direction !== 'older' && !hasNewer,
    loaded: true, loading: null, error: null
  } }
}
