import { useRef, useState, type JSX } from 'react'
import {
  AVAILABLE_CREW_PATTERNS, CREW_PATTERN_LABEL, crewPresetKey, crewWorkflowFor,
  type CrewDefaults, type CrewPatternChoice, type CrewPreset, type CrewSeat, type CrewWorkflow
} from '@anvil/protocol/crews'
import type { AgentDefinition } from '@anvil/protocol/types'
import { Icon, type IconName } from '../icons'
import { ComposerOptionTooltip } from './ComposerOptionTooltip'
import { btn, cn, field } from '../ui'
import { CrewLimits, CrewWorkflowEditor } from './CrewWorkflowEditor'
import { CrewSkills } from './CrewSkills'
import { MenuSelect } from './MenuSelect'

export const choices: CrewPatternChoice[] = ['auto', ...AVAILABLE_CREW_PATTERNS]
export const workflowLabel = (pattern: CrewPatternChoice): string => pattern === 'auto' ? 'Auto' : CREW_PATTERN_LABEL[pattern]
const descriptions: Record<CrewPatternChoice, string> = {
  auto: 'Let Anvil choose', single: 'One builder', 'builder-verifier': 'Build, then check',
  lanes: 'Split work in parallel', 'best-of-n': 'Compare attempts', council: 'Vote on a plan', 'super-team': 'Plan, build, verify and review'
}
const icons: Record<CrewPatternChoice, IconName> = {
  auto: 'sparkles', single: 'bot', 'builder-verifier': 'shield-check', lanes: 'git-branch',
  'best-of-n': 'layers', council: 'users', 'super-team': 'waypoints'
}
const details: Record<CrewPatternChoice, string> = {
  auto: 'Anvil assesses the task and chooses a workflow before work begins.',
  single: 'One agent handles the task from start to finish.',
  'builder-verifier': 'One agent builds the solution. A second agent checks it against your request.',
  lanes: 'Agents work on separate parts of the task in parallel, then combine their changes.',
  'best-of-n': 'Several agents tackle the same task independently. Checks help pick the strongest result.',
  council: 'Models propose different plans and vote on which one to build.',
  'super-team': 'A team plans the work, builds the solution, verifies it and reviews the changes.'
}

export function WorkflowMark({ pattern, size = 16 }: { pattern: CrewPatternChoice; size?: number }): JSX.Element {
  return <Icon icon={icons[pattern]} size={size} className="shrink-0 text-accent" />
}

export function WorkflowList({ defaults, selected, onPick, compact = false }: {
  compact?: boolean
  defaults: CrewDefaults
  selected?: string
  onPick: (key: string, pattern: CrewPatternChoice, preset?: CrewPreset) => void
}): JSX.Element {
  const row = (pattern: CrewPatternChoice, preset?: CrewPreset): JSX.Element => {
    const key = preset ? crewPresetKey(preset) : pattern
    const label = preset?.name ?? workflowLabel(pattern)
    const active = selected === key
    const button = (tooltipId?: string): JSX.Element => <button key={key} type="button" aria-pressed={active}
      aria-describedby={tooltipId} onClick={() => onPick(key, pattern, preset)}
      className={cn('flex w-full items-center border-l-2 px-3 text-left hover:bg-hover focus-visible:outline-accent',
        compact ? 'h-9 gap-2.5 text-[13px]' : 'min-h-10 gap-3 text-sm',
        active ? 'border-accent bg-ember-950' : 'border-transparent')}>
      <WorkflowMark pattern={pattern} />
      <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
      {compact ? active && <Icon icon="check" size={14} className="text-accent" />
        : <span className="max-w-[44%] truncate text-xs text-dim">{preset ? workflowLabel(pattern) : descriptions[pattern]}</span>}
    </button>
    if (!compact) return button()
    return <ComposerOptionTooltip key={key} side title={preset ? `${label} · ${workflowLabel(pattern)}` : label}
      description={details[pattern]}>{button}</ComposerOptionTooltip>
  }
  return <div>
    {defaults.presets.length > 0 && <>
      <h4 className={caption}>Saved workflows</h4>
      {defaults.presets.map((preset) => row(preset.pattern, preset))}
    </>}
    {(!compact || defaults.presets.length > 0) && <h4 className={caption}>Built-in workflows</h4>}
    {choices.map((pattern) => row(pattern))}
  </div>
}

const caption = 'px-4 py-2 font-mono text-[11px] uppercase tracking-widest text-dim'
export function presetError(defaults: CrewDefaults, name: string, original?: CrewPreset): string {
  if (!original && defaults.presets.length >= 20) return 'The workspace already has 20 workflows.'
  if (defaults.presets.some((item) => item.name !== original?.name && item.name.toLowerCase() === name.trim().toLowerCase())) return 'This name is already in use.'
  return ''
}

export function WorkflowLibrary({ defaults, agents, fallback, onChange, onFactories }: {
  onFactories: () => void
  defaults: CrewDefaults
  agents: AgentDefinition[]
  fallback: CrewSeat
  onChange: (defaults: CrewDefaults) => void
}): JSX.Element {
  const [draft, setDraft] = useState<CrewPreset | null>(null)
  const [original, setOriginal] = useState<CrewPreset>()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const roleDefaults = useRef<HTMLDetailsElement>(null)
  const changeWorkflow = (workflow: CrewWorkflow): void => onChange({ ...defaults, workflow })
  const close = (): void => { setDraft(null); setOriginal(undefined); setConfirmDelete(false) }
  const save = (next?: CrewPreset): void => {
    const presets = original ? defaults.presets.flatMap((item) => item.name === original.name ? (next ? [next] : []) : [item])
      : next ? [...defaults.presets, next] : defaults.presets
    const defaultWorkflow = original && defaults.defaultWorkflow === crewPresetKey(original)
      ? next ? crewPresetKey(next) : 'single' : defaults.defaultWorkflow
    onChange({ ...defaults, presets, defaultWorkflow })
    close()
  }
  if (draft) {
    const error = presetError(defaults, draft.name, original)
    return <section className="grid gap-4 border border-line bg-raised p-4">
      <div className="flex items-center gap-3">
        <WorkflowMark pattern={draft.pattern} />
        <h3 className="text-sm font-semibold">{workflowLabel(draft.pattern)}</h3>
        <button type="button" className={cn(btn.ghost, 'ml-auto')} onClick={close}>Cancel</button>
      </div>
      <input aria-label="Workflow name" maxLength={60} placeholder="Name this workflow" value={draft.name}
        className={field.control} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      <CrewWorkflowEditor pattern={draft.pattern} workflow={draft.workflow} agents={agents} fallback={fallback}
        onChange={(workflow) => setDraft({ ...draft, workflow })} />
      {error && <p role="alert" className="text-xs text-warn">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {original && <>
          <button type="button" className={cn(btn.ghost, 'text-danger')} onClick={() => confirmDelete ? save() : setConfirmDelete(true)}>{confirmDelete ? 'Confirm delete' : 'Delete'}</button>
          <button type="button" className={btn.ghost} onClick={() => {
            setOriginal(undefined)
            setConfirmDelete(false)
            setDraft({ ...draft, name: draft.name.slice(0, 55) + ' copy' })
          }}>Duplicate</button>
        </>}
        <button type="button" className={cn(btn.primary, 'ml-auto')} disabled={!draft.name.trim() || !!error}
          onClick={() => save({ ...draft, name: draft.name.trim() })}>Save workflow</button>
      </div>
    </section>
  }
  return <div className="grid gap-4">
    <section className="border border-line bg-raised">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
        <h3 className="text-sm font-medium">Default workflow</h3>
        <MenuSelect label="Default workflow" value={defaults.defaultWorkflow ?? 'single'}
          options={[...defaults.presets.map((preset) => ({ value: crewPresetKey(preset), label: preset.name })), ...choices.map((value) => ({ value, label: workflowLabel(value) }))]}
          onChange={(defaultWorkflow) => onChange({ ...defaults, defaultWorkflow })} />
      </div>
      <WorkflowList defaults={defaults} selected={defaults.defaultWorkflow ?? 'single'} onPick={(_, pattern, preset) => {
        if (pattern === 'auto') {
          if (roleDefaults.current) {
            roleDefaults.current.open = true
            roleDefaults.current.scrollIntoView({ block: 'start' })
          }
          return
        }
        setOriginal(preset)
        setDraft(preset ?? { name: '', pattern, workflow: crewWorkflowFor(pattern, defaults.workflow, fallback) })
      }} />
    </section>
    <button type="button" onClick={onFactories} className="flex items-center gap-2 text-xs text-dim hover:text-fg focus-visible:outline-accent">
      <Icon icon="layers" size={14} /> Manage Open Factory blueprints in Factories <Icon icon="chevron-right" size={13} />
    </button>
    <section className="divide-y divide-line border border-line bg-raised">
      <details className="p-4" ref={roleDefaults}>
        <summary className="cursor-pointer text-sm">Role defaults</summary>
        <div className="mt-4"><CrewWorkflowEditor pattern="auto" defaults agents={agents} fallback={fallback} workflow={defaults.workflow} onChange={changeWorkflow} showLimits={false} /></div>
      </details>
      <details className="p-4">
        <summary className="cursor-pointer text-sm">Execution limits <span className="ml-3 font-mono text-xs text-dim">{defaults.workflow.maxRounds} fix {defaults.workflow.maxRounds === 1 ? 'round' : 'rounds'} · {defaults.workflow.maxParallelSessions ?? 4} parallel</span></summary>
        <div className="mt-4"><CrewLimits all workflow={defaults.workflow} onChange={changeWorkflow} /></div>
      </details>
      <details className="p-4"><summary className="cursor-pointer text-sm">Agent skills</summary><CrewSkills /></details>
    </section>
  </div>
}
