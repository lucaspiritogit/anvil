import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import type { JSX } from 'react'
import {
  CREW_DEFAULT_ROLES, CREW_PATTERNS, CREW_PATTERN_ROLES, CREW_ROLE_LABEL, DEFAULT_CREW_MAX_ROUNDS, REVIEW_LENSES, REVIEW_LENS_LABEL,
  type CrewPatternChoice, type CrewRole, type CrewSeat, type CrewWorkflow, type ReviewLens
} from '@anvil/protocol/crews'
import type { AgentDefinition } from '@anvil/protocol/types'
import { useAgentModels } from '../state/agent-models'
import { Icon } from '../icons'
import { ComposerModelPicker } from './ComposerModelPicker'
import { MenuSelect } from './MenuSelect'
import { field } from '../ui'

const ROLE_HINT: Record<CrewRole, string> = {
  builder: 'Writes the change in the task worktree.',
  verifier: 'Fresh sessions that check the builder\'s commit. A different provider catches different mistakes.',
  orchestrator: 'Triages the task, plans lanes and writes the council\'s final plan. It never writes code.',
  lane: 'Builds one part of the repository in its own worktree, at the same time as the other lanes.',
  candidate: 'Each builds the whole task on its own; the project\'s checks pick the winner.',
  seat: 'Each proposes an approach without seeing the others.',
  juror: 'Ranks the proposals without knowing which model wrote them.',
  reviewer: 'Reviews the finished change through one lens. Findings become notes on the diff.'
}

/** The roles shown when triage picks the pattern: the ones the user may want to choose ahead. */
const AUTO_ROLES = [{ role: 'builder' as const, min: 1, max: 1 }, { role: 'orchestrator' as const, min: 1, max: 1 }, { role: 'verifier' as const, min: 0, max: 3 }, { role: 'reviewer' as const, min: 0, max: 6 }]

/** Every role a default workflow can fill, each optional, with the largest count any pattern allows. */
const DEFAULT_ROLE_ENTRIES = CREW_DEFAULT_ROLES.map((role) => ({
  role, min: 0, max: Math.max(...CREW_PATTERNS.flatMap((pattern) => CREW_PATTERN_ROLES[pattern].filter((entry) => entry.role === role).map((entry) => entry.max)))
}))

function nextLens(seats: CrewSeat[]): ReviewLens {
  return REVIEW_LENSES.find((lens) => !seats.some((seat) => seat.lens === lens)) ?? REVIEW_LENSES[0]
}

export function crewAgents(agents: AgentDefinition[]): AgentDefinition[] {
  return agents.filter((agent) => agentCapabilities(agent).crew)
}

function SeatRow({ seat, agents, onChange, onRemove, removable, label, lens }: {
  seat: CrewSeat
  lens?: boolean
  agents: AgentDefinition[]
  onChange: (seat: CrewSeat) => void
  onRemove: () => void
  removable: boolean
  label: string
}): JSX.Element {
  const catalogue = useAgentModels(seat.agentId)
  const capabilities = seat.model ? catalogue?.reasoningByModel?.[seat.model] : undefined
  const efforts = capabilities?.options ?? []
  const select = (agentId: string, model: string, reasoningEffort?: string): void =>
    onChange({ agentId, model, ...(reasoningEffort ? { reasoningEffort } : {}), ...(seat.lens ? { lens: seat.lens } : {}) })
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={label}>
      <div className="min-w-0 flex-[1_1_200px] [&>button]:w-full [&>button>span.truncate]:flex-1 [&>button>span.truncate]:text-left">
        <ComposerModelPicker agents={agents} agentId={seat.agentId} selectedModels={{ [seat.agentId]: seat.model ?? '' }}
          value={seat.model ?? ''} onChange={select} effort={{ value: seat.reasoningEffort, options: efforts, onChange: select }}
          fallbackLabel={agents.find((agent) => agent.id === seat.agentId)?.label ?? seat.agentId} />
      </div>
      {lens && (
        <MenuSelect
          label={`${label} lens`}
          title="What this reviewer looks for"
          value={seat.lens ?? 'edge-cases'}
          options={REVIEW_LENSES.map((value) => ({ value, label: REVIEW_LENS_LABEL[value] }))}
          onChange={(value) => onChange({ ...seat, lens: value })}
          className="w-[130px]"
        />
      )}
      {removable && (
        <button type="button" aria-label={`Remove ${label}`} title={`Remove ${label}`} onClick={onRemove}
          className="grid size-[30px] shrink-0 place-items-center border border-line-strong text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
          <Icon icon="x" size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

/** One row per role the pattern needs, each with its agents and models. */
export function CrewWorkflowEditor({ pattern, workflow, agents, fallback, onChange, roles, showLimits = true, defaults = false }: {
  pattern: CrewPatternChoice
  workflow: CrewWorkflow
  agents: AgentDefinition[]
  /** The seat a role starts from when the workflow leaves it empty. */
  fallback: CrewSeat
  onChange: (workflow: CrewWorkflow) => void
  /** Restrict which roles are editable, e.g. when the composer already picks the builder. */
  roles?: CrewRole[]
  showLimits?: boolean
  /** Edit the workspace defaults: every role, each optional. */
  defaults?: boolean
}): JSX.Element {
  const capable = crewAgents(agents)
  const setSeats = (role: CrewRole, seats: CrewSeat[]): void => onChange({ ...workflow, roles: { ...workflow.roles, [role]: seats } })
  const entries = (defaults ? DEFAULT_ROLE_ENTRIES : pattern === 'auto' ? AUTO_ROLES : CREW_PATTERN_ROLES[pattern]).filter((entry) => !roles || roles.includes(entry.role))
  return (
    <div className="grid gap-3">
      {entries.map(({ role, min, max }) => {
        const saved = workflow.roles[role] ?? []
        const seats = saved.length >= min ? saved : [...saved, ...Array.from({ length: min - saved.length }, () => fallback)]
        const label = CREW_ROLE_LABEL[role]
        return (
          <div key={role} className="grid min-w-0 gap-1.5">
            {seats.length > 0 && <span title={ROLE_HINT[role]} className="mb-1 font-mono text-[11px] uppercase tracking-wider text-soft">
              {label}{seats.length > 1 ? `s (${seats.length})` : ''}
            </span>}
            {seats.map((seat, index) => (
              <SeatRow
                key={index}
                seat={seat}
                agents={capable}
                label={seats.length > 1 ? `${label} ${index + 1}` : label}
                removable={seats.length > min}
                lens={role === 'reviewer'}
                onChange={(next) => setSeats(role, seats.map((current, position) => position === index ? next : current))}
                onRemove={() => setSeats(role, seats.filter((_, position) => position !== index))}
              />
            ))}
            {seats.length < max && (
              <button type="button" onClick={() => {
                const seat = seats.at(-1) ?? fallback
                setSeats(role, [...seats, role === 'reviewer' ? { agentId: seat.agentId, ...(seat.model ? { model: seat.model } : {}), lens: nextLens(seats) } : seat])
              }}
                title={ROLE_HINT[role]} className="flex h-6 w-fit items-center gap-1.5 px-1 text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
                <Icon icon="plus" size={13} aria-hidden="true" />Add {label.toLowerCase()}
              </button>
            )}
          </div>
        )
      })}
      {showLimits && <details className="border-t border-line pt-3"><summary className="mb-2 cursor-pointer font-mono text-xs text-dim hover:text-fg">Execution limits</summary><CrewLimits workflow={workflow} onChange={onChange} pattern={pattern} /></details>}
    </div>
  )
}

export function CrewLimits({ workflow, onChange, pattern, all = false }: {
  workflow: CrewWorkflow
  onChange: (workflow: CrewWorkflow) => void
  pattern?: CrewPatternChoice
  /** Show every setting, as Settings does; the composer shows only those that apply. */
  all?: boolean
}): JSX.Element {
  const scored = all || pattern === 'best-of-n' || pattern === 'auto'
  return (
    <div className="grid gap-3">
    <div className="flex flex-wrap gap-3">
      <label className="grid gap-1 text-xs text-dim">
        Fix rounds
        <input type="number" min={0} max={10} className={`${field.sized} w-[90px]`} value={workflow.maxRounds}
          onChange={(event) => onChange({ ...workflow, maxRounds: clamp(event.currentTarget.valueAsNumber, 0, 10, DEFAULT_CREW_MAX_ROUNDS) })} />
      </label>
      <label className="grid gap-1 text-xs text-dim">
        Parallel sessions
        <input type="number" min={1} max={16} className={`${field.sized} w-[90px]`} value={workflow.maxParallelSessions ?? 4}
          onChange={(event) => onChange({ ...workflow, maxParallelSessions: clamp(event.currentTarget.valueAsNumber, 1, 16, 4) })} />
      </label>
      <label className="grid gap-1 text-xs text-dim">
        Budget (USD)
        <input type="number" min={0} step={0.5} placeholder="No limit" className={`${field.sized} w-[110px]`} value={workflow.budgetUsd ?? ''}
          onChange={(event) => {
            const value = event.currentTarget.valueAsNumber
            const { budgetUsd: _omit, ...rest } = workflow
            onChange(Number.isFinite(value) && value > 0 ? { ...rest, budgetUsd: value } : rest)
          }} />
      </label>
    </div>
    {scored && (
      <label className="grid gap-1 text-xs text-dim">
        Eval command for best of N (runs after the check command; passing scores higher)
        <input type="text" placeholder="e.g. npm run bench" className={`${field.sized} w-full max-w-[420px] font-mono`} value={workflow.evalCommand ?? ''}
          onChange={(event) => {
            const value = event.currentTarget.value
            const { evalCommand: _omit, ...rest } = workflow
            onChange(value.trim() ? { ...rest, evalCommand: value } : rest)
          }} />
      </label>
    )}
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {(all || pattern === 'auto') && (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={Boolean(workflow.confirmTriage)}
            onChange={(event) => onChange({ ...workflow, confirmTriage: event.currentTarget.checked })} />
          Ask me before starting the pattern triage picks
        </label>
      )}
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={workflow.reviewFix !== false}
          onChange={(event) => onChange({ ...workflow, reviewFix: event.currentTarget.checked })} />
        Send blocking review findings back for one fix
      </label>
    </div>
    </div>
  )
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
}
