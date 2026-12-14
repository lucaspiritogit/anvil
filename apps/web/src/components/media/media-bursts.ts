import type { TaskEvent, TaskEventMedia } from '@anvil/protocol/types'

export const MEDIA_BURST_WINDOW_MS = 8_000
export const MEDIA_BURST_MIN_FRAMES = 4

export interface MediaItem {
  key: string
  taskId: string
  eventId: string
  workerId?: string
  ts: number
  source: string
  media: TaskEventMedia
  burstId?: string
}

export interface MediaGroup {
  id: string
  kind: 'single' | 'burst'
  events: TaskEvent[]
  items: MediaItem[]
}

interface Run {
  orders: number[]
  source: string
  events: TaskEvent[]
  images: number
  standalone?: boolean
}

function eventItems(event: TaskEvent, burstId?: string): MediaItem[] {
  return (event.media ?? []).map((media, index) => ({
    key: `${event.id}:${index}`,
    taskId: event.taskId,
    eventId: event.id,
    workerId: event.workerId,
    ts: event.ts,
    source: media.source,
    media,
    burstId
  }))
}

function endsRun(event: TaskEvent): boolean {
  return event.category === 'message' || event.category === 'tool_result' || event.id.startsWith('tool-result:')
}

export function groupMediaBursts(events: readonly TaskEvent[]): MediaGroup[] {
  const runs: Run[] = []
  const open = new Map<string, Run>()
  events.forEach((event, order) => {
    const worker = event.workerId ?? ''
    if (!event.media?.length) {
      if (endsRun(event)) open.delete(worker)
      return
    }
    const source = event.media[0].source
    if (event.category === 'message') {
      open.delete(worker)
      runs.push({ orders: [order], source, events: [event], images: event.media.length, standalone: true })
      return
    }
    const run = open.get(worker)
    if (run && run.source === source && event.ts - run.events[run.events.length - 1].ts <= MEDIA_BURST_WINDOW_MS) {
      run.events.push(event)
      run.orders.push(order)
      run.images += event.media.length
      return
    }
    const next = { orders: [order], source, events: [event], images: event.media.length }
    runs.push(next)
    open.set(worker, next)
  })
  const groups: { order: number; group: MediaGroup }[] = []
  for (const run of runs) {
    if (!run.standalone && run.images >= MEDIA_BURST_MIN_FRAMES) {
      const id = run.events[0].id
      groups.push({ order: run.orders[0], group: { id, kind: 'burst', events: run.events, items: run.events.flatMap((event) => eventItems(event, id)) } })
      continue
    }
    run.events.forEach((event, index) => {
      groups.push({ order: run.orders[index], group: { id: event.id, kind: 'single', events: [event], items: eventItems(event) } })
    })
  }
  return groups.sort((left, right) => left.order - right.order).map((entry) => entry.group)
}
