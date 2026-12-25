import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { reducedMotion } from './use-streamed-text'

const SETTLE_MS = 60
const MAX_GLIDE = 96

export function useTailGlide(rows: RefObject<HTMLElement | null>, size: number, active: boolean, room: number): RefObject<{ offset: number }> {
  const glide = useRef({ size, offset: 0, frame: 0 })

  useLayoutEffect(() => {
    const state = glide.current
    const grown = size - state.size
    state.size = size
    const place = (offset: number): void => {
      state.offset = offset
      if (rows.current) rows.current.style.translate = offset ? `0 ${offset}px` : ''
    }
    if (!active || grown <= 0 || reducedMotion()) return
    place(Math.min(state.offset + grown, MAX_GLIDE, room))
    window.cancelAnimationFrame(state.frame)
    let last = performance.now()
    const step = (now: number): void => {
      const offset = state.offset * Math.exp(-Math.max(0, now - last) / SETTLE_MS)
      last = now
      place(offset < 0.4 ? 0 : offset)
      if (state.offset) state.frame = window.requestAnimationFrame(step)
    }
    state.frame = window.requestAnimationFrame(step)
  }, [rows, size, active, room])

  useEffect(() => () => window.cancelAnimationFrame(glide.current.frame), [])

  return glide
}
