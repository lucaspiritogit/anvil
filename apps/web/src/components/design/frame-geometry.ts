export interface Rect { x: number; y: number; width: number; height: number }
export interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number }

export const RESIZE_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type ResizeHandle = typeof RESIZE_HANDLES[number]

export const MIN_FRAME_SIZE = 64

type Axis = 'x' | 'y'

const lines = (rect: Rect, axis: Axis): number[] => axis === 'x'
  ? [rect.x, rect.x + rect.width / 2, rect.x + rect.width]
  : [rect.y, rect.y + rect.height / 2, rect.y + rect.height]

const moving = (rect: Rect, handle: ResizeHandle | null, axis: Axis): number[] => {
  if (!handle) return lines(rect, axis)
  const [start, , end] = lines(rect, axis)
  const [near, far] = axis === 'x' ? ['w', 'e'] : ['n', 's']
  return handle.includes(near) ? [start] : handle.includes(far) ? [end] : []
}

function nearest(values: number[], others: Rect[], axis: Axis, threshold: number): { delta: number; at: number } | null {
  let best: { delta: number; at: number } | null = null
  for (const other of others) {
    for (const line of lines(other, axis)) {
      for (const value of values) {
        const delta = line - value
        if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, at: line }
      }
    }
  }
  return best
}

function shift(rect: Rect, handle: ResizeHandle | null, axis: Axis, delta: number): Rect {
  const [position, size] = axis === 'x' ? ['x', 'width'] as const : ['y', 'height'] as const
  if (!handle) return { ...rect, [position]: rect[position] + delta }
  if (handle.includes(axis === 'x' ? 'w' : 'n')) return { ...rect, [position]: rect[position] + delta, [size]: rect[size] - delta }
  return { ...rect, [size]: rect[size] + delta }
}

export function resizeRect(origin: Rect, handle: ResizeHandle, deltaX: number, deltaY: number): Rect {
  const rect = { ...origin }
  if (handle.includes('e')) rect.width = Math.max(MIN_FRAME_SIZE, origin.width + deltaX)
  if (handle.includes('s')) rect.height = Math.max(MIN_FRAME_SIZE, origin.height + deltaY)
  if (handle.includes('w')) {
    rect.width = Math.max(MIN_FRAME_SIZE, origin.width - deltaX)
    rect.x = origin.x + origin.width - rect.width
  }
  if (handle.includes('n')) {
    rect.height = Math.max(MIN_FRAME_SIZE, origin.height - deltaY)
    rect.y = origin.y + origin.height - rect.height
  }
  return rect
}

export function snapRect(rect: Rect, handle: ResizeHandle | null, others: Rect[], threshold: number): { rect: Rect; guides: Guide[] } {
  let next = rect
  const hits: Array<{ axis: Axis; at: number }> = []
  for (const axis of ['x', 'y'] as const) {
    const hit = nearest(moving(rect, handle, axis), others, axis, threshold)
    if (!hit) continue
    const snapped = shift(next, handle, axis, hit.delta)
    if (snapped.width < MIN_FRAME_SIZE || snapped.height < MIN_FRAME_SIZE) continue
    next = snapped
    hits.push({ axis, at: hit.at })
  }
  const guides = hits.map(({ axis, at }): Guide => {
    const touching = others.filter((other) => lines(other, axis).some((line) => Math.abs(line - at) < 0.5))
    const spans = [next, ...touching].flatMap((entry) => axis === 'x' ? [entry.y, entry.y + entry.height] : [entry.x, entry.x + entry.width])
    return { axis, at, from: Math.min(...spans), to: Math.max(...spans) }
  })
  return { rect: next, guides }
}

export const roundRect = (rect: Rect): Rect => {
  const x = Math.round(rect.x)
  const y = Math.round(rect.y)
  return { x, y, width: Math.max(MIN_FRAME_SIZE, Math.round(rect.x + rect.width) - x), height: Math.max(MIN_FRAME_SIZE, Math.round(rect.y + rect.height) - y) }
}
