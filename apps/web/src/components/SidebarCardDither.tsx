import type { JSX } from 'react'
import { useEffect, useRef } from 'react'
import { BAYER, CELL, clamp01, easeOutCubic, prefersReducedMotion } from './dither-kit/dither-paint'
import type { Rgb } from './dither-kit/palette'

const FALLBACK_ACCENT: Rgb = [255, 106, 31]
const FALLBACK_BRIGHT: Rgb = [255, 138, 76]
const FALLBACK_DEEP: Rgb = [90, 40, 16]
const REVEAL_MS = 320

function readCssToken(style: CSSStyleDeclaration, name: string, depth = 0): string {
  if (depth > 4) return ''
  const value = style.getPropertyValue(name).trim()
  const match = /^var\(\s*(--[^,\s)]+)/.exec(value)
  return match ? readCssToken(style, match[1], depth + 1) : value
}

function parseColor(value: string, fallback: Rgb): Rgb {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const raw = hex[1]
    if (raw.length === 3) {
      return [
        parseInt(raw[0] + raw[0], 16),
        parseInt(raw[1] + raw[1], 16),
        parseInt(raw[2] + raw[2], 16)
      ]
    }
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16)
    ]
  }
  const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)/.exec(value)
  if (rgb) {
    return [Math.round(Number(rgb[1])), Math.round(Number(rgb[2])), Math.round(Number(rgb[3]))]
  }
  return fallback
}

function resolvePalette(element: HTMLElement): { accent: Rgb; bright: Rgb; deep: Rgb } {
  const style = getComputedStyle(element)
  return {
    accent: parseColor(readCssToken(style, '--color-accent'), FALLBACK_ACCENT),
    bright: parseColor(readCssToken(style, '--color-ember-400'), FALLBACK_BRIGHT),
    deep: parseColor(readCssToken(style, '--color-ember-800'), FALLBACK_DEEP)
  }
}

function paintDither(
  ctx: CanvasRenderingContext2D,
  cols: number,
  rows: number,
  palette: { accent: Rgb; bright: Rgb; deep: Rgb },
  reveal: number
): void {
  const image = ctx.createImageData(cols, rows)
  const data = image.data
  const invCols = cols > 1 ? 1 / (cols - 1) : 0
  const invRows = rows > 1 ? 1 / (rows - 1) : 0
  const { accent, bright, deep } = palette

  for (let y = 0; y < rows; y++) {
    const v = y * invRows
    const bayerRow = BAYER[y & 3]
    const bottomLift = 0.14 * Math.pow(v, 1.6)
    const topLift = 0.08 * Math.pow(1 - v, 2)

    for (let x = 0; x < cols; x++) {
      const u = x * invCols
      const leftFalloff = Math.pow(1 - u, 1.85)
      const sweep = reveal >= 1 ? 1 : clamp01((reveal * 1.3 - u * 0.8) / 0.5)
      const base = 0.06 + 0.56 * leftFalloff + (bottomLift + topLift) * (0.35 + 0.65 * (1 - u))
      const density = clamp01(base) * sweep
      const threshold = bayerRow[x & 3]
      const offset = (y * cols + x) * 4

      if (density > threshold) {
        const railMix = u < 0.14 ? (1 - u / 0.14) * 0.45 : 0
        data[offset] = Math.round(accent[0] + (bright[0] - accent[0]) * railMix)
        data[offset + 1] = Math.round(accent[1] + (bright[1] - accent[1]) * railMix)
        data[offset + 2] = Math.round(accent[2] + (bright[2] - accent[2]) * railMix)
        data[offset + 3] = Math.round(clamp01(0.16 + 0.24 * density) * 255)
      } else if (density * 1.4 > threshold) {
        data[offset] = deep[0]
        data[offset + 1] = deep[1]
        data[offset + 2] = deep[2]
        data[offset + 3] = Math.round(clamp01(0.24 + 0.28 * density) * 255)
      }
    }
  }

  ctx.putImageData(image, 0, 0)
}

export function SidebarCardDither(): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const palette = resolvePalette(canvas)
    const reduced = prefersReducedMotion()
    let frameId = 0
    let settled = reduced
    let startedAt = 0

    let size: { cols: number; rows: number } | null = null

    const syncSize = (): void => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        size = null
        return
      }
      const cols = Math.max(8, Math.round(rect.width / CELL))
      const rows = Math.max(8, Math.round(rect.height / CELL))
      if (canvas.width !== cols || canvas.height !== rows) {
        canvas.width = cols
        canvas.height = rows
      }
      size = { cols, rows }
    }

    const draw = (reveal: number): void => {
      if (!size) return
      paintDither(ctx, size.cols, size.rows, palette, reveal)
    }

    const step = (timestamp: number): void => {
      if (startedAt === 0) startedAt = timestamp
      const raw = clamp01((timestamp - startedAt) / REVEAL_MS)
      draw(easeOutCubic(raw))
      if (raw < 1) {
        frameId = window.requestAnimationFrame(step)
      } else {
        settled = true
        frameId = 0
      }
    }

    syncSize()
    if (reduced) {
      draw(1)
    } else {
      draw(0.2)
      frameId = window.requestAnimationFrame(step)
    }

    const observer = new ResizeObserver(() => {
      syncSize()
      if (settled) draw(1)
    })
    observer.observe(canvas)

    return () => {
      observer.disconnect()
      if (frameId !== 0) window.cancelAnimationFrame(frameId)
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-dither-bg="true"
      className="pointer-events-none absolute inset-0 z-0 h-full w-full"
      style={{ imageRendering: 'pixelated' }}
    />
  )
}
