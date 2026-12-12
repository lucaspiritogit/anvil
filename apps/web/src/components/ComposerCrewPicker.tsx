import type { JSX } from 'react'
import { useRef, useState } from 'react'
import {
  AVAILABLE_CREW_PATTERNS, CREW_PATTERN_LABEL, CREW_PATTERN_ROLES, CREW_PROMPT_PREFIXES,
  type CrewPatternChoice, type CrewSeat, type CrewWorkflow
} from '@anvil/protocol/crews'
import type { AgentDefinition } from '@anvil/protocol/types'
import { Icon } from '../icons'
import { MenuSelect } from './MenuSelect'
import { PickerDialog } from './PickerDialog'
import { CrewLimits, CrewWorkflowEditor } from './CrewWorkflowEditor'
import { CrewWorkerLogo } from './CrewWorkerChip'
import { cn } from '../ui'

const PREFIX: Partial<Record<CrewPatternChoice, string>> = Object.fromEntries(Object.entries(CREW_PROMPT_PREFIXES).map(([prefix, pattern]) => [pattern, prefix]))

const PATTERN_DESCRIPTION: Record<CrewPatternChoice, string> = {
  auto: 'An orchestrator reads the task and picks the pattern. You can change it.',
  single: 'One agent session builds the task.',
  'builder-verifier': 'A fresh session checks the builder\'s commit; failures go back verbatim.',
  lanes: 'Parallel builders on separate parts of the repo, merged by Anvil.',
  'best-of-n': 'Several attempts in parallel; the check command picks the winner.',
  council: 'Models propose, vote anonymously, and one plan gets built.',
  'super-team': 'Council, then builder + verifier, then reviewers. For high-stakes work.'
}

export const CREW_PATTERN_CHOICES: CrewPatternChoice[] = ['auto', ...AVAILABLE_CREW_PATTERNS]

export function crewChoiceLabel(pattern: CrewPatternChoice): string {
  return pattern === 'auto' ? 'Auto' : CREW_PATTERN_LABEL[pattern]
}

export function ComposerCrewPicker({ pattern, onPatternChange, workflow, onWorkflowChange, agents, builder, unavailable }: {
  pattern: CrewPatternChoice
  onPatternChange: (pattern: CrewPatternChoice) => void
  workflow: CrewWorkflow
  onWorkflowChange: (workflow: CrewWorkflow) => void
  agents: AgentDefinition[]
  /** The composer's own agent and model, which builds the task and fills empty roles. */
  builder: CrewSeat
  /** Why crews cannot run for the current composer state, if they cannot. */
  unavailable?: string
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const roles = (pattern === 'auto' ? ['verifier', 'reviewer'] as const : CREW_PATTERN_ROLES[pattern].map((entry) => entry.role)).filter((role) => role !== 'builder')
  const seats = roles.flatMap((role) => {
    const chosen = workflow.roles[role] ?? []
    const min = pattern === 'auto' ? 0 : CREW_PATTERN_ROLES[pattern].find((entry) => entry.role === role)?.min ?? 0
    return chosen.length >= min ? chosen : [...chosen, ...Array.from({ length: min - chosen.length }, () => builder)]
  })
  const reviewers = workflow.roles.reviewer?.length ?? 0
  const crew = !unavailable
  return (
    <>
      <MenuSelect
        label="Pattern"
        title={unavailable ?? 'How agents work on this task'}
        icon="users"
        ghost
        value={unavailable ? 'single' : pattern}
        disabled={Boolean(unavailable)}
        options={CREW_PATTERN_CHOICES.map((value) => ({
          value, label: crewChoiceLabel(value),
          description: `${PATTERN_DESCRIPTION[value]}${PREFIX[value] ? ` Prefix: ${PREFIX[value]}` : ''}`
        }))}
        onChange={onPatternChange}
      />
      {crew && (
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`Crew: ${seats.length} agent${seats.length === 1 ? '' : 's'}${reviewers ? `, ${reviewers} reviewer${reviewers === 1 ? '' : 's'}` : ''}`}
          title="Choose the agents, models and reviewers for this task"
          onClick={() => setOpen(true)}
          className={cn('flex h-[30px] shrink-0 items-center gap-1.5 border border-line-strong px-2 font-mono text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent')}
        >
          <Icon icon={seats.length ? 'users' : 'plus'} size={14} className="text-dim" aria-hidden="true" />
          {seats.length ? (
            <span className="flex items-center gap-1">
              {seats.slice(0, 5).map((seat, index) => <CrewWorkerLogo key={index} worker={{ agentId: seat.agentId, model: seat.model ?? '' }} size={14} />)}
              {seats.length > 5 && <span className="text-dim">+{seats.length - 5}</span>}
            </span>
          ) : <span className="text-dim">Reviewers</span>}
        </button>
      )}
      {open && (
        <PickerDialog anchorRef={triggerRef} label="Crew workflow" onClose={() => setOpen(false)} wide>
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
              <h3 className="font-mono text-[11px] font-medium tracking-[0.12em] text-dim uppercase">{crewChoiceLabel(pattern)} · this task</h3>
              <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="grid size-7 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
                <Icon icon="x" size={14} aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
              <p className="mb-3 text-xs text-dim">
                {pattern === 'auto'
                  ? 'The builder is the model you picked in the composer. Triage fills any role the chosen pattern needs from Settings → Crews, or from the builder.'
                  : 'The builder is the model you picked in the composer. Defaults come from Settings → Crews.'}
              </p>
              <CrewWorkflowEditor pattern={pattern} roles={[...roles]} workflow={workflow} agents={agents} fallback={builder} onChange={onWorkflowChange} showLimits={false} />
              <div className="mt-4"><CrewLimits workflow={workflow} onChange={onWorkflowChange} pattern={pattern} /></div>
            </div>
          </div>
        </PickerDialog>
      )}
    </>
  )
}
