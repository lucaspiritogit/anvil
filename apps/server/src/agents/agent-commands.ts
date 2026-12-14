import { open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { AgentCommand, AgentCommandList, AgentCommandSource } from '@anvil/protocol/agent-commands'
import type { AgentDefinition } from '@anvil/protocol/types'
import type { WorkspaceExecutionContext } from './workspace-execution'

export const AGENT_COMMAND_LIMITS = {
  depth: 4,
  entriesPerRoot: 500,
  commands: 1000,
  plugins: 100,
  fileBytes: 64 * 1024,
  descriptionLength: 300
} as const

const NAME = /^[A-Za-z0-9_][\w.:-]*$/
const CACHE_TTL_MS = 15_000

interface Frontmatter {
  attributes: Record<string, string>
  body: string
}

export function parseFrontmatter(text: string): Frontmatter {
  const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)
  if (!match) return { attributes: {}, body: normalized }
  const attributes: Record<string, string> = {}
  const lines = match[1].split('\n')
  for (let index = 0; index < lines.length; index++) {
    const line = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[index])
    if (!line) continue
    const [, key, raw] = line
    let value = raw.trim()
    if (/^[|>][+-]?$/.test(value)) {
      const block: string[] = []
      while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || !lines[index + 1].trim())) {
        block.push(lines[++index].trim())
      }
      value = value.startsWith('|') ? block.join('\n').trim() : block.filter(Boolean).join(' ')
    } else if (/^(["']).*\1$/.test(value) && value.length >= 2) {
      value = value.slice(1, -1)
      if (raw.trim().startsWith('"')) value = value.replace(/\\"/g, '"')
      else value = value.replace(/''/g, "'")
    } else {
      value = value.replace(/\s+#.*$/, '')
    }
    attributes[key] = value
  }
  return { attributes, body: normalized.slice(match[0].length) }
}

function describe({ attributes, body }: Frontmatter): string | undefined {
  const line = attributes.description?.trim() || body.split('\n').map((entry) => entry.replace(/^#+\s*/, '').trim()).find(Boolean)
  if (!line) return undefined
  const single = line.replace(/\s+/g, ' ')
  return single.length > AGENT_COMMAND_LIMITS.descriptionLength ? `${single.slice(0, AGENT_COMMAND_LIMITS.descriptionLength - 1)}…` : single
}

function contains(root: string, path: string): boolean {
  const relation = relative(root, path)
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation))
}

async function realDirectory(path: string): Promise<string | undefined> {
  try {
    const real = await realpath(path)
    return (await stat(real)).isDirectory() ? real : undefined
  } catch {
    return undefined
  }
}

async function within(root: string, path: string, kind: 'file' | 'directory'): Promise<string | undefined> {
  try {
    const real = await realpath(path)
    if (!contains(root, real)) return undefined
    const info = await stat(real)
    return (kind === 'file' ? info.isFile() : info.isDirectory()) ? real : undefined
  } catch {
    return undefined
  }
}

async function readHead(path: string): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(path, 'r')
    const buffer = Buffer.alloc(AGENT_COMMAND_LIMITS.fileBytes)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function entries(directory: string): Promise<import('node:fs').Dirent[]> {
  try {
    const items = await readdir(directory, { withFileTypes: true })
    return items.sort((left, right) => left.name.localeCompare(right.name)).slice(0, AGENT_COMMAND_LIMITS.entriesPerRoot)
  } catch {
    return []
  }
}

export interface DiscoveredFile {
  name: string
  frontmatter: Frontmatter
}

export async function scanSkills(rootPath: string, includeHidden = false): Promise<DiscoveredFile[]> {
  const root = await realDirectory(rootPath)
  if (!root) return []
  const found: DiscoveredFile[] = []
  for (const item of await entries(root)) {
    if (!includeHidden && item.name.startsWith('.')) continue
    if (!item.isDirectory() && !item.isSymbolicLink()) continue
    const directory = await within(root, join(root, item.name), 'directory')
    if (!directory) continue
    const file = await within(root, join(directory, 'SKILL.md'), 'file')
    if (!file) continue
    const text = await readHead(file)
    if (text === undefined) continue
    const frontmatter = parseFrontmatter(text)
    found.push({ name: frontmatter.attributes.name?.trim() || item.name, frontmatter })
  }
  return found
}

export async function scanMarkdown(rootPath: string, separator: string, maxDepth: number = AGENT_COMMAND_LIMITS.depth): Promise<DiscoveredFile[]> {
  const root = await realDirectory(rootPath)
  if (!root) return []
  const found: DiscoveredFile[] = []
  const visited = new Set<string>([root])
  const queue: Array<{ directory: string; segments: string[] }> = [{ directory: root, segments: [] }]
  let seen = 0
  while (queue.length) {
    const { directory, segments } = queue.shift()!
    for (const item of await entries(directory)) {
      if (++seen > AGENT_COMMAND_LIMITS.entriesPerRoot) return found
      if (item.name.startsWith('.')) continue
      const path = join(directory, item.name)
      if (item.isDirectory() || item.isSymbolicLink()) {
        const child = await within(root, path, 'directory')
        if (child) {
          if (segments.length + 1 < maxDepth && !visited.has(child)) {
            visited.add(child)
            queue.push({ directory: child, segments: [...segments, item.name] })
          }
          continue
        }
      }
      if (!item.name.toLowerCase().endsWith('.md')) continue
      const file = await within(root, path, 'file')
      if (!file) continue
      const text = await readHead(file)
      if (text === undefined) continue
      found.push({ name: [...segments, basename(item.name, item.name.slice(-3))].join(separator), frontmatter: parseFrontmatter(text) })
    }
  }
  return found
}

class CommandCollector {
  private readonly seen = new Set<string>()
  readonly commands: AgentCommand[] = []

  add(command: AgentCommand): void {
    if (this.commands.length >= AGENT_COMMAND_LIMITS.commands) return
    if (!NAME.test(command.name) || this.seen.has(command.insertText)) return
    this.seen.add(command.insertText)
    this.commands.push(command)
  }

  addFiles(files: DiscoveredFile[], source: AgentCommandSource, kind: AgentCommand['kind'], insert: (name: string) => string, prefix = ''): void {
    for (const file of files) {
      const name = `${prefix}${file.name}`
      const description = describe(file.frontmatter)
      this.add({ name, ...(description ? { description } : {}), source, kind, insertText: insert(name) })
    }
  }
}

async function readJson(path: string): Promise<unknown> {
  const text = await readHead(path)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

interface ClaudePlugin {
  name: string
  path: string
}

async function claudePlugins(configDir: string, projectPath?: string): Promise<ClaudePlugin[]> {
  const pluginRoot = join(configDir, 'plugins')
  const manifest = record(await readJson(join(pluginRoot, 'installed_plugins.json')))
  const installed = record(manifest?.plugins)
  if (!installed) return []
  const enabled = record(record(await readJson(join(configDir, 'settings.json')))?.enabledPlugins) ?? {}
  const plugins: ClaudePlugin[] = []
  for (const [key, value] of Object.entries(installed).slice(0, AGENT_COMMAND_LIMITS.plugins)) {
    if (enabled[key] === false) continue
    const installs = (Array.isArray(value) ? value : [value]).map(record).filter((entry) => !!entry)
    const install = installs.find((entry) => {
      if (typeof entry.installPath !== 'string' || !isAbsolute(entry.installPath)) return false
      if (entry.scope === 'project' || entry.scope === 'local') return !!projectPath && entry.projectPath === projectPath
      return true
    })
    if (!install) continue
    const path = install.installPath as string
    const declared = record(await readJson(join(path, '.claude-plugin', 'plugin.json')))?.name
    const name = typeof declared === 'string' && NAME.test(declared) ? declared : key.split('@')[0]
    if (NAME.test(name)) plugins.push({ name, path })
  }
  return plugins
}

const slash = (name: string): string => `/${name}`

export async function discoverClaudeCommands({ projectPath, configDir }: { projectPath?: string; configDir: string }): Promise<AgentCommand[]> {
  const collector = new CommandCollector()
  if (projectPath) {
    collector.addFiles(await scanSkills(join(projectPath, '.claude', 'skills')), 'project', 'skill', slash)
    collector.addFiles(await scanMarkdown(join(projectPath, '.claude', 'commands'), ':'), 'project', 'command', slash)
  }
  collector.addFiles(await scanSkills(join(configDir, 'skills')), 'user', 'skill', slash)
  collector.addFiles(await scanMarkdown(join(configDir, 'commands'), ':'), 'user', 'command', slash)
  for (const plugin of await claudePlugins(configDir, projectPath)) {
    collector.addFiles(await scanSkills(join(plugin.path, 'skills')), 'plugin', 'skill', slash, `${plugin.name}:`)
    collector.addFiles(await scanMarkdown(join(plugin.path, 'commands'), ':'), 'plugin', 'command', slash, `${plugin.name}:`)
  }
  return collector.commands
}

export interface CodexSkill {
  name: string
  description?: string
  shortDescription?: string
  interface?: { shortDescription?: string } | null
  scope: 'user' | 'repo' | 'system' | 'admin'
  enabled: boolean
  pluginId?: string | null
}

const dollar = (name: string): string => `$${name}`
const codexPrompt = (name: string): string => `/prompts:${name}`

function codexSkillSource(skill: CodexSkill): AgentCommandSource {
  if (skill.pluginId) return 'plugin'
  if (skill.scope === 'repo') return 'project'
  if (skill.scope === 'system') return 'agent'
  return 'user'
}

export async function discoverCodexCommands({ projectPath, codexHome, listSkills }: {
  projectPath?: string
  codexHome: string
  listSkills?: () => Promise<CodexSkill[]>
}): Promise<AgentCommand[]> {
  const collector = new CommandCollector()
  const listed = listSkills ? await listSkills().catch(() => undefined) : undefined
  if (listed) {
    for (const skill of listed.slice(0, AGENT_COMMAND_LIMITS.commands)) {
      if (skill.enabled === false || typeof skill.name !== 'string') continue
      const description = describe({ attributes: { description: skill.interface?.shortDescription || skill.shortDescription || skill.description || '' }, body: '' })
      collector.add({ name: skill.name, ...(description ? { description } : {}), source: codexSkillSource(skill), kind: 'skill', insertText: dollar(skill.name) })
    }
  } else {
    if (projectPath) {
      collector.addFiles(await scanSkills(join(projectPath, '.agents', 'skills')), 'project', 'skill', dollar)
      collector.addFiles(await scanSkills(join(projectPath, '.codex', 'skills')), 'project', 'skill', dollar)
    }
    collector.addFiles(await scanSkills(join(codexHome, 'skills')), 'user', 'skill', dollar)
    collector.addFiles(await scanSkills(join(codexHome, 'skills', '.system')), 'agent', 'skill', dollar)
  }
  collector.addFiles(await scanMarkdown(join(codexHome, 'prompts'), ':', 1), 'user', 'command', codexPrompt)
  return collector.commands
}

const CODEX_PROMPT = /^\/prompts:([A-Za-z0-9_][\w.-]*)(?=\s|$)([^\n]*)(\n[\s\S]*)?$/

export async function expandCodexPrompt(prompt: string, codexHome: string): Promise<string> {
  const match = CODEX_PROMPT.exec(prompt)
  if (!match) return prompt
  const [, name, rawArguments, rest = ''] = match
  const root = await realDirectory(join(codexHome, 'prompts'))
  if (!root) return prompt
  const file = await within(root, join(root, `${name}.md`), 'file')
  const text = file ? await readHead(file) : undefined
  if (text === undefined) return prompt
  const template = parseFrontmatter(text).body.trim()
  const args = rawArguments.trim()
  const positional = args ? args.split(/\s+/) : []
  let used = false
  const expanded = template
    .replace(/\$\$/g, '\0')
    .replace(/\$ARGUMENTS\b/g, () => { used = true; return args })
    .replace(/\$([1-9])/g, (_, index: string) => { used = true; return positional[Number(index) - 1] ?? '' })
    .replace(/\0/g, '$')
  return `${expanded}${!used && args ? `\n\n${args}` : ''}${rest}`
}

export interface AgentCommandSources {
  codexSkills?(agent: AgentDefinition, workspace: WorkspaceExecutionContext, directory: string): Promise<CodexSkill[]>
  openCodeCommands?(agent: AgentDefinition, workspace: WorkspaceExecutionContext, directory: string): Promise<Array<{ name: string; description?: string }>>
}

export async function discoverAgentCommands(
  agent: AgentDefinition,
  workspace: WorkspaceExecutionContext,
  projectPath: string | undefined,
  sources: AgentCommandSources = {}
): Promise<AgentCommand[]> {
  const directory = projectPath ?? workspace.home
  switch (agent.executionProtocol) {
    case 'claude-code':
      return discoverClaudeCommands({ projectPath, configDir: workspace.claudeHome })
    case 'codex-app-server':
      return discoverCodexCommands({
        projectPath,
        codexHome: workspace.codexHome,
        ...(sources.codexSkills ? { listSkills: () => sources.codexSkills!(agent, workspace, directory) } : {})
      })
    default: {
      if (agent.id !== 'opencode' || !sources.openCodeCommands) return []
      const collector = new CommandCollector()
      for (const command of (await sources.openCodeCommands(agent, workspace, directory)).slice(0, AGENT_COMMAND_LIMITS.commands)) {
        const description = describe({ attributes: { description: command.description ?? '' }, body: '' })
        collector.add({ name: command.name, ...(description ? { description } : {}), source: 'agent', kind: 'command', insertText: slash(command.name) })
      }
      return collector.commands
    }
  }
}

interface CacheEntry {
  workspaceId: string
  expiresAt: number
  list: Promise<AgentCommandList>
}

export class AgentCommandCache {
  private readonly entries = new Map<string, CacheEntry>()

  constructor(
    private readonly sources: AgentCommandSources = {},
    private readonly ttlMs = CACHE_TTL_MS,
    private readonly now: () => number = Date.now
  ) {}

  list(agent: AgentDefinition, workspace: WorkspaceExecutionContext, projectPath?: string): Promise<AgentCommandList> {
    const key = JSON.stringify([workspace.workspaceId, agent.id, projectPath ?? null])
    const cached = this.entries.get(key)
    if (cached && cached.expiresAt > this.now()) return cached.list
    for (const [entryKey, entry] of this.entries) if (entry.expiresAt <= this.now()) this.entries.delete(entryKey)
    const list = discoverAgentCommands(agent, workspace, projectPath, this.sources).then(
      (commands): AgentCommandList => ({ agentId: agent.id, commands }),
      (failure: unknown): AgentCommandList => {
        this.entries.delete(key)
        return { agentId: agent.id, commands: [], error: failure instanceof Error ? failure.message : String(failure) }
      }
    )
    this.entries.set(key, { workspaceId: workspace.workspaceId, expiresAt: this.now() + this.ttlMs, list })
    return list
  }

  invalidate(workspaceId?: string): void {
    for (const [key, entry] of this.entries) {
      if (workspaceId === undefined || entry.workspaceId === workspaceId) this.entries.delete(key)
    }
  }
}
