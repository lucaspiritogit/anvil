import type { JSX, ReactNode, RefObject } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../icons'
import { cn } from '../ui'
import { PickerDialog } from './PickerDialog'

export interface PickerChoice {
  id: string
  label: string
  description?: string
  icon?: ReactNode
  disabled?: boolean
  onDelete?: () => void
}

function ChoiceDropdown({ anchorRef, label, children, onClose }: {
  anchorRef: RefObject<HTMLButtonElement | null>
  label: string
  children: ReactNode
  onClose: () => void
}): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = panelRef.current
    const anchor = anchorRef.current
    if (!panel || !anchor) return
    panel.showPopover()
    const position = (): void => {
      const bounds = anchor.getBoundingClientRect()
      const width = panel.getBoundingClientRect().width
      const zoom = width / Number.parseFloat(window.getComputedStyle(panel).width) || 1
      const top = bounds.bottom + 4
      panel.style.top = `${top / zoom}px`
      panel.style.left = `${Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)) / zoom}px`
      panel.style.maxHeight = `${Math.max(0, window.innerHeight - top - 8) / zoom}px`
    }
    position()
    const selected = panel.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    const target = panel.querySelector('input') ?? selected ?? panel.querySelector('button')
    target?.focus({ preventScroll: true })
    selected?.scrollIntoView({ block: 'nearest' })
    const observer = new ResizeObserver(position)
    observer.observe(anchor)
    observer.observe(panel)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      panel.hidePopover()
    }
  }, [anchorRef])

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      popover="auto"
      className="fixed inset-auto m-0 w-max min-w-48 max-w-[min(20rem,calc(100vw-16px))] overflow-y-auto overscroll-contain border border-line-strong bg-overlay p-0 text-fg shadow-lg"
      onToggle={(event) => { if (event.newState === 'closed') onClose() }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault()
          onClose()
          anchorRef.current?.focus()
        }
      }}
    >
      {children}
    </div>
  )
}

export function ChoicePickerDialog({ anchorRef, label, noun, choices, value, header, footer, onSelect, onClose, dropdown = false }: {
  dropdown?: boolean
  anchorRef: RefObject<HTMLButtonElement | null>
  label: string
  noun: string
  choices: PickerChoice[]
  value: string
  header?: ReactNode
  footer?: ReactNode
  onSelect: (id: string) => void
  onClose: () => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const filtered = choices.filter((choice) => `${choice.label} ${choice.id}`.toLowerCase().includes(query.trim().toLowerCase()))

  const Panel = dropdown ? ChoiceDropdown : PickerDialog
  const searchable = !dropdown || choices.length > 8 || query.length > 0

  return (
    <Panel anchorRef={anchorRef} label={label} onClose={onClose}>
      <div className={cn('flex flex-col', dropdown ? 'max-h-72' : 'h-full')}>
        {searchable && <div className="mx-3 flex items-center gap-2 border-b border-line focus-within:border-accent">
          <Icon icon="search" size={16} className="shrink-0 text-dim" aria-hidden="true" />
          <input
            type="search"
            aria-label={`Search ${noun}`}
            placeholder={`Search ${noun}…`}
            className={cn('min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-dim', dropdown ? 'py-2' : 'py-3.5')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                listRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
              }
            }}
          />
          <button type="button" aria-label={`Close ${noun} picker`} className="p-1 text-dim hover:bg-hover hover:text-fg focus-visible:outline-accent" onClick={onClose}>
            <Icon icon="x" size={14} aria-hidden="true" />
          </button>
        </div>}
        {header}
        <div
          ref={listRef}
          role="group"
          aria-label={noun}
          className={cn('min-h-0 overflow-y-auto', dropdown ? 'p-1' : 'flex-1 p-2')}
          onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([data-picker-action])')]
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
            if (index < 0) return
            event.preventDefault()
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
            buttons[next]?.focus()
          }}
        >
          {filtered.map((choice) => (
            <div key={choice.id} className={cn('flex items-stretch', !dropdown && 'mb-1', choice.id === value && 'bg-hover')}>
            <button
              type="button"
              aria-label={choice.label}
              aria-description={choice.description}
              aria-pressed={choice.id === value}
              disabled={choice.disabled}
              title={choice.label}
              onClick={() => onSelect(choice.id)}
              className={cn('flex min-w-0 flex-1 items-center text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-45', dropdown ? 'gap-2 px-2 py-2' : 'gap-3 px-3 py-3')}
            >
              {choice.icon}
              <span className={cn('min-w-0 flex-1', dropdown && 'flex items-center justify-between gap-3')}>
                <span className="block truncate text-xs font-medium">{choice.label}</span>
                {choice.description && <span className="block shrink-0 text-[11px] text-dim">{choice.description}</span>}
              </span>
              {choice.id === value && <Icon icon="check" size={16} className="shrink-0 text-accent" aria-hidden="true" />}
            </button>
            {choice.onDelete && <button type="button" data-picker-action aria-label={`Delete ${choice.label}`} title={`Delete ${choice.label}`}
              className="shrink-0 px-3 text-dim hover:bg-hover hover:text-danger focus-visible:outline-2 focus-visible:outline-accent"
              onClick={choice.onDelete}>
              <Icon icon="trash" size={16} aria-hidden="true" />
            </button>}
            </div>
          ))}
          {!filtered.length && <p role="status" className="px-3 py-6 text-center text-xs text-dim">No {noun} match your search.</p>}
        </div>
        {footer}
      </div>
    </Panel>
  )
}
