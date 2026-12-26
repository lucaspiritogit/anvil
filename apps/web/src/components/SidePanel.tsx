import type { JSX, ReactNode } from 'react'
import './SidePanel.css'
import { Icon } from '../icons'
import { cn, toolbar } from '../ui'

export function SidePanel({ id, label, title, docked, animate = true, closeLabel, onClose, children }: {
  id?: string
  label: string
  title: string
  docked: boolean
  animate?: boolean
  closeLabel?: string
  onClose?: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <aside id={id} aria-label={label} className={cn('flex min-h-0 w-[340px] shrink-0 flex-col border-l border-line bg-canvas',
      onClose && animate && 'session-panel-enter',
      docked ? 'relative' : 'absolute inset-y-0 right-0 z-30 max-w-[92%] shadow-[-18px_0_40px_var(--float-shadow)]')}>
      <div className="flex h-11 shrink-0 items-center pr-2 pl-4">
        <h2 className="text-[13px] font-medium text-fg">{title}</h2>
        {onClose && <button type="button" className={cn(toolbar.icon, 'ml-auto size-7 rounded-ui-md!')} aria-label={closeLabel} title={`${closeLabel} (Esc)`} onClick={onClose}>
          <Icon icon="p-x" size={15} aria-hidden="true" />
        </button>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">{children}</div>
    </aside>
  )
}

export function PanelSection({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section aria-label={title} className="px-4 pt-1.5 pb-5">
      <div className="mb-1.5 flex min-h-6 items-center gap-2 text-[12px] text-dim">
        <h3 className="font-medium">{title}</h3>
        {aside !== undefined && <span className="ml-auto tabular-nums">{aside}</span>}
      </div>
      {children}
    </section>
  )
}

export function PanelRows({ children }: { children: ReactNode }): JSX.Element {
  return <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">{children}</dl>
}

export function PanelRow({ label, title, mono, children }: { label: string; title?: string; mono?: boolean; children: ReactNode }): JSX.Element {
  return (
    <>
      <dt className="text-dim">{label}</dt>
      <dd className={cn('min-w-0 text-right tabular-nums text-soft', mono ? 'flex h-5 items-center justify-end font-mono' : 'truncate')} title={title}>{children}</dd>
    </>
  )
}
