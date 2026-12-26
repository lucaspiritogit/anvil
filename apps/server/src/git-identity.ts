import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { GitIdentity } from './git/command'

const execFileAsync = promisify(execFile)
const IDENTITY_TTL_MS = 60 * 60 * 1000

const ATTRIBUTION = ['name', 'email'] as const

function readAttribution(args: string[], env: NodeJS.ProcessEnv, required = false): Partial<GitIdentity> {
  const identity: Partial<GitIdentity> = {}
  for (const field of ATTRIBUTION) {
    try {
      const value = execFileSync('git', ['config', ...args, '--get', `user.${field}`], {
        env, encoding: 'utf8', timeout: 5_000, maxBuffer: 16_384,
        stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
      }).trim()
      if (value) identity[field] = value
    } catch (error) {
      if (required && typeof (error as { status?: unknown }).status !== 'number') throw error
      // Missing global identity is normal; project Git config still takes precedence.
    }
  }
  return identity
}

export function seedWorkspaceGitIdentity(directory: string, inherited: NodeJS.ProcessEnv = process.env): string {
  const file = join(directory, 'git-identity')
  const shared = join(directory, 'home', '.gitconfig')
  if (!existsSync(file)) {
    const global = readAttribution(['--global'], inherited)
    const existing = existsSync(shared) ? readAttribution(['--file', shared], inherited, true) : {}
    const identity = { ...global, ...existing }
    if (ATTRIBUTION.some((field) => existing[field] && global[field] && existing[field] !== global[field])) {
      console.warn(`Agents in this workspace commit as ${identity.name} <${identity.email}>, which differs from your global Git identity. To change it, edit ${file}`)
    }
    // Copy only commit attribution. Includes, helpers, signing commands and other
    // global Git configuration must not become credential fallback paths.
    const lines = ATTRIBUTION.flatMap((field) => identity[field] ? [`\t${field} = ${JSON.stringify(identity[field])}`] : [])
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(`${file}.pending`, ['[user]', ...lines].join('\n') + '\n', { mode: 0o600 })
    renameSync(`${file}.pending`, file)
  }
  if (!existsSync(shared)) {
    mkdirSync(join(directory, 'home'), { recursive: true, mode: 0o700 })
    writeFileSync(shared, readFileSync(file), { mode: 0o600 })
  }
  return file
}

function taskGitDirectory(directory: string, taskId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(taskId)) throw new Error('Invalid task Git config owner')
  return join(directory, 'task-git', taskId)
}

export function resetTaskGitConfig(directory: string, taskId: string): string {
  const owner = taskGitDirectory(directory, taskId)
  const file = join(owner, 'gitconfig')
  const seed = readFileSync(join(directory, 'git-identity'), 'utf8')
  if (!existsSync(file) || readFileSync(file, 'utf8') !== seed) {
    mkdirSync(owner, { recursive: true, mode: 0o700 })
    writeFileSync(file, seed, { mode: 0o600 })
  }
  return file
}

export function removeTaskGitConfig(directory: string, taskId: string): void {
  rmSync(taskGitDirectory(directory, taskId), { recursive: true, force: true })
}

export function pruneTaskGitConfigs(directory: string, owners: Set<string>): void {
  const root = join(directory, 'task-git')
  if (!existsSync(root)) return
  for (const name of readdirSync(root)) {
    if (!owners.has(name)) rmSync(join(root, name), { recursive: true, force: true })
  }
}

export interface GitIdentitySources {
  workspaces: () => { id: string; directory: string; projectPaths: string[] }[]
  token: (workspaceId: string) => Promise<string>
  identity: (token: string) => Promise<GitIdentity>
}

function contains(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child))
  return !path || !path.startsWith('..') && !isAbsolute(path)
}

async function configured(file: string, key: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('git', ['config', '--file', file, '--get', key], { encoding: 'utf8', windowsHide: true, timeout: 5_000 })
    return Boolean(stdout.trim())
  } catch {
    return false
  }
}

export class WorkspaceGitIdentity {
  private readonly cache = new Map<string, { expires: number; identity: Promise<GitIdentity | undefined> }>()

  constructor(private readonly sources: GitIdentitySources) {}

  invalidate(workspaceId: string): void {
    this.cache.delete(workspaceId)
  }

  async prepareAgentHome(workspaceId: string, directory: string): Promise<void> {
    const file = seedWorkspaceGitIdentity(directory)
    if (await configured(file, 'user.name') && await configured(file, 'user.email')) return
    await this.forWorkspace(workspaceId, directory)
  }

  forPath(cwd: string): Promise<GitIdentity | undefined> {
    const workspace = this.sources.workspaces().find((entry) =>
      contains(entry.directory, cwd) || entry.projectPaths.some((path) => contains(path, cwd)))
    return workspace ? this.forWorkspace(workspace.id, workspace.directory) : Promise.resolve(undefined)
  }

  forWorkspace(workspaceId: string, directory: string): Promise<GitIdentity | undefined> {
    const cached = this.cache.get(workspaceId)
    if (cached && cached.expires > Date.now()) return cached.identity
    const identity = this.resolve(workspaceId, directory)
    this.cache.set(workspaceId, { expires: Date.now() + IDENTITY_TTL_MS, identity })
    void identity.then((value) => { if (!value) this.cache.delete(workspaceId) })
    return identity
  }

  private async resolve(workspaceId: string, directory: string): Promise<GitIdentity | undefined> {
    let identity: GitIdentity
    try {
      identity = await this.sources.identity(await this.sources.token(workspaceId))
    } catch {
      return undefined
    }
    try {
      await this.fillIdentity(seedWorkspaceGitIdentity(directory), identity)
      await this.fillIdentity(join(directory, 'home', '.gitconfig'), identity)
    } catch {}
    return identity
  }

  private async fillIdentity(file: string, identity: GitIdentity): Promise<void> {
    for (const [key, value] of [['user.name', identity.name], ['user.email', identity.email]] as const) {
      if (await configured(file, key)) continue
      await execFileAsync('git', ['config', '--file', file, key, value], { windowsHide: true, timeout: 5_000 })
    }
  }
}
