import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { TASK_EVENT_CATEGORIES, type TaskEventCategory } from '@anvil/protocol/types'
import { Icon } from '../../icons'
import { cn } from '../../ui'
import { CrewWorkerLogo } from '../CrewWorkerChip'
import type { CrewOutputFilter } from '../TaskOutput'
import { STEP_TYPE_LABEL, STEP_TYPES, type OutputMode, type StepType } from '../output-steps'

export type OutputFilterCategory = TaskEventCategory | 'mcp_tool'

const OUTPUT_FILTER_CATEGORIES: OutputFilterCategory[] = [...TASK_EVENT_CATEGORIES, 'mcp_tool']

const OUTPUT_MODES: { value: OutputMode; label: string; hint: string }[] = [
  { value: 'focus', label: 'Focus', hint: 'Routine steps folded' },
  { value: 'all', label: 'All steps', hint: 'Every step on its own row' },
  { value: 'raw', label: 'Raw', hint: 'Unformatted event log' }
]

function MenuItem({ pressed, onClick, label, name, hint, count, shortcut, children }: {
  pressed: boolean
  onClick: () => void
  label: string
  name?: string
  hint?: string
  count?: number
  shortcut?: string
  children?: ReactNode
}): JSX.Element {
  return (
    <button type="button" aria-pressed={pressed} aria-label={name ?? label} title={hint} onClick={onClick}
      className={cn('flex h-7 w-full items-center gap-2 rounded-ui-sm px-2 text-left text-[13px] hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent', pressed ? 'text-fg' : 'text-dim')}>
      <Icon icon="check" size={13} aria-hidden="true" className={cn('shrink-0', !pressed && 'opacity-0')} />
      {children}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span aria-hidden="true" className="text-xs tabular-nums text-faint">{count}</span>}
      {shortcut && <kbd aria-hidden="true" className="rounded-ui-xs bg-hover px-1.5 font-sans text-[11px] uppercase text-dim">{shortcut}</kbd>}
    </button>
  )
}

function MenuGroup({ label, role = 'group', children }: { label: string; role?: string; children: ReactNode }): JSX.Element {
  return (
    <div role={role} aria-label={label} className="border-t border-line p-1 first:border-t-0">
      <div aria-hidden="true" className="px-2 pb-0.5 pt-1.5 text-[11.5px] text-faint">{label}</div>
      {children}
    </div>
  )
}

export function OutputMenu({ mode, onMode, filtersEnabled, typeCounts, hiddenTypes, onType, categoryCounts, silentCategories, onCategory, details, onDetail, crew }: {
  mode: OutputMode
  onMode: (mode: OutputMode) => void
  filtersEnabled: boolean
  typeCounts: ReadonlyMap<StepType, number>
  hiddenTypes: ReadonlySet<StepType>
  onType: (type: StepType) => void
  categoryCounts: ReadonlyMap<OutputFilterCategory, number>
  silentCategories: ReadonlySet<OutputFilterCategory>
  onCategory: (category: OutputFilterCategory) => void
  details: { edits: boolean; results: boolean }
  onDetail: (kind: 'edits' | 'results') => void
  crew?: CrewOutputFilter
}): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const filtered = filtersEnabled && (hiddenTypes.size > 0 || silentCategories.size > 0 || !!crew?.workerId)

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  return (
    <div ref={root} className="relative"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus({ preventScroll: true })
      }}>
      <button ref={trigger} type="button" aria-label="Output view" aria-expanded={open} title={filtered ? 'Output view, some events are hidden' : 'Output view'} onClick={() => setOpen(!open)}
        className={cn('flex h-7 items-center gap-1.5 rounded-ui-md px-2 text-[12.5px] hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent', open ? 'bg-hover text-fg' : 'text-dim')}>
        {filtered && <span aria-hidden="true" className="size-1.5 rounded-full bg-fg" />}
        {OUTPUT_MODES.find((option) => option.value === mode)?.label}
        <Icon icon="chevron-down" size={12} aria-hidden="true" className="text-faint" />
      </button>
      {open && <div className="transcript-menu absolute right-0 top-full z-40 mt-1 max-h-[min(62vh,560px)] w-60 overflow-y-auto overscroll-contain rounded-ui-lg border border-line-strong bg-overlay shadow-[0_12px_32px_var(--float-shadow)]">
        <MenuGroup label="Output mode">
          {OUTPUT_MODES.map(({ value, label, hint }) => <MenuItem key={value} pressed={mode === value} label={label} hint={hint} onClick={() => onMode(value)} />)}
        </MenuGroup>
        {filtersEnabled && <>
          <MenuGroup label="Open by default">
            <MenuItem pressed={details.edits} label="Edits" name="edits" shortcut="e" onClick={() => onDetail('edits')} />
            <MenuItem pressed={details.results} label="Results" name="results" shortcut="r" onClick={() => onDetail('results')} />
          </MenuGroup>
          {crew && crew.workers.length > 0 && <MenuGroup label="Crew workers" role="toolbar">
            <MenuItem pressed={crew.workerId === null} label="All agents" onClick={() => crew.onChange(null)} />
            {crew.workers.map((worker) => <MenuItem key={worker.id} pressed={crew.workerId === worker.id} label={worker.label}
              hint={`Show only ${worker.label}'s output`} onClick={() => crew.onChange(crew.workerId === worker.id ? null : worker.id)}>
              <CrewWorkerLogo worker={worker} size={12} />
            </MenuItem>)}
          </MenuGroup>}
          {typeCounts.size > 0 && <MenuGroup label="Step types">
            {STEP_TYPES.filter((type) => typeCounts.get(type)).map((type) => {
              const count = typeCounts.get(type) ?? 0
              return <MenuItem key={type} pressed={!hiddenTypes.has(type)} label={STEP_TYPE_LABEL[type]} count={count}
                name={`${STEP_TYPE_LABEL[type]}, ${count} step${count === 1 ? '' : 's'}`} onClick={() => onType(type)} />
            })}
          </MenuGroup>}
          <MenuGroup label="Event types">
            {OUTPUT_FILTER_CATEGORIES.map((category) => <MenuItem key={category} pressed={!silentCategories.has(category)} label={category} count={categoryCounts.get(category) ?? 0}
              onClick={() => onCategory(category)} />)}
          </MenuGroup>
        </>}
      </div>}
    </div>
  )
}
