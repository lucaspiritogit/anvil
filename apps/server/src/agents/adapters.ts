import type { WorkspaceExecutionContext } from './workspace-execution'
import type { providerProtocols } from '@anvil/protocol/agent-capabilities'
import type { AgentDefinition, ProviderModelList } from '@anvil/protocol/types'
import type { AgentExecutor } from './agent-executor'
import { CodexAppServerClient } from './codex-app-server'
import { listOpenRouterModels } from './openrouter'
import { OpenRouterClient } from './openrouter-client'
import { ClaudeCodeClient } from './claude-code'
import { AntigravityCliClient, discoverAntigravityModels } from './antigravity-cli'

export type AgentModelCatalogue = Pick<ProviderModelList, 'models' | 'displayByModel' | 'reasoningByModel' | 'capabilitiesByModel' | 'error'>

/** Provider discovery and execution share one registration point. */
export interface AgentAdapter {
  id: string
  createExecutor(workspace: WorkspaceExecutionContext, catalogue?: () => Promise<ProviderModelList>): AgentExecutor
  listModels(agent: AgentDefinition, workspace: WorkspaceExecutionContext, signal?: AbortSignal): Promise<AgentModelCatalogue>
}

export class AgentAdapterRegistry {
  private readonly adapters = new Map<string, AgentAdapter>()

  register(adapter: AgentAdapter): void {
    if (this.adapters.has(adapter.id)) throw new Error(`Agent adapter already registered: ${adapter.id}`)
    this.adapters.set(adapter.id, adapter)
  }

  get(id: string): AgentAdapter {
    const adapter = this.adapters.get(id)
    if (!adapter) throw new Error(`Unknown agent adapter: ${id}`)
    return adapter
  }
}

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  createExecutor: (workspace, catalogue) => new CodexAppServerClient({ workspace }, catalogue),
  async listModels(agent, workspace, signal) {
    const client = new CodexAppServerClient({ command: agent.command, args: agent.args, requestTimeoutMs: 20_000, workspace })
    const cancel = (): void => { void client.close() }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      signal?.throwIfAborted()
      return await client.listModels(workspace.home)
    } finally {
      signal?.removeEventListener('abort', cancel)
      await client.close()
    }
  }
}

export const openRouterAdapter: AgentAdapter = {
  id: 'openrouter',
  createExecutor: (workspace) => new OpenRouterClient({ workspace }),
  listModels: (_agent, workspace, signal) => listOpenRouterModels(workspace, signal)
}

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  createExecutor: (workspace) => new ClaudeCodeClient({ workspace }),
  async listModels(agent, workspace, signal) {
    const client = new ClaudeCodeClient({ command: agent.command, args: agent.args, requestTimeoutMs: 20_000, workspace })
    const cancel = (): void => { void client.close() }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      signal?.throwIfAborted()
      return await client.listModels(workspace.home)
    } finally {
      signal?.removeEventListener('abort', cancel)
      await client.close()
    }
  }
}

export const antigravityAdapter: AgentAdapter = {
  id: 'antigravity',
  createExecutor: (workspace) => new AntigravityCliClient({ workspace }),
  listModels: (agent, workspace, signal) => discoverAntigravityModels(agent, workspace, signal)
}

const registry = new AgentAdapterRegistry()
const builtins: Record<keyof typeof providerProtocols, AgentAdapter> = {
  codex: codexAdapter,
  openrouter: openRouterAdapter,
  claude: claudeAdapter,
  antigravity: antigravityAdapter
}
for (const adapter of Object.values(builtins)) registry.register(adapter)
export const registerAgentAdapter = (adapter: AgentAdapter): void => registry.register(adapter)
export const getAgentAdapter = (id: string): AgentAdapter => registry.get(id)
