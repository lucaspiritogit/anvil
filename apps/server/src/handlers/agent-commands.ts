import type { HandlerRegistry } from '../handler-registry'
import type { Store } from '../store'
import { AgentCommandCache, type AgentCommandSources } from '../agents/agent-commands'
import { CodexAppServerClient } from '../agents/codex-app-server'
import { discoverOpenCodeCommands } from '../agents/opencode-sdk'
import { getAgent } from '../agents/registry'
import { resolveWorkspaceExecution } from '../agents/workspace-execution'

const DISCOVERY_TIMEOUT_MS = 15_000

export const agentCommandSources: AgentCommandSources = {
  async codexSkills(agent, workspace, directory) {
    const client = new CodexAppServerClient({ command: agent.command, args: agent.args, requestTimeoutMs: DISCOVERY_TIMEOUT_MS, workspace })
    try {
      return await client.listSkills(directory)
    } finally {
      await client.close()
    }
  },
  openCodeCommands: (agent, workspace, directory) =>
    discoverOpenCodeCommands(agent, workspace, directory, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS))
}

export function registerAgentCommandHandlers(
  ipc: HandlerRegistry,
  store: Pick<Store, 'getActiveWorkspace' | 'getProjects' | 'getTask' | 'getWorkspaceDirectory'>,
  cache = new AgentCommandCache(agentCommandSources)
): AgentCommandCache {
  ipc.handle('agents:commands', ({ agentId, workspaceId = store.getActiveWorkspace().id, projectId, taskId }) => {
    const agent = getAgent(agentId)
    if (!agent) throw new Error(`Unknown agent: ${agentId}`)
    let directory: string | undefined
    if (taskId !== undefined) {
      const task = store.getTask(taskId)
      if (!task || task.workspaceId !== workspaceId) throw new Error('Task not found')
      directory = task.cwd || store.getProjects(workspaceId).find((project) => project.id === task.projectId)?.path
    } else if (projectId !== undefined) {
      const project = store.getProjects(workspaceId).find((item) => item.id === projectId)
      if (!project) throw new Error('Project not found')
      directory = project.path
    }
    return cache.list(agent, resolveWorkspaceExecution(store, workspaceId), directory)
  })
  return cache
}
