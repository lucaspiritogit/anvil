import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { startsWithAgentInvocation } from '../packages/protocol/src/agent-commands'
import {
  AGENT_COMMAND_LIMITS, AgentCommandCache, discoverAgentCommands, discoverClaudeCommands, discoverCodexCommands,
  expandCodexPrompt, parseFrontmatter
} from '../apps/server/src/agents/agent-commands'
import { designTaskPrompt, localTaskPrompt, planningPrompt, taskFollowupPrompt } from '../apps/server/src/agents/task-prompts'
import type { WorkspaceExecutionContext } from '../apps/server/src/agents/workspace-execution'
import type { AgentDefinition, TaskExecutionState } from '../packages/protocol/src/types'
import { onTestCleanup } from './test-cleanup'

function fixture(): string {
  const directory = mkdtempSync(join(tmpdir(), 'anvil-agent-commands-'))
  onTestCleanup(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function workspace(root: string): WorkspaceExecutionContext {
  return {
    workspaceId: 'work', directory: root, home: join(root, 'home'), codexHome: join(root, 'codex'),
    claudeHome: join(root, 'claude'), environment: {}
  }
}

const claude = { id: 'claude', label: 'Claude', description: '', command: 'claude', args: [], executionProtocol: 'claude-code' } as AgentDefinition
const opencode = { id: 'opencode', label: 'OpenCode', description: '', command: 'opencode', args: [], executionProtocol: 'acp' } as AgentDefinition
const antigravity = { id: 'antigravity', label: 'Antigravity', description: '', command: 'agy', args: [], executionProtocol: 'acp' } as AgentDefinition

test('frontmatter parsing reads quoted, block and plain values', () => {
  const parsed = parseFrontmatter('---\nname: "deploy"\ndescription: >\n  Ship the\n  app\nother: plain # note\n---\nBody line\n')
  expect(parsed.attributes).toEqual({ name: 'deploy', description: 'Ship the app', other: 'plain' })
  expect(parsed.body).toBe('Body line\n')
  expect(parseFrontmatter('No frontmatter').attributes).toEqual({})
})

test('Claude Code discovers project, user and plugin skills and commands from the account config dir', async () => {
  const root = fixture()
  const project = join(root, 'project')
  const config = join(root, 'claude')
  write(join(project, '.claude', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Review the diff\n---\nSteps')
  write(join(project, '.claude', 'commands', 'frontend', 'component.md'), '# Create a component\nUse $ARGUMENTS')
  write(join(project, '.claude', 'commands', 'notes.txt'), 'ignored')
  write(join(config, 'skills', 'writer', 'SKILL.md'), '---\ndescription: "Writes docs"\n---\n')
  write(join(config, 'skills', 'review', 'SKILL.md'), '---\ndescription: shadowed by the project skill\n---\n')
  write(join(config, 'commands', 'standup.md'), '---\ndescription: Daily standup\n---\n')
  const plugin = join(config, 'plugins', 'cache', 'market', 'toolkit', '1.0.0')
  write(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'toolkit' }))
  write(join(plugin, 'skills', 'lint', 'SKILL.md'), '---\ndescription: Lint code\n---\n')
  write(join(plugin, 'commands', 'fix.md'), 'Fix things')
  const disabled = join(config, 'plugins', 'cache', 'market', 'off', '1.0.0')
  write(join(disabled, 'commands', 'hidden.md'), 'Hidden')
  write(join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'toolkit@market': [{ scope: 'user', installPath: plugin }],
      'off@market': [{ scope: 'user', installPath: disabled }],
      'other@market': [{ scope: 'project', projectPath: '/elsewhere', installPath: plugin }]
    }
  }))
  write(join(config, 'settings.json'), JSON.stringify({ enabledPlugins: { 'off@market': false } }))

  const commands = await discoverClaudeCommands({ projectPath: project, configDir: config })
  expect(commands).toEqual([
    { name: 'review', description: 'Review the diff', source: 'project', kind: 'skill', insertText: '/review' },
    { name: 'frontend:component', description: 'Create a component', source: 'project', kind: 'command', insertText: '/frontend:component' },
    { name: 'writer', description: 'Writes docs', source: 'user', kind: 'skill', insertText: '/writer' },
    { name: 'standup', description: 'Daily standup', source: 'user', kind: 'command', insertText: '/standup' },
    { name: 'toolkit:lint', description: 'Lint code', source: 'plugin', kind: 'skill', insertText: '/toolkit:lint' },
    { name: 'toolkit:fix', description: 'Fix things', source: 'plugin', kind: 'command', insertText: '/toolkit:fix' }
  ])
  for (const command of commands) expect(startsWithAgentInvocation(`${command.insertText} now`)).toBe(true)

  expect(await discoverAgentCommands(claude, workspace(root), project)).toEqual(commands)
})

test('scanning ignores symlinks that leave the scanned root and stays bounded by depth and count', async () => {
  const root = fixture()
  const config = join(root, 'claude')
  const outside = join(root, 'outside')
  write(join(outside, 'secret', 'SKILL.md'), '---\ndescription: outside\n---\n')
  write(join(outside, 'leak.md'), 'outside command')
  mkdirSync(join(config, 'skills'), { recursive: true })
  mkdirSync(join(config, 'commands'), { recursive: true })
  symlinkSync(join(outside, 'secret'), join(config, 'skills', 'secret'))
  symlinkSync(join(outside, 'leak.md'), join(config, 'commands', 'leak.md'))
  symlinkSync(outside, join(config, 'commands', 'linked'))
  write(join(config, 'skills', 'inside', 'SKILL.md'), '---\ndescription: inside\n---\n')
  symlinkSync(join(config, 'skills', 'inside'), join(config, 'skills', 'alias'))
  symlinkSync(join(config, 'commands'), join(config, 'commands', 'loop'))
  write(join(config, 'commands', 'a', 'b', 'c', 'd', 'deep.md'), 'too deep')
  write(join(config, 'commands', 'a', 'b', 'shallow.md'), 'deep enough')
  for (let index = 0; index < AGENT_COMMAND_LIMITS.entriesPerRoot + 20; index++) {
    write(join(root, 'project', '.claude', 'commands', `c${String(index).padStart(4, '0')}.md`), 'many')
  }

  const commands = await discoverClaudeCommands({ configDir: config, projectPath: join(root, 'project') })
  const names = commands.map((command) => command.name)
  expect(names).toContain('inside')
  expect(names).toContain('alias')
  expect(names).toContain('a:b:shallow')
  expect(names).not.toContain('secret')
  expect(names).not.toContain('leak')
  expect(names.some((name) => name.startsWith('linked'))).toBe(false)
  expect(names).not.toContain('a:b:c:d:deep')
  expect(names.some((name) => name.startsWith('loop:'))).toBe(false)
  expect(commands.filter((command) => command.source === 'project')).toHaveLength(AGENT_COMMAND_LIMITS.entriesPerRoot)
})

test('Codex discovers skills from disk when the app-server listing is unavailable, plus custom prompts', async () => {
  const root = fixture()
  const project = join(root, 'project')
  const codexHome = join(root, 'codex')
  write(join(project, '.agents', 'skills', 'migrate', 'SKILL.md'), '---\nname: migrate\ndescription: Run migrations\n---\n')
  write(join(project, '.codex', 'skills', 'legacy', 'SKILL.md'), '---\ndescription: Legacy skill\n---\n')
  write(join(codexHome, 'skills', 'notes', 'SKILL.md'), '---\ndescription: Take notes\n---\n')
  write(join(codexHome, 'skills', '.system', 'skill-creator', 'SKILL.md'), '---\ndescription: Create skills\n---\n')
  write(join(codexHome, 'prompts', 'draftpr.md'), '---\ndescription: Draft a PR\n---\nDraft a PR for $ARGUMENTS')
  write(join(codexHome, 'prompts', 'nested', 'skip.md'), 'nested prompts are not supported')

  const commands = await discoverCodexCommands({ projectPath: project, codexHome, listSkills: () => Promise.reject(new Error('unsupported')) })
  expect(commands).toEqual([
    { name: 'migrate', description: 'Run migrations', source: 'project', kind: 'skill', insertText: '$migrate' },
    { name: 'legacy', description: 'Legacy skill', source: 'project', kind: 'skill', insertText: '$legacy' },
    { name: 'notes', description: 'Take notes', source: 'user', kind: 'skill', insertText: '$notes' },
    { name: 'skill-creator', description: 'Create skills', source: 'agent', kind: 'skill', insertText: '$skill-creator' },
    { name: 'draftpr', description: 'Draft a PR', source: 'user', kind: 'command', insertText: '/prompts:draftpr' }
  ])
})

test('Codex prefers the app-server skills listing', async () => {
  const root = fixture()
  const commands = await discoverCodexCommands({
    codexHome: join(root, 'codex'),
    listSkills: async () => [
      { name: 'repo-skill', description: 'Long description', interface: { shortDescription: 'Short' }, scope: 'repo', enabled: true, pluginId: null },
      { name: 'off', description: 'Disabled', scope: 'user', enabled: false },
      { name: 'plugged', description: 'From a plugin', scope: 'user', enabled: true, pluginId: 'tools@market' },
      { name: 'builtin', description: 'System', scope: 'system', enabled: true }
    ]
  })
  expect(commands).toEqual([
    { name: 'repo-skill', description: 'Short', source: 'project', kind: 'skill', insertText: '$repo-skill' },
    { name: 'plugged', description: 'From a plugin', source: 'plugin', kind: 'skill', insertText: '$plugged' },
    { name: 'builtin', description: 'System', source: 'agent', kind: 'skill', insertText: '$builtin' }
  ])
})

test('Codex custom prompt invocations expand from the prompts directory', async () => {
  const codexHome = join(fixture(), 'codex')
  write(join(codexHome, 'prompts', 'draftpr.md'), '---\ndescription: Draft\n---\nDraft a PR for $ARGUMENTS ($1)\n')
  write(join(codexHome, 'prompts', 'plain.md'), 'Plain prompt')
  expect(await expandCodexPrompt('/prompts:draftpr fix-login now\n\nAttached files', codexHome)).toBe('Draft a PR for fix-login now (fix-login)\n\nAttached files')
  expect(await expandCodexPrompt('/prompts:plain extra', codexHome)).toBe('Plain prompt\n\nextra')
  expect(await expandCodexPrompt('/prompts:missing', codexHome)).toBe('/prompts:missing')
  expect(await expandCodexPrompt('$skill do it', codexHome)).toBe('$skill do it')
})

test('OpenCode uses SDK commands and other ACP agents return no commands', async () => {
  const root = fixture()
  const openCodeCommands = vi.fn(async () => [{ name: 'init', description: 'Create AGENTS.md' }, { name: 'bad name' }])
  expect(await discoverAgentCommands(opencode, workspace(root), '/project', { openCodeCommands })).toEqual([
    { name: 'init', description: 'Create AGENTS.md', source: 'agent', kind: 'command', insertText: '/init' }
  ])
  expect(openCodeCommands).toHaveBeenCalledWith(opencode, expect.anything(), '/project')
  expect(await discoverAgentCommands(antigravity, workspace(root), '/project', { openCodeCommands })).toEqual([])
})

test('the cache reuses results briefly and separates agents and projects', async () => {
  const root = fixture()
  let now = 0
  const openCodeCommands = vi.fn(async () => [{ name: 'init' }])
  const cache = new AgentCommandCache({ openCodeCommands }, 1_000, () => now)
  await cache.list(opencode, workspace(root), '/a')
  await cache.list(opencode, workspace(root), '/a')
  expect(openCodeCommands).toHaveBeenCalledTimes(1)
  await cache.list(opencode, workspace(root), '/b')
  expect(openCodeCommands).toHaveBeenCalledTimes(2)
  now = 2_000
  await cache.list(opencode, workspace(root), '/a')
  expect(openCodeCommands).toHaveBeenCalledTimes(3)
  cache.invalidate('work')
  await cache.list(opencode, workspace(root), '/a')
  expect(openCodeCommands).toHaveBeenCalledTimes(4)
  openCodeCommands.mockRejectedValueOnce(new Error('offline'))
  expect(await cache.list(opencode, workspace(root), '/c')).toEqual({ agentId: 'opencode', commands: [], error: 'offline' })
  expect(await cache.list(opencode, workspace(root), '/c')).toEqual({ agentId: 'opencode', commands: [{ name: 'init', source: 'agent', kind: 'command', insertText: '/init' }] })
})

test('prompts that start with a skill invocation reach the agent unchanged', () => {
  const state = { phase: 'working', currentIssueId: 'issue', parentIssueId: 'parent', projectPath: '/p' } as unknown as TaskExecutionState
  for (const prompt of ['/review the auth changes', '$migrate', '/prompts:draftpr fix', '/toolkit:lint src']) {
    expect(startsWithAgentInvocation(prompt)).toBe(true)
    expect(localTaskPrompt(prompt)).toBe(prompt)
    expect(planningPrompt(prompt, state)).toBe(prompt)
    expect(designTaskPrompt(prompt)).toBe(prompt)
    expect(taskFollowupPrompt(state, prompt)).toBe(prompt)
  }
  for (const prompt of ['/home/user/file.ts is broken', 'Run /review', '$ 5 budget', ' /review']) {
    expect(startsWithAgentInvocation(prompt)).toBe(false)
  }
  expect(localTaskPrompt('fix the bug')).toContain('Request: fix the bug')
})
