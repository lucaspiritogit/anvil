import type { JSX } from 'react'
import { cn } from '../ui'

const RADIUS = 6
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

export function ContextRing({ percent, tone }: { percent: number | null; tone: string }): JSX.Element {
  const filled = Math.max(0, Math.min(100, percent ?? 0)) / 100
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 -rotate-90">
      <circle cx="8" cy="8" r={RADIUS} fill="none" strokeWidth="2" className="stroke-line-strong" />
      {filled > 0 && <circle cx="8" cy="8" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        strokeDasharray={CIRCUMFERENCE} strokeDashoffset={CIRCUMFERENCE * (1 - filled)}
        className={cn('motion-safe:transition-[stroke-dashoffset] motion-safe:duration-300', tone)} />}
    </svg>
  )
}

export function contextTone(percent: number | null, threshold: number, danger: boolean): string {
  if (danger) return 'text-danger'
  return percent !== null && percent >= threshold ? 'text-warn' : 'text-soft'
}
