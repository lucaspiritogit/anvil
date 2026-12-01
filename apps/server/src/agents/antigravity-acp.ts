import type { NewSessionResponse, SessionConfigOption } from '@agentclientprotocol/sdk'
import type { AgentDefinition, ProviderModelList } from '@anvil/protocol/types'
import { THINKING_LEVELS, thinkingLevel, type ThinkingLevel } from '@anvil/protocol/reasoning-levels'
import { AcpClient } from './acp-client'
import { AcpConnection, type AcpOptions } from './acp-connection'
import type { AcpProfile } from './acp-profile'
import { acpConfigOption, acpLegacyModels, acpSelectValues, isAcpAuthenticationRequired, type AcpSelectValue } from './acp-session-options'
import type { AgentModelCatalogue } from './adapters'
import type { WorkspaceExecutionContext } from './workspace-execution'

export const ANTIGRAVITY_ACP_ARGS = ['acp', '--process-per-session']
export const ANTIGRAVITY_SIGN_IN_REQUIRED = 'Antigravity is not signed in for this workspace. Connect Antigravity in workspace accounts, then try again.'

const DISCOVERY_TIMEOUT_MS = 20_000
const GOOGLE_CREDENTIAL_VARIABLE = /^(GEMINI_|GOOGLE_|GCLOUD_|CLOUDSDK_|VERTEX_|ANTIGRAVITY_API_KEY$)/i
const EXTRA_LEVEL = /^(extra|extra[ _-]?high|x[ _-]high)$/i

export function antigravityWorkspaceEnvironment(workspace: WorkspaceExecutionContext): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(workspace.environment)) {
    if (!GOOGLE_CREDENTIAL_VARIABLE.test(key)) environment[key] = value
  }
  return environment
}

export const ANTIGRAVITY_ACP_PROFILE: AcpProfile = {
  label: 'Antigravity',
  command: 'agy',
  args: ANTIGRAVITY_ACP_ARGS,
  workspaceEnvironment: antigravityWorkspaceEnvironment,
  requireWorkspaceModel: () => {},
  authenticationRequired: ANTIGRAVITY_SIGN_IN_REQUIRED,
  readOnly: { kind: 'session-mode', mode: 'plan', fallback: 'deny-permissions' }
}

export class AntigravityAcpClient extends AcpClient {
  constructor(options: AcpOptions = {}) {
    super(ANTIGRAVITY_ACP_PROFILE, options)
  }
}

function antigravityLevel(option: AcpSelectValue): ThinkingLevel | undefined {
  for (const text of [option.value, option.name]) {
    const level = thinkingLevel(text) ?? (EXTRA_LEVEL.test(text.trim()) ? 'xhigh' : undefined)
    if (level) return level
  }
  return undefined
}

export function antigravityReasoning(option: SessionConfigOption | undefined): NonNullable<ProviderModelList['reasoningByModel']>[string] {
  const byLevel = new Map<ThinkingLevel, string>()
  for (const entry of acpSelectValues(option)) {
    const level = antigravityLevel(entry)
    if (level && !byLevel.has(level)) byLevel.set(level, entry.value)
  }
  const options = THINKING_LEVELS.flatMap((level) => {
    const id = byLevel.get(level)
    return id === undefined ? [] : [{ id, level }]
  })
  const current = option?.type === 'select' ? option.currentValue : undefined
  return { options, ...(current && options.some((entry) => entry.id === current) ? { default: current } : {}) }
}

const thoughtLevel = (options: readonly SessionConfigOption[]): SessionConfigOption | undefined =>
  acpConfigOption(options, 'thought_level', 'thought_level', 'thinking_level', 'effort')

export interface AntigravityAccountStatus {
  connected: boolean
}

type AntigravityRequest = <Response>(promise: Promise<Response>) => Promise<Response>

async function withAntigravitySession<Result>(
  purpose: string,
  launch: Pick<AcpOptions, 'command' | 'args'>,
  workspace: WorkspaceExecutionContext,
  signal: AbortSignal | undefined,
  use: (connection: AcpConnection, session: NewSessionResponse, request: AntigravityRequest) => Promise<Result>
): Promise<Result> {
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)
  const sessionSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const connection = new AcpConnection(workspace.home, ANTIGRAVITY_ACP_PROFILE, {
    workspace, ...launch, startupTimeoutMs: DISCOVERY_TIMEOUT_MS
  }, {
    sessionUpdate: async () => {},
    requestPermission: async () => ({ outcome: { outcome: 'cancelled' } })
  }, () => {})
  let rejectAborted!: (reason: unknown) => void
  const aborted = new Promise<never>((_, reject) => { rejectAborted = reject })
  void aborted.catch(() => {})
  const abort = (): void => rejectAborted(timeout.aborted && !signal?.aborted ? new Error(`Antigravity ${purpose} timed out.`) : sessionSignal.reason)
  sessionSignal.addEventListener('abort', abort, { once: true })
  const request: AntigravityRequest = (promise) => {
    void promise.catch(() => {})
    return Promise.race([promise, connection.failure, aborted])
  }

  try {
    await request(connection.initialize())
    const session = await request(connection.rpc.newSession({ cwd: workspace.home, mcpServers: [] }))
    try {
      return await use(connection, session, request)
    } finally {
      if (connection.supportsCloseSession && !sessionSignal.aborted && !connection.failureReason) {
        await request(connection.rpc.closeSession({ sessionId: session.sessionId })).catch(() => {})
      }
    }
  } finally {
    sessionSignal.removeEventListener('abort', abort)
    await connection.close()
  }
}

export async function readAntigravityAccount(workspace: WorkspaceExecutionContext, signal?: AbortSignal): Promise<AntigravityAccountStatus> {
  try {
    await withAntigravitySession('account status', {}, workspace, signal, async () => {})
    return { connected: true }
  } catch (failure) {
    if (signal?.aborted || !isAcpAuthenticationRequired(failure)) throw failure
    return { connected: false }
  }
}

export async function discoverAntigravityModels(
  agent: AgentDefinition,
  workspace: WorkspaceExecutionContext,
  signal?: AbortSignal
): Promise<AgentModelCatalogue> {
  try {
    return await withAntigravitySession('model discovery', { command: agent.command, args: agent.args }, workspace, signal, async (connection, session, request) => {
      let configOptions = session.configOptions ?? []
      const modelOption = acpConfigOption(configOptions, 'model', 'model')
      const available = modelOption ? acpSelectValues(modelOption) : acpLegacyModels(session)?.available ?? []
      const models: string[] = []
      const displayByModel: NonNullable<ProviderModelList['displayByModel']> = {}
      const reasoningByModel: NonNullable<ProviderModelList['reasoningByModel']> = {}
      const capabilitiesByModel: NonNullable<ProviderModelList['capabilitiesByModel']> = {}
      for (const model of available) {
        if (models.includes(model.value)) continue
        if (modelOption) {
          const selection = await request(connection.rpc.setSessionConfigOption({ sessionId: session.sessionId, configId: modelOption.id, value: model.value }))
          configOptions = selection.configOptions
        }
        models.push(model.value)
        displayByModel[model.value] = { name: model.name }
        reasoningByModel[model.value] = antigravityReasoning(thoughtLevel(configOptions))
        capabilitiesByModel[model.value] = { imageInput: connection.supportsImages }
      }
      return { models, displayByModel, reasoningByModel, capabilitiesByModel }
    })
  } catch (failure) {
    if (signal?.aborted) throw failure
    if (isAcpAuthenticationRequired(failure)) return { models: [], error: ANTIGRAVITY_SIGN_IN_REQUIRED }
    throw failure
  }
}
