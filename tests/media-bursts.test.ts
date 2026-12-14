import { describe, expect, it } from 'vitest'
import type { TaskEvent } from '@anvil/protocol/types'
import { groupMediaBursts, MEDIA_BURST_MIN_FRAMES, MEDIA_BURST_WINDOW_MS } from '../apps/web/src/components/media/media-bursts'

let sequence = 0

function shot(ts: number, options: { source?: string; workerId?: string; images?: number } = {}): TaskEvent {
  const id = `shot-${++sequence}`
  return {
    id, taskId: 'task', ts, stream: 'stdout', kind: 'output', category: 'tool_result', text: 'Screenshot captured',
    workerId: options.workerId,
    media: Array.from({ length: options.images ?? 1 }, (_, index) => ({
      id: `${id}-${index}`, mimeType: 'image/png' as const, bytes: 10, width: 4, height: 3, source: options.source ?? 'browser_screenshot'
    }))
  }
}

function plain(ts: number, category: TaskEvent['category'], workerId?: string): TaskEvent {
  return { id: `plain-${++sequence}`, taskId: 'task', ts, stream: 'stdout', kind: 'output', category, text: 'text', workerId }
}

const shape = (events: TaskEvent[]) => groupMediaBursts(events).map((group) => `${group.kind}:${group.items.length}`)

describe('groupMediaBursts', () => {
  it('keeps a single image as one thumbnail group', () => {
    const event = shot(1_000)
    const groups = groupMediaBursts([plain(0, 'tool_use'), event])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ id: event.id, kind: 'single', events: [event] })
    expect(groups[0].items[0]).toMatchObject({ key: `${event.id}:0`, eventId: event.id, taskId: 'task', source: 'browser_screenshot', ts: 1_000 })
    expect(groups[0].items[0].burstId).toBeUndefined()
  })

  it('renders three rapid images as separate thumbnails', () => {
    expect(shape([shot(0), shot(500), shot(1_000)])).toEqual(['single:1', 'single:1', 'single:1'])
  })

  it('collapses four or more rapid same-tool results into one burst', () => {
    const events = Array.from({ length: 12 }, (_, index) => [plain(index * 1_000, 'tool_use'), shot(index * 1_000 + 100)]).flat()
    const groups = groupMediaBursts(events)
    expect(groups).toHaveLength(1)
    expect(groups[0].kind).toBe('burst')
    expect(groups[0].id).toBe(events[1].id)
    expect(groups[0].items).toHaveLength(12)
    expect(groups[0].items.every((item) => item.burstId === groups[0].id)).toBe(true)
    expect(groups[0].items.map((item) => item.eventId)).toEqual(events.filter((event) => event.media).map((event) => event.id))
  })

  it('counts images rather than events towards the threshold', () => {
    expect(MEDIA_BURST_MIN_FRAMES).toBe(4)
    expect(shape([shot(0, { images: 2 }), shot(100, { images: 2 })])).toEqual(['burst:4'])
  })

  it('splits runs when the gap exceeds the window', () => {
    const late = 1_500 + MEDIA_BURST_WINDOW_MS + 1
    expect(shape([shot(0), shot(500), shot(1_000), shot(1_500), shot(late), shot(late + 100)])).toEqual(['burst:4', 'single:1', 'single:1'])
    expect(shape([shot(0), shot(MEDIA_BURST_WINDOW_MS), shot(2 * MEDIA_BURST_WINDOW_MS), shot(3 * MEDIA_BURST_WINDOW_MS)])).toEqual(['burst:4'])
  })

  it('does not merge different tools', () => {
    expect(shape([shot(0), shot(100), shot(200, { source: 'computer_screenshot' }), shot(300, { source: 'computer_screenshot' })]))
      .toEqual(['single:1', 'single:1', 'single:1', 'single:1'])
  })

  it('tracks each worker separately, including interleaved output', () => {
    const events = [0, 1, 2, 3].flatMap((index) => [shot(index * 100, { workerId: 'a' }), shot(index * 100 + 50, { workerId: 'b' })])
    const groups = groupMediaBursts(events)
    expect(groups.map((group) => `${group.kind}:${group.items.length}`)).toEqual(['burst:4', 'burst:4'])
    expect(groups.map((group) => group.items[0].workerId)).toEqual(['a', 'b'])
    expect(shape([shot(0, { workerId: 'a' }), shot(100, { workerId: 'a' }), shot(200, { workerId: 'b' }), shot(300, { workerId: 'b' })]))
      .toEqual(['single:1', 'single:1', 'single:1', 'single:1'])
  })

  it('ends a run when the worker reports something else in between', () => {
    expect(shape([shot(0), shot(100), plain(150, 'message'), shot(200), shot(300)])).toEqual(['single:1', 'single:1', 'single:1', 'single:1'])
    expect(shape([shot(0), shot(100), plain(150, 'tool_result'), shot(200), shot(300)])).toEqual(['single:1', 'single:1', 'single:1', 'single:1'])
    expect(shape([shot(0), shot(100), plain(150, 'thinking'), plain(160, 'message', 'other'), shot(200), shot(300)])).toEqual(['burst:4'])
  })
})

describe('groupMediaBursts with message images', () => {
  it('keeps images attached to an agent message as one row, never a burst', () => {
    const message: TaskEvent = {
      ...plain(1_000, 'message'),
      media: Array.from({ length: MEDIA_BURST_MIN_FRAMES + 1 }, (_, index) => ({
        id: `message-${index}`, mimeType: 'image/png' as const, bytes: 10, width: 4, height: 3, source: 'proposal.png'
      }))
    }
    const groups = groupMediaBursts([shot(900, { source: 'proposal.png' }), message])
    expect(groups.map((group) => `${group.kind}:${group.items.length}`)).toEqual(['single:1', `single:${MEDIA_BURST_MIN_FRAMES + 1}`])
    expect(groups[1].id).toBe(message.id)
  })
})
