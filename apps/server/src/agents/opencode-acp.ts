import { AcpClient } from './acp-client'
import type { AcpOptions } from './acp-connection'
import type { AcpProfile } from './acp-profile'
import { requireOpenCodeImageModel } from './opencode-models'
import { OPEN_CODE_ACP_ARGS, openCodeWorkspaceEnvironment, requireWorkspaceOpenCodeModel } from './opencode-workspace'

export const OPEN_CODE_ACP_PROFILE: AcpProfile = {
  label: 'OpenCode',
  command: 'opencode',
  args: OPEN_CODE_ACP_ARGS,
  modelConfigId: 'model',
  workspaceEnvironment: openCodeWorkspaceEnvironment,
  requireWorkspaceModel: requireWorkspaceOpenCodeModel,
  requireImageModel: requireOpenCodeImageModel,
  compactionPrompt: '/compact',
  readOnly: { kind: 'session-mode', mode: 'plan' }
}

export type OpenCodeAcpOptions = AcpOptions

export class OpenCodeAcpClient extends AcpClient {
  constructor(options: OpenCodeAcpOptions = {}) {
    super(OPEN_CODE_ACP_PROFILE, options)
  }
}
