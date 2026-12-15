import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeServerTarget, serverAddress, type ServerTarget } from '@anvil/protocol/server-address'

export const SERVER_CONNECTION_SETTINGS_FILENAME = 'server-connection.json'

interface StoredServerConnectionSettings {
  version: 1
  target: ServerTarget
  remotes?: string[]
}

function storedRemotes(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  const remotes = (value as Partial<StoredServerConnectionSettings>).remotes
  if (!Array.isArray(remotes)) return []
  const valid: string[] = []
  for (const remote of remotes) {
    try {
      const url = serverAddress(String(remote))
      if (!valid.includes(url)) valid.push(url)
    } catch {}
  }
  return valid
}

function storedTarget(value: unknown): ServerTarget | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Partial<StoredServerConnectionSettings>
  if (record.version !== 1) return undefined
  try {
    return normalizeServerTarget(record.target)
  } catch {
    return undefined
  }
}

export function resolveServerTarget(saved: ServerTarget | undefined, environment: NodeJS.ProcessEnv): ServerTarget {
  if (saved) return normalizeServerTarget(saved)
  if (environment.ANVIL_SERVER_URL) {
    return { mode: 'remote', url: serverAddress(environment.ANVIL_SERVER_URL) }
  }
  return { mode: 'local' }
}

export class ServerConnectionSettings {
  private readonly path: string

  constructor(private readonly profileDirectory: string) {
    this.path = join(profileDirectory, SERVER_CONNECTION_SETTINGS_FILENAME)
  }

  private async read(): Promise<unknown> {
    let contents: string
    try {
      contents = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new Error('Could not read the saved Anvil server target.', { cause: error })
    }
    try {
      return JSON.parse(contents)
    } catch {
      return undefined
    }
  }

  async load(): Promise<ServerTarget | undefined> {
    return storedTarget(await this.read())
  }

  async remotes(): Promise<string[]> {
    const record = await this.read()
    const remotes = storedRemotes(record)
    const target = storedTarget(record)
    if (target?.mode === 'remote' && !remotes.includes(target.url)) remotes.unshift(target.url)
    return remotes
  }

  async resolve(environment: NodeJS.ProcessEnv = process.env): Promise<ServerTarget> {
    return resolveServerTarget(await this.load(), environment)
  }

  async save(target: ServerTarget): Promise<ServerTarget> {
    const normalized = normalizeServerTarget(target)
    const remotes = await this.remotes().catch((): string[] => [])
    if (normalized.mode === 'remote' && !remotes.includes(normalized.url)) remotes.push(normalized.url)
    await this.write(normalized, remotes)
    return normalized
  }

  async addRemote(url: string): Promise<string[]> {
    const normalized = serverAddress(url)
    const record = await this.read()
    const remotes = await this.remotes()
    if (!remotes.includes(normalized)) remotes.push(normalized)
    await this.write(storedTarget(record) ?? { mode: 'local' }, remotes)
    return remotes
  }

  async removeRemote(url: string): Promise<string[]> {
    const record = await this.read()
    const target = storedTarget(record) ?? { mode: 'local' }
    if (target.mode === 'remote' && target.url === url) throw new Error('Switch the home server away from this machine before removing it.')
    const remotes = (await this.remotes()).filter((remote) => remote !== url)
    await this.write(target, remotes)
    return remotes
  }

  private async write(target: ServerTarget, remotes: string[]): Promise<void> {
    const record: StoredServerConnectionSettings = { version: 1, target, ...(remotes.length ? { remotes } : {}) }
    await mkdir(this.profileDirectory, { recursive: true, mode: 0o700 })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true })
      await rename(temporary, this.path)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true })
  }
}
