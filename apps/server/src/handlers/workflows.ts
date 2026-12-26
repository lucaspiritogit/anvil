import type { WorkflowOption, WorkflowOptions } from '@anvil/protocol/factories'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import { sessionFactories } from '../factories'
import type { HandlerRegistry } from '../handler-registry'
import type { Store } from '../store'

type StartInput = IpcRequests['tasks:start']
const FACTORY = 'factory:'

export function listWorkflows(store: Store, workspaceId: string): WorkflowOptions {
  return { selected: 'agent', options: [
    { id: 'agent', kind: 'agent', label: 'Single agent', description: 'Run a task without a factory.' },
    ...(sessionFactories(store, workspaceId)?.items ?? []).map((item): WorkflowOption => ({
      id: FACTORY + item.id, kind: 'factory', label: item.name, description: item.description?.trim().slice(0, 400) || 'Factory',
      ...(item.error ? { error: item.error } : {})
    }))
  ] }
}

export function applyWorkflow(input: StartInput): StartInput {
  const { workflow, ...request } = input
  if (workflow === undefined) return input
  if (request.crew || request.factoryId) throw new Error('Choose one workflow for this task')
  if (request.kind === 'session') throw new Error('Sessions choose their own workflow')
  if (workflow === 'default' || workflow === 'agent') return request
  if (workflow.startsWith(FACTORY)) return { ...request, factoryId: workflow.slice(FACTORY.length) }
  throw new Error(`Unknown workflow: ${workflow}. Choose a single agent or a factory.`)
}

export function registerWorkflowHandlers(ipc: HandlerRegistry, store: Store): void {
  ipc.handle('workflows:list', (workspaceId) => listWorkflows(store, workspaceId))
}
