export interface Pace {
  length: number
  shown: number
  cursor: number
  rate: number
  arrivalRate: number
  batchSeconds: number
  arrivedAt: number
  tickedAt: number
}

const SEED_LIMIT = 256
const MAX_STEP = 0.14
const TABLE_HOLD = 0.18
const TABLE_ROW_LIMIT = 280
const LONG_WORD = 24

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

export function startPace(text: string, now: number, readable: number): Pace {
  const length = text.length
  const rate = clamp(length / 0.08, 90, 420)
  const shown = readable > 0 ? Math.min(readable, length) : length > SEED_LIMIT ? length : /^\s*\S*/.exec(text)![0].length
  return { length, shown, cursor: shown, rate, arrivalRate: rate, batchSeconds: 0.065, arrivedAt: now, tickedAt: now }
}

export function receivePace(pace: Pace, length: number, now: number): Pace {
  if (length === pace.length) return pace
  if (length < pace.length) return { ...pace, length, shown: length, cursor: length, arrivedAt: now, tickedAt: now }
  const gap = clamp(now - pace.arrivedAt, 0.016, 0.35)
  const rate = clamp((length - pace.length) / gap, 24, 2400)
  const caughtUp = pace.cursor >= pace.length
  return {
    ...pace,
    length,
    arrivalRate: pace.arrivalRate + (rate - pace.arrivalRate) * (1 - Math.exp(-gap / 0.28)),
    batchSeconds: pace.batchSeconds * 0.65 + gap * 0.35,
    arrivedAt: now,
    tickedAt: caughtUp ? now : pace.tickedAt
  }
}

export function tickPace(pace: Pace, text: string, now: number): Pace {
  if (pace.shown >= pace.length) return pace
  const step = clamp(now - pace.tickedAt, 0, MAX_STEP)
  const quiet = clamp(now - pace.arrivedAt - pace.batchSeconds * 1.25, 0, step)
  const arrivalRate = quiet > 0 ? Math.max(24, pace.arrivalRate * Math.exp(-quiet / 0.45)) : pace.arrivalRate
  const backlog = pace.length - pace.cursor
  const window = clamp(pace.batchSeconds * 1.45, 0.075, 0.26)
  const cushion = arrivalRate * clamp(pace.batchSeconds * 0.65, 0.025, 0.14)
  const target = backlog >= cushion
    ? arrivalRate + (backlog - cushion) / window
    : Math.max(arrivalRate * backlog / Math.max(8, cushion), backlog / window, 18)
  const rate = pace.rate + (target - pace.rate) * (1 - Math.exp(-step / (target > pace.rate ? 0.065 : 0.14)))
  const cursor = Math.min(pace.length, pace.cursor + rate * step)
  const settled = cursor >= pace.length && now - pace.arrivedAt >= TABLE_HOLD
  const shown = settled ? pace.length : revealBoundary(text, Math.floor(cursor), pace.shown)
  return { ...pace, arrivalRate, rate, cursor, shown, tickedAt: now }
}

export function revealBoundary(text: string, target: number, shown: number): number {
  let end = Math.min(target, text.length)
  if (end < text.length) {
    let start = end
    while (start > shown && end - start < LONG_WORD && !/\s/.test(text[start - 1])) start--
    if (end - start < LONG_WORD) end = start
  }
  const lineStart = text.lastIndexOf('\n', end - 1) + 1
  if (end - lineStart < TABLE_ROW_LIMIT && text.slice(lineStart, end).trimStart().startsWith('|')) end = lineStart
  const code = text.charCodeAt(end - 1)
  if (end < text.length && code >= 0xd800 && code <= 0xdbff) end--
  return Math.max(shown, end)
}
