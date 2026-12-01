import type { ProviderModelList } from '@anvil/protocol/types'
import type { WorkspaceExecutionContext } from './workspace-execution'

export type AcpReadOnlyStrategy =
  | { kind: 'session-mode'; mode: string; fallback?: 'deny-permissions' }
  | { kind: 'deny-permissions' }

export interface AcpProfile {
  label: string
  command: string
  args: string[]
  modelConfigId?: string
  workspaceEnvironment(workspace: WorkspaceExecutionContext): NodeJS.ProcessEnv
  requireWorkspaceModel(model: string | undefined): void
  requireImageModel?(catalogue: ProviderModelList, model: string | undefined): void
  compactionPrompt?: string
  authenticationRequired?: string
  readOnly: AcpReadOnlyStrategy
}
