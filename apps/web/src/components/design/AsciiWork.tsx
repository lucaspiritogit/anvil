import type { JSX } from 'react'
import { useEffect, useRef } from 'react'

const RAMP = [' ', '.', ':', '-', '=', '+', '*', '#', '%', '@']
const CELL_W = 8
const CELL_H = 13
const FPS = 14
const MAX_PIXELS = 4_000_000

const hash = (x: number, y: number): number => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return s - Math.floor(s)
}

export function AsciiWork({ width, height, zoom }: { width: number; height: number; zoom: number }): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    const w = width * zoom
    const h = height * zoom
    if (!canvas || !ctx || w < 1 || h < 1) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (w * h)))
    canvas.width = Math.max(1, Math.round(w * dpr))
    canvas.height = Math.max(1, Math.round(h * dpr))
    const style = getComputedStyle(canvas)
    const accent = style.getPropertyValue('--color-accent').trim() || '#f97316'
    const veil = style.getPropertyValue('--color-canvas').trim() || '#0b0b0c'
    const font = style.getPropertyValue('--font-mono').trim() || 'monospace'
    const cols = Math.max(1, Math.floor(w / CELL_W))
    const rows = Math.max(1, Math.floor(h / CELL_H))
    const stepX = w / cols
    const stepY = h / rows
    const start = performance.now()
    let raf = 0
    let last = 0

    const draw = (now: number): void => {
      const t = reduce ? 1.5 : (now - start) / 1000
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      ctx.globalAlpha = 0.72
      ctx.fillStyle = veil
      ctx.fillRect(0, 0, w, h)
      ctx.font = `${Math.min(11, stepY)}px ${font}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = accent
      const sweep = ((t * 0.45) % 1) * (cols + rows * 0.6 + 16) - 8
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const seed = hash(i, j)
          const wave = 0.5 + 0.5 * Math.sin(i * 0.35 + j * 0.55 - t * 2.4 + seed * 1.8)
          const front = Math.max(0, 1 - Math.abs(i + j * 0.6 - sweep) / 8)
          const flicker = hash(i + Math.floor(t * 6 + seed * 9), j) * 0.25
          const v = Math.min(1, wave * 0.55 + front * 0.6 + flicker)
          const k = Math.floor(v * (RAMP.length - 1))
          if (!k) continue
          ctx.globalAlpha = 0.25 + v * 0.75
          ctx.fillText(RAMP[k], (i + 0.5) * stepX, (j + 0.5) * stepY)
        }
      }
      ctx.globalAlpha = 1
    }

    const loop = (now: number): void => {
      raf = requestAnimationFrame(loop)
      if (document.hidden || now - last < 1000 / FPS) return
      last = now
      draw(now)
    }

    draw(start)
    if (!reduce) raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [width, height, zoom])

  return <canvas ref={ref} aria-hidden="true" className="absolute inset-0 size-full" />
}
