import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { useRef, useState } from 'react'
import type { FactoryModel } from '@anvil/protocol/factories'
import { describeModel } from '../model-options'
import { useStore } from '../state/store'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { AgentIcon } from './AgentIcon'
import { ModelPickerDialog } from './ComposerModelPicker'

export function FactoryModelPicker({ label, value, inherited, onChange }: {
  label: string
  value?: FactoryModel
  inherited?: FactoryModel
  onChange: (model?: FactoryModel) => void
}) {
  const agents = useStore(state => state.agents).filter(agent => !agentCapabilities(agent).localTasksOnly).map(agent => {
    if (agent.id === 'codex') return { ...agent, label: 'OpenAI · Codex' }
    if (agent.id === 'claude') return { ...agent, label: 'Anthropic · Claude' }
    return agent
  })
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const model = value ?? inherited
  const agent = agents.find(candidate => candidate.id === model?.agentId)
  const name = model ? describeModel(model.model, model.agentId).name : 'Session model'
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <span className="mr-auto text-xs text-soft">{label}</span>
    <button type="button" ref={trigger} aria-label={label + ' · ' + name} aria-haspopup="dialog" aria-expanded={open}
      title={model ? agent?.label + ' · ' + model.model : 'Uses the model selected when the run starts'}
      className="flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-ui-sm border border-line-strong bg-overlay px-2 text-xs hover:bg-hover focus-visible:outline-accent"
      onClick={() => setOpen(true)}>
      {agent ? <AgentIcon agentId={agent.id} label={agent.label} size={14} /> : <Icon icon={FEATURE_ICON.model} size={14} />}
      <span className="truncate">{name}</span>
      {!value && inherited && <span className="text-dim">Inherited</span>}
      <Icon icon="chevron-down" size={12} />
    </button>
    {value && <button type="button" aria-label={'Reset ' + label} title="Use inherited model"
      className="text-xs text-dim hover:text-fg" onClick={() => onChange()}>Reset</button>}
    {open && <ModelPickerDialog anchorRef={trigger} agents={agents} agentId={model?.agentId ?? ''}
      selectedModels={model ? { [model.agentId]: model.model } : {}}
      onClose={() => setOpen(false)} onSelect={(agentId, model) => onChange({ agentId, model })} />}
  </div>
}
