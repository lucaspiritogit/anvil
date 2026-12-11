import type { JSX } from 'react'
import type { CrewWorker } from '@anvil/protocol/crews'
import { describeModel } from '../model-options'
import { useAgentModels } from '../state/agent-models'
import { AgentIcon } from './AgentIcon'
import { ProviderIcon } from './ProviderIcon'

/** The logo of the model's provider, or the agent's own mark when the model is unknown. */
export function CrewWorkerLogo({ worker, size = 16 }: { worker: Pick<CrewWorker, 'agentId' | 'model'>; size?: number }): JSX.Element {
  const catalogue = useAgentModels(worker.model ? worker.agentId : '')
  if (!worker.model) return <AgentIcon agentId={worker.agentId} label={worker.agentId} size={size} />
  const model = describeModel(worker.model, worker.agentId, catalogue?.displayByModel?.[worker.model])
  return model.company ? <ProviderIcon company={model.company} size={size} /> : <AgentIcon agentId={worker.agentId} label={worker.agentId} size={size} />
}

export function useCrewModelName(worker: Pick<CrewWorker, 'agentId' | 'model'>): string {
  const catalogue = useAgentModels(worker.model ? worker.agentId : '')
  if (!worker.model) return worker.agentId
  return describeModel(worker.model, worker.agentId, catalogue?.displayByModel?.[worker.model]).name || worker.model
}
