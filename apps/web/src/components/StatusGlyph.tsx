import type { JSX } from 'react'
import { Icon, type IconName } from '../icons'
import { cn } from '../ui'

export type StatusGlyphName = 'running' | 'done' | 'review' | 'failed' | 'warn' | 'queued' | 'cancelled'

const ICONS: Record<StatusGlyphName, IconName> = {
  running: 'loader-circle',
  done: 'circle-check',
  review: 'circle-dot',
  failed: 'circle-x',
  warn: 'circle-alert',
  queued: 'circle-dashed',
  cancelled: 'ban'
}

export function StatusGlyph({ glyph, size = 16, className }: { glyph: StatusGlyphName; size?: number; className?: string }): JSX.Element {
  return <Icon icon={ICONS[glyph]} size={size} data-glyph={glyph}
    className={cn('inline-block shrink-0 align-[-0.2em]', glyph === 'running' && 'motion-safe:animate-spin', className)} />
}
