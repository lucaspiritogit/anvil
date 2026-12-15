import { useRef, useState, type JSX, type ReactNode } from 'react'
import { crewPresetKey, crewWorkflowFor, type CrewDefaults, type CrewPatternChoice, type CrewSeat, type CrewWorkflow } from '@anvil/protocol/crews'
import type { AgentDefinition } from '@anvil/protocol/types'
import { Icon } from '../icons'
import { PickerDialog } from './PickerDialog'
import { CrewWorkflowEditor } from './CrewWorkflowEditor'
import { CrewWorkerLogo } from './CrewWorkerChip'
import { presetError, workflowLabel, WorkflowList, WorkflowMark } from './WorkflowLibrary'
import { useStore } from '../state/store'
import { btn, cn, field } from '../ui'

export function ComposerCrewPicker({ pattern, selection, defaults, onSelect, workflow, onWorkflowChange, agents, builder, children, modified }: {
  pattern: CrewPatternChoice
  selection: string
  defaults: CrewDefaults
  onSelect: (key: string) => void
  workflow: CrewWorkflow
  onWorkflowChange: (workflow: CrewWorkflow | null) => void
  agents: AgentDefinition[]
  builder: CrewSeat
  children: ReactNode
  modified: boolean
}): JSX.Element {
  const [view, setView] = useState<'list' | 'edit' | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const saveSettings = useStore((state) => state.saveSettings)
  const trigger = useRef<HTMLButtonElement>(null)
  const preset = defaults.presets.find((entry) => crewPresetKey(entry) === selection)
  const label = preset?.name ?? workflowLabel(pattern)
  const resolved = crewWorkflowFor(pattern, workflow, builder)
  const seats = pattern === 'auto' ? [resolved.roles.builder?.[0] ?? builder, resolved.roles.orchestrator?.[0] ?? builder, ...resolved.roles.verifier ?? [], ...resolved.roles.reviewer ?? []] : Object.values(resolved.roles).flat()
  const single = pattern === 'single' && !preset && !workflow.roles.builder?.length
  const close = (): void => { setView(null); setName(null); setError('') }
  const validation = name === null ? '' : presetError(defaults, name)
  const save = async (): Promise<void> => {
    if (!name?.trim() || validation || saving || pattern === 'auto') return
    const entry = { name: name.trim(), pattern, workflow: resolved }
    setSaving(true)
    try {
      await saveSettings({ crewDefaults: { ...defaults, presets: [...defaults.presets, entry] } })
      onSelect(crewPresetKey(entry))
      close()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally { setSaving(false) }
  }
  return <div className="flex min-w-0 items-center gap-0.5">
    <button type="button" ref={trigger} aria-haspopup="dialog" aria-expanded={!!view} aria-label={`Workflow: ${label}`}
      onClick={() => setView('list')}
      className="flex h-[30px] min-w-0 items-center gap-2 px-2 font-mono text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline-accent">
      <WorkflowMark pattern={pattern} size={14} />
      <span className="max-w-36 truncate">{label}</span>
      {modified && <span title="Customized for this task" className="size-1.5 shrink-0 bg-accent" />}
      <Icon icon="chevron-down" size={12} className="shrink-0 text-dim" />
    </button>
    {single && children}
    {(!single || seats.length > 1) && <button type="button" aria-label="Customize workflow" title="Customize workflow" onClick={() => setView('edit')}
      className="flex h-[30px] shrink-0 items-center gap-1.5 px-2 font-mono text-xs text-dim hover:bg-hover hover:text-fg">
      {!single && seats.slice(0, 3).map((seat, i) => <CrewWorkerLogo key={i} worker={{ agentId: seat.agentId, model: seat.model ?? '' }} size={14} />)}
      {!single && seats.length > 3 && <span>+{seats.length - 3}</span>}
      {single && seats.length > 1 && <span>+{seats.length - 1}</span>}
      <Icon icon="pencil" size={13} />
    </button>}
    {view && <PickerDialog anchorRef={trigger} label="Crew workflow" onClose={close} compact={view === 'list'} wide={view === 'edit'}>
      <div className={cn('flex flex-col', view === 'list' ? 'max-h-[min(400px,calc(100dvh-18px))]' : 'h-full')}>
        <header className="flex items-center gap-2 border-b border-line bg-raised px-4 py-2">
          {view === 'edit' && <WorkflowMark pattern={pattern} />}
          <h3 className="min-w-0 flex-1 truncate font-mono text-xs font-semibold">{view === 'list' ? 'Choose workflow' : label + ' \u00b7 This task'}</h3>
          <button type="button" aria-label="Close" className={btn.icon} onClick={close}><Icon icon="x" size={14} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {view === 'list' ? <WorkflowList compact defaults={defaults} selected={selection} onPick={(key) => {
            if (key !== selection) onSelect(key)
            close()
          }} /> : <div className="p-4">
            <CrewWorkflowEditor pattern={pattern} workflow={workflow} agents={agents} fallback={builder} onChange={onWorkflowChange}
              roles={single ? ['reviewer'] : undefined} />
          </div>}
        </div>
        <footer className="flex flex-wrap items-center gap-2 border-t border-line p-2 text-xs">
          {view === 'list' ? <button type="button" className={cn(btn.ghost, 'flex w-full items-center justify-center gap-2')} onClick={() => setView('edit')}><Icon icon="pencil" size={13} />Customize workflow</button>
            : name !== null ? <>
              <input aria-label="Workflow name" maxLength={60} className={cn(field.control, 'min-w-0 flex-1 px-2 py-1.5')} placeholder="Workflow name" value={name}
                onChange={(event) => { setName(event.target.value); setError('') }} />
              <button type="button" className={btn.ghost} onClick={() => setName(null)}>Cancel</button>
              <button type="button" className={btn.primary} disabled={!name.trim() || !!validation || saving} onClick={() => void save()}>Save workflow</button>
              {(validation || error) && <p role="alert" className="w-full text-warn">{validation || error}</p>}
            </> : <>
              {modified && <button type="button" className={btn.ghost} onClick={() => onWorkflowChange(null)}>Reset</button>}
              {pattern !== 'auto' && <button type="button" className={btn.ghost} onClick={() => setName('')}>Save as workflow</button>}
              <button type="button" className={cn(btn.primary, 'ml-auto')} onClick={close}>Done</button>
            </>}
        </footer>
      </div>
    </PickerDialog>}
  </div>
}
