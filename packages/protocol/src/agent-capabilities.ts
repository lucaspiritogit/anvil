import type { AgentDefinition } from './types'

type Protocol = NonNullable<AgentDefinition['executionProtocol']>

export interface AgentCapabilities {
  resume: boolean
  steering: boolean
  compaction: boolean
  imageInput: boolean
  crew: boolean
  readOnlyChat: boolean
  readOnlyLead: boolean
  streamingUsage: boolean
  cachedTokenUsage: boolean
  dynamicTools: boolean
  localTasksOnly: boolean
  cachedInputIncluded: boolean
  nativeFork: boolean
  nativeRollback: boolean
}

const cli: AgentCapabilities = {
  resume: false, steering: false, compaction: false, imageInput: false, crew: false,
  streamingUsage: false, cachedTokenUsage: false, dynamicTools: false, localTasksOnly: false,
  readOnlyChat: false, readOnlyLead: false, cachedInputIncluded: false, nativeFork: false, nativeRollback: false
}

const streaming: AgentCapabilities = {
  ...cli, resume: true, steering: true, imageInput: true, crew: true,
  streamingUsage: true, cachedTokenUsage: true, dynamicTools: true
}

const protocols: Record<Protocol, AgentCapabilities> = {
  'codex-app-server': { ...streaming, compaction: true, readOnlyChat: true, readOnlyLead: true, cachedInputIncluded: true },
  'claude-code': { ...streaming, compaction: true, readOnlyChat: true },
  'openrouter-api': { ...streaming, compaction: true, readOnlyChat: true, readOnlyLead: true, cachedInputIncluded: true },
  'antigravity-cli': { ...cli, localTasksOnly: true, resume: true, streamingUsage: true, cachedTokenUsage: true, cachedInputIncluded: true }
}

export const providerProtocols = {
  codex: 'codex-app-server',
  openrouter: 'openrouter-api',
  claude: 'claude-code',
  antigravity: 'antigravity-cli'
} as const satisfies Record<string, Protocol>

export function providerRegistration(id: keyof typeof providerProtocols) {
  const executionProtocol = providerProtocols[id]
  const profile = protocols[executionProtocol]
  return {
    id, executionProtocol, models: { kind: 'adapter' as const, adapterId: id }, supportsSteering: profile.steering,
    ...(profile.compaction ? { supportsCompaction: true } : {})
  }
}

export function agentCapabilities(agent?: AgentDefinition | string): Readonly<AgentCapabilities> {
  if (!agent) return cli
  if (typeof agent === 'string') {
    if (!Object.hasOwn(providerProtocols, agent)) return cli
    return protocols[providerProtocols[agent as keyof typeof providerProtocols]]
  }
  const base = agent.executionProtocol && Object.hasOwn(protocols, agent.executionProtocol) ? protocols[agent.executionProtocol] : cli
  if (!agent.resumeArgs && base.steering === !!agent.supportsSteering && base.compaction === !!agent.supportsCompaction) return base
  return {
    ...base,
    resume: base.resume || Boolean(agent.resumeArgs),
    steering: !!agent.supportsSteering,
    compaction: !!agent.supportsCompaction
  }
}
