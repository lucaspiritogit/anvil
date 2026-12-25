import { providerRegistration } from '@anvil/protocol/agent-capabilities'
import type { AgentDefinition } from '@anvil/protocol/types'

/**
 * Git guidance given to every agent on a task in a Git repository. Anvil does
 * not drive Git on the agent's behalf: the agent commits its own work with its
 * own message, the way a developer would.
 */
export const GIT_SYSTEM_PROMPT = [
  'Use Git normally as you work, and commit your own changes with a clear message.',
  'Staging is not committing — run `git commit`, not just `git add`.',
  'Prefix the subject with fix:, feat:, chore:, or docs: when the category is clear.',
  'Your working directory is an isolated worktree with a unique branch for this task.',
  'Preserve established branch names. Name temporary task branches only through anvil_set_task_branch as instructed. Do not rename branches with Git commands, switch branches, modify another checkout, or create another worktree.',
  'Do not push; the branch stays local for review.'
].join('\n')

export const BUILTIN_AGENTS: AgentDefinition[] = [
  {
    ...providerRegistration('codex'),
    label: 'Codex',
    description: 'App-server over stdio, unrestricted execution without approval prompts.',
    command: 'codex',
    args: ['app-server', '--listen', 'stdio://']
  },
  {
    ...providerRegistration('openrouter'),
    label: 'OpenRouter',
    description: 'Built-in agent for OpenRouter models, billed to the API key in this workspace. No CLI needed.',
    command: '',
    args: []
  },
  {
    ...providerRegistration('claude'),
    label: 'Claude',
    description: 'Uses Claude Code with the account configured in this workspace.',
    command: 'claude',
    args: []
  },
  {
    ...providerRegistration('antigravity'),
    label: 'Antigravity',
    description: 'Native Antigravity CLI for local tasks. Uses your workspace login and CLI permissions.',
    command: 'agy',
    args: []
  }
]

export function getAgent(id: string): AgentDefinition | undefined {
  return BUILTIN_AGENTS.find((a) => a.id === id)
}
