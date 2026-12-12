import type { JSX } from 'react'
import {
  CREW_DEFAULT_ROLES, CREW_PATTERNS, CREW_PATTERN_ROLES, CREW_ROLE_LABEL, DEFAULT_CREW_MAX_ROUNDS, DEFAULT_LARGE_CHANGE_LINES, REVIEW_LENSES, REVIEW_LENS_LABEL,
  type CrewPatternChoice, type CrewRole, type CrewSeat, type CrewWorkflow, type ReviewLens
} from '@anvil/protocol/crews'
import type { AgentDefinition } from '@anvil/protocol/types'
import { useAgentModels } from '../state/agent-models'
import { catalogueModelOptions } from '../model-options'
import { Icon } from '../icons'
import { ProviderModelSelect } from './ProviderModelSelect'
import { MenuSelect } from './MenuSelect'
import { CrewWorkerLogo } from './CrewWorkerChip'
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
const AUTO_ROLES = [{ role: 'verifier' as const, min: 0, max: 3 }, { role: 'reviewer' as const, min: 0, max: 6 }]

/** Every role a default workflow can fill, each optional, with the largest count any pattern allows. */
const DEFAULT_ROLE_ENTRIES = CREW_DEFAULT_ROLES.map((role) => ({
  role, min: 0, max: Math.max(...CREW_PATTERNS.flatMap((pattern) => CREW_PATTERN_ROLES[pattern].filter((entry) => entry.role === role).map((entry) => entry.max)))
}))

function nextLens(seats: CrewSeat[]): ReviewLens {
  return REVIEW_LENSES.find((lens) => !seats.some((seat) => seat.lens === lens)) ?? REVIEW_LENSES[0]
}

export function crewAgents(agents: AgentDefinition[]): AgentDefinition[] {
  return agents.filter((agent) => agent.executionProtocol)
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
  const defaultEffort = efforts.find((option) => option.id === capabilities?.default)
  const models = catalogueModelOptions(catalogue, seat.agentId, seat.model ?? '')
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="grid size-[30px] shrink-0 place-items-center border border-line bg-canvas">
        <CrewWorkerLogo worker={{ agentId: seat.agentId, model: seat.model ?? '' }} size={16} />
      </span>
      <MenuSelect
        label={`${label} agent`}
        value={seat.agentId}
        options={agents.map((agent) => ({ value: agent.id, label: agent.label }))}
        onChange={(agentId) => onChange({ agentId, ...(seat.lens ? { lens: seat.lens } : {}) })}
        className="w-[140px]"
      />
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
      <div className="min-w-[180px] flex-1">
        {models.length ? (
          <MenuSelect
            label={`${label} model`}
            value={seat.model ?? ''}
            options={[{ value: '', label: 'Agent default' }, ...models.map((option) => ({ value: option.id, label: option.name, description: option.name === option.id ? undefined : option.id }))]}
            onChange={(model) => onChange({ ...seat, model: model || undefined, reasoningEffort: undefined })}
            className="w-full"
          />
        ) : (
          <ProviderModelSelect
            models={[]}
            loading={!catalogue}
            error={catalogue?.error}
            value={seat.model ?? ''}
            onChange={(model) => onChange({ ...seat, model: model || undefined, reasoningEffort: undefined })}
          />
        )}
      </div>
      <MenuSelect
        label={`${label} effort`}
        title="Thinking"
        icon="brain"
        value={efforts.some((option) => option.id === seat.reasoningEffort) ? seat.reasoningEffort! : ''}
        disabled={!efforts.length}
        placeholder={!catalogue ? 'Loading…' : 'No effort'}
        options={efforts.length ? [
          { value: '', label: defaultEffort ? `Default (${defaultEffort.level})` : 'Default' },
          ...efforts.map((option, index) => ({ value: option.id, label: option.level, meter: { level: index + 1, max: efforts.length } }))
        ] : []}
        onChange={(effort) => {
          const { reasoningEffort: _omit, ...rest } = seat
          onChange(effort ? { ...rest, reasoningEffort: effort } : rest)
        }}
        className="w-[150px]"
      />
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
    <div className="grid gap-4">
      {entries.map(({ role, min, max }) => {
        const saved = workflow.roles[role] ?? []
        const seats = saved.length >= min ? saved : [...saved, ...Array.from({ length: min - saved.length }, () => fallback)]
        const label = CREW_ROLE_LABEL[role]
        return (
          <fieldset key={role} className="grid min-w-0 gap-2">
            <legend className="mb-1 flex w-full items-baseline justify-between gap-3">
              <span className="text-sm font-medium">{label}{max > 1 ? 's' : ''}{min === 0 && <span className="ml-1.5 text-xs font-normal text-dim">optional</span>}</span>
              <span className="text-xs text-dim">{ROLE_HINT[role]}</span>
            </legend>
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
                className="flex h-[30px] w-fit items-center gap-1.5 border border-dashed border-line-strong px-2 text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
                <Icon icon="plus" size={13} aria-hidden="true" />Add {label.toLowerCase()}
              </button>
            )}
          </fieldset>
        )
      })}
      {showLimits && <CrewLimits workflow={workflow} onChange={onChange} pattern={pattern} />}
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
      <label className="grid gap-1 text-xs text-dim" title="Changes this large get security and edge-case reviewers even when none were chosen. 0 turns it off.">
        Review changes over (lines)
        <input type="number" min={0} max={100000} step={50} className={`${field.sized} w-[110px]`} value={workflow.largeChangeLines ?? DEFAULT_LARGE_CHANGE_LINES}
          onChange={(event) => onChange({ ...workflow, largeChangeLines: clamp(event.currentTarget.valueAsNumber, 0, 100000, DEFAULT_LARGE_CHANGE_LINES) })} />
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
