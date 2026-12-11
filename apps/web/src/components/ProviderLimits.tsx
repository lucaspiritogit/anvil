import type { JSX } from 'react'
import { ProviderIcon } from './ProviderIcon'
import { cn } from '../ui'

const METER_CELLS = 8

function meterTone(remainingPercent: number): string {
  if (remainingPercent <= 10) return 'bg-danger'
  if (remainingPercent <= 25) return 'bg-warn'
  return 'bg-accent'
}

function filledCells(remainingPercent: number): number {
  return Math.round(Math.max(0, Math.min(100, remainingPercent)) / 100 * METER_CELLS)
}

function LimitMeter({ label, remainingPercent }: { label: string; remainingPercent: number }): JSX.Element {
  const filled = filledCells(remainingPercent)
  return (
    <span
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(remainingPercent)}
      aria-label={label}
      className="grid h-2.5 w-12 shrink-0 gap-px"
      style={{ gridTemplateColumns: `repeat(${METER_CELLS}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: METER_CELLS }, (_, cell) => <span key={cell} aria-hidden="true" className={cell < filled ? meterTone(remainingPercent) : 'bg-line'} />)}
    </span>
  )
}

export interface ProviderLimit {
  label: string
  shortLabel: string
  value: string
  reset: string | null
  remainingPercent: number | null
}

export interface ProviderLimitRow {
  id: string
  label?: string
  limits: ProviderLimit[]
}

export interface ProviderLimitsData {
  id: string
  name: string
  company: string
  ariaLabel: string
  rows: ProviderLimitRow[]
}

export function ProviderLimits({ providers, className }: {
  providers: ProviderLimitsData[]
  className?: string
}): JSX.Element | null {
  if (!providers.length) return null

  return (
    <div
      aria-label="Usage"
      role="group"
      className={cn('mx-auto flex w-full max-w-[1040px] items-start gap-x-6 border-t border-dashed border-line-strong py-2 font-mono text-[11px] leading-4 text-dim animate-fade-in', className)}
    >
      <span className="shrink-0 tracking-[0.12em] text-faint uppercase max-[480px]:hidden">Usage</span>
      <div className="grid min-w-0 grid-cols-[auto_auto_minmax(0,1fr)] items-start gap-x-4 gap-y-1">
        {providers.map((provider) => (
          <section key={provider.id} aria-label={provider.ariaLabel} className="contents">
            {provider.rows.map((row, index) => (
              <div key={row.id} className="contents">
                {index === 0
                  ? (
                    <span className="flex items-center gap-1.5 whitespace-nowrap text-fg">
                      <ProviderIcon company={provider.company} size={12} />
                      <span>{provider.name}</span>
                    </span>
                  )
                  : <span aria-hidden="true" />}
                <span className="whitespace-nowrap text-dim">{row.label}</span>
                <div className="flex min-w-0 items-center flex-wrap gap-x-5 gap-y-1">
                  {row.limits.map((limit) => (
                    <span key={limit.label} title={limit.remainingPercent === null ? undefined : `${limit.label}: ${limit.value}`} className="flex items-center gap-1.5 whitespace-nowrap">
                      <span className="sr-only">{limit.label}: {limit.value}</span>
                      <span aria-hidden="true" className="w-10 text-faint">{limit.shortLabel}</span>
                      {limit.remainingPercent === null
                        ? <span aria-hidden="true" className="w-[162px] text-faint max-[1180px]:w-[120px]">n/a</span>
                        : <>
                          <LimitMeter label={limit.label} remainingPercent={limit.remainingPercent} />
                          <span className="w-[66px] tabular-nums text-fg">{Math.round(limit.remainingPercent)}% left</span>
                          <span aria-hidden="true" className="w-9 text-faint max-[1180px]:hidden">{limit.reset}</span>
                        </>}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}
