export type AgentCommandSource = 'project' | 'user' | 'plugin' | 'agent'
export type AgentCommandKind = 'skill' | 'command'

export interface AgentCommand {
  name: string
  description?: string
  source: AgentCommandSource
  kind: AgentCommandKind
  insertText: string
}

export interface AgentCommandList {
  agentId: string
  commands: AgentCommand[]
  error?: string
}

const INVOCATION = /^[/$][A-Za-z0-9_][\w.:-]*(?=\s|$)/

export function startsWithAgentInvocation(prompt: string): boolean {
  return INVOCATION.test(prompt)
}
