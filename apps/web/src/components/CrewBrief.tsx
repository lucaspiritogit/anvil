import type { JSX } from 'react'
import { cn } from '../ui'
import { MessageMarkdown } from './MessageMarkdown'

/** A brief the orchestrator wrote for workers, shown read-only and collapsed so the user can audit it. */
export function CrewBrief({ brief, label = 'Orchestrator brief · not your words', className }: { brief: string; label?: string; className?: string }): JSX.Element {
  return (
    <details className={cn('text-dim', className)}>
      <summary className="cursor-pointer select-none hover:text-fg">{label}</summary>
      <div className="mt-1 max-h-72 space-y-2 overflow-y-auto break-words border border-line bg-raised px-2 py-1.5 text-soft">
        <MessageMarkdown text={brief} />
      </div>
    </details>
  )
}
