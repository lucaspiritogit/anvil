import type { JSX } from 'react'
import { useEffect, useMemo, useRef } from 'react'
import { BAYER, CELL, clamp01 } from './dither-kit/dither-paint'
import type { Rgb } from './dither-kit/palette'
import { sessionLook, type SessionLook } from './session-look'
import { cn } from '../ui'

const GROUND: Rgb = [12, 13, 17]
const COVER_COLS = 800

function lattice(x: number, y: number, seed: number): number {
  const value = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453
  return value - Math.floor(value)
}

function noise(x: number, y: number, seed: number): number {
  const left = Math.floor(x)
  const top = Math.floor(y)
  const u = (x - left) ** 2 * (3 - 2 * (x - left))
  const v = (y - top) ** 2 * (3 - 2 * (y - top))
  const upper = lattice(left, top, seed) * (1 - u) + lattice(left + 1, top, seed) * u
  const lower = lattice(left, top + 1, seed) * (1 - u) + lattice(left + 1, top + 1, seed) * u
  return upper * (1 - v) + lower * v
}

function paint(canvas: HTMLCanvasElement, cols: number, rows: number, colors: readonly Rgb[], level: (x: number, y: number) => number): void {
  if (canvas.width !== cols) canvas.width = cols
  if (canvas.height !== rows) canvas.height = rows
  const context = canvas.getContext('2d')
  if (!context) return
  const image = context.createImageData(cols, rows)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const scaled = clamp01(level(x, y)) * (colors.length - 1)
      const base = Math.floor(scaled)
      const color = colors[Math.min(colors.length - 1, scaled - base > BAYER[y & 3][x & 3] ? base + 1 : base)]
      const offset = (y * cols + x) * 4
      image.data[offset] = color[0]
      image.data[offset + 1] = color[1]
      image.data[offset + 2] = color[2]
      image.data[offset + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
}

function coverLevel({ seed, waves }: SessionLook, rows: number): (x: number, y: number) => number {
  return (x, y) => {
    const across = x / 600
    const down = y / rows
    const n = 0.65 * noise(x / 90, y / 90, seed) + 0.35 * noise(x / 38, y / 38, seed + 11)
    const wave = 0.5 + 0.5 * Math.sin(waves * (across + 0.35 * (n - 0.5)) * Math.PI + 5 * n + down * 2.2)
    return wave ** 1.5 * (0.5 + 0.55 * Math.min(1, across)) * (0.95 - 0.35 * down)
  }
}

export function SessionCover({ id, className }: { id: string; className?: string }): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const look = useMemo(() => sessionLook(id), [id])
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const draw = (): void => {
      const { width, height } = canvas.getBoundingClientRect()
      if (!width || !height) return
      const rows = Math.round(height / CELL)
      paint(canvas, Math.min(COVER_COLS, Math.round(width / CELL)), rows, [GROUND, ...look.colors], coverLevel(look, rows))
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [look])
  return <canvas ref={ref} aria-hidden="true" className={cn('block w-full [image-rendering:pixelated]', className)} />
}

export function SelectionDither({ id }: { id: string }): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const { seed, colors } = sessionLook(id)
    const draw = (): void => {
      canvas.width = Math.round(canvas.clientWidth / CELL)
      canvas.height = Math.round(canvas.clientHeight / CELL)
      const context = canvas.getContext('2d')
      if (!context) return
      context.fillStyle = `rgb(${colors[2].join(' ')})`
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const level = (x / canvas.width) ** 1.4 * (0.25 + 0.9 * noise(x / 14, y / 9, seed))
          if (level > BAYER[y & 3][x & 3]) context.fillRect(x, y, 1, 1)
        }
      }
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [id])
  return <canvas ref={ref} aria-hidden="true" className="block size-full opacity-25 [image-rendering:pixelated]" />
}
