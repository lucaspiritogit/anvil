import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import {
  AVAILABLE_CREW_PATTERNS, CREW_PATTERN_LABEL, CREW_PATTERN_SUMMARY, crewPresetKey, isCrewPatternChoice, resolveCrewRequest,
  type CrewPatternChoice, type WorkflowOption, type WorkflowOptions
} from '@anvil/protocol/crews'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import type { AgentDefinition } from '@anvil/protocol/types'
import { sessionFactories } from '../factories'
import type { HandlerRegistry } from '../handler-registry'
import type { Store } from '../store'

type StartInput = IpcRequests['tasks:start']
const FACTORY = 'factory:'
const patternLabel = (pattern: CrewPatternChoice): string => pattern === 'auto' ? 'Auto crew' : CREW_PATTERN_LABEL[pattern]

export function listWorkflows(store: Store, workspaceId: string): WorkflowOptions {
  const { defaultWorkflow = 'single', presets, workflow } = store.getSettings(workspaceId).crewDefaults
  const seat = workflow.roles.builder?.[0]
  const plain = !seat && !workflow.roles.reviewer?.length
  const options: WorkflowOption[] = [
    { id: 'agent', kind: 'agent', label: 'Single agent', description: 'Run a task without a crew or factory.' },
    ...presets.map((preset): WorkflowOption => {
      const builder = preset.workflow.roles.builder?.[0]
      return { id: crewPresetKey(preset), kind: 'crew', label: preset.name, description: patternLabel(preset.pattern), ...(builder ? { seat: builder } : {}) }
    }),
    ...(['auto', ...AVAILABLE_CREW_PATTERNS] as const).filter((pattern) => pattern !== 'single' || !plain).map((pattern): WorkflowOption => ({
      id: pattern, kind: 'crew', label: pattern === 'single' ? 'Single with crew defaults' : patternLabel(pattern),
      description: CREW_PATTERN_SUMMARY[pattern], ...(seat ? { seat } : {})
    })),
    ...(sessionFactories(store, workspaceId)?.items ?? []).map((item): WorkflowOption => ({
      id: FACTORY + item.id, kind: 'factory', label: item.name, description: item.description?.trim().slice(0, 400) || 'Factory',
      ...(item.error ? { error: item.error } : {})
    }))
  ]
  return { selected: !options.some((option) => option.id === defaultWorkflow) ? 'agent' : defaultWorkflow, options }
}

export function applyWorkflow(input: StartInput, { defaults, agent, isRepository }: {
  defaults: ReturnType<Store['getSettings']>['crewDefaults']
  agent?: AgentDefinition
  isRepository: boolean
}): StartInput {
  const { workflow, ...request } = input
  if (workflow === undefined) return input
  if (request.crew || request.factoryId) throw new Error('Choose one workflow for this task')
  if (request.kind === 'session') throw new Error('Sessions start their own crews')
  const factoryId = workflow.startsWith(FACTORY) ? workflow.slice(FACTORY.length) : undefined
  const selection = workflow === 'default' ? defaults.defaultWorkflow : workflow
  const known = workflow === 'default' || workflow === 'agent' || factoryId || isCrewPatternChoice(workflow) || defaults.presets.some((preset) => crewPresetKey(preset) === workflow)
  if (!known) throw new Error(`Unknown workflow: ${workflow}`)
  const unavailable = !request.projectId ? 'Crews need a project'
    : request.checkoutMode === 'local' && !isRepository ? 'Crews need a Git repository'
      : agent && !agentCapabilities(agent).crew ? `${agent.label} cannot run in a crew` : undefined
  const seat = {
    agentId: request.agentId, ...(request.model?.trim() ? { model: request.model.trim() } : {}),
    ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {})
  }
  const resolved = resolveCrewRequest({ prompt: request.prompt, selection, seat, defaults, unavailable })
  if (!resolved.prefixed) {
    if (factoryId) return { ...request, factoryId }
    if (workflow === 'agent') return request
    if (unavailable && workflow !== 'default') throw new Error(unavailable)
  }
  const { agentId, model, reasoningEffort } = resolved.seat
  const prompt = resolved.prompt.trim()
  if (!prompt && !request.images?.length && !request.attachments?.length) throw new Error('Write what the crew should do after the prefix')
  return { ...request, prompt, agentId, model, reasoningEffort, ...(resolved.crew ? { crew: resolved.crew } : {}) }
}

export function registerWorkflowHandlers(ipc: HandlerRegistry, store: Store): void {
  ipc.handle('workflows:list', (workspaceId) => listWorkflows(store, workspaceId))
}
