import { useEffect, useLayoutEffect, useReducer, useRef, type RefObject } from 'react'
import { receivePace, startPace, tickPace, type Pace } from './stream-pace'

const FADE_MS = 260
const FADE_STEPS = 5

export const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

const clock = (): number => performance.now() / 1000

export function useStreamedText(text: string, live: boolean, fresh: boolean): string {
  const pace = useRef<Pace | null>(null)
  const source = useRef('')
  const frame = useRef(0)
  const [, reveal] = useReducer((count: number) => count + 1, 0)
  const paced = live && !document.hidden && !reducedMotion()

  if (!paced) pace.current = null
  else if (!pace.current) pace.current = startPace(text, clock(), fresh ? 0 : text.length)
  else if (text !== source.current) {
    pace.current = text.startsWith(source.current) ? receivePace(pace.current, text.length, clock()) : startPace(text, clock(), text.length)
  }
  source.current = text

  const behind = !!pace.current && pace.current.shown < pace.current.length
  useEffect(() => {
    if (!behind || frame.current) return
    const step = (): void => {
      frame.current = 0
      const current = pace.current
      if (!current) return
      const next = tickPace(current, source.current, clock())
      pace.current = next
      if (next.shown !== current.shown) reveal()
      if (next.shown < next.length) frame.current = window.requestAnimationFrame(step)
    }
    frame.current = window.requestAnimationFrame(step)
  })

  useEffect(() => {
    document.addEventListener('visibilitychange', reveal)
    return () => {
      document.removeEventListener('visibilitychange', reveal)
      window.cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [])

  return behind ? text.slice(0, pace.current!.shown) : text
}

type Ink = { ranges: StaticRange[]; at: number; step: number }

function fadeHighlights(): Highlight[] | null {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return null
  return Array.from({ length: FADE_STEPS }, (_, step) => {
    const name = `stream-ink-${step}`
    const highlight = CSS.highlights.get(name) ?? new Highlight()
    CSS.highlights.set(name, highlight)
    return highlight
  })
}

function lastText(root: HTMLElement, length: number): StaticRange[] {
  const ranges: StaticRange[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.lastChild()
  for (let remaining = length; node && remaining > 0; node = walker.previousNode()) {
    const end = node.nodeValue?.length ?? 0
    const start = Math.max(0, end - remaining)
    if (end > start) ranges.push(new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end }))
    remaining -= end - start
  }
  return ranges
}

export function useInkFade(root: RefObject<HTMLElement | null>, length: number, live: boolean): void {
  const inks = useRef<Ink[]>([])
  const previous = useRef(length)
  const frame = useRef(0)

  const paint = (): void => {
    frame.current = 0
    const highlights = fadeHighlights()
    if (!highlights) return
    const now = performance.now()
    inks.current = inks.current.filter((ink) => {
      const step = Math.floor((now - ink.at) / FADE_MS * FADE_STEPS)
      if (step === ink.step) return true
      for (const range of ink.ranges) {
        highlights[ink.step]?.delete(range)
        highlights[step]?.add(range)
      }
      ink.step = step
      return step < FADE_STEPS
    })
    if (inks.current.length) frame.current = window.requestAnimationFrame(paint)
  }

  useLayoutEffect(() => {
    const added = length - previous.current
    previous.current = length
    if (!live || added <= 0 || !root.current || reducedMotion()) return
    inks.current.push({ ranges: lastText(root.current, added), at: performance.now(), step: -1 })
    window.cancelAnimationFrame(frame.current)
    paint()
  }, [length, live])

  useEffect(() => () => {
    window.cancelAnimationFrame(frame.current)
    const highlights = fadeHighlights()
    for (const ink of inks.current) for (const range of ink.ranges) highlights?.[ink.step]?.delete(range)
    inks.current = []
  }, [])
}
