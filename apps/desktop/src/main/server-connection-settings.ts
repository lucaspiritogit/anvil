import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { serverAddress } from '@anvil/protocol/server-address'

export const SERVER_CONNECTION_SETTINGS_FILENAME = 'server-connection.json'

interface StoredServerConnectionSettings {
  version: 1
  target: { mode: 'local' }
  remotes?: string[]
}

function storedRemotes(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  const record = value as { version?: unknown; target?: { mode?: unknown; url?: unknown } | null; remotes?: unknown }
  const candidates = [
    ...(record.version === 1 && record.target?.mode === 'remote' ? [record.target.url] : []),
    ...(Array.isArray(record.remotes) ? record.remotes : [])
  ]
  const valid: string[] = []
  for (const remote of candidates) {
    try {
      const url = serverAddress(String(remote))
      if (!valid.includes(url)) valid.push(url)
    } catch {}
  }
  return valid
}

export class ServerConnectionSettings {
  private readonly path: string

  constructor(private readonly profileDirectory: string) {
    this.path = join(profileDirectory, SERVER_CONNECTION_SETTINGS_FILENAME)
  }

  private async contents(): Promise<string | undefined> {
    try {
      return await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new Error('Could not read the saved Anvil machines.', { cause: error })
    }
  }

  private async read(): Promise<unknown> {
    const contents = await this.contents()
    if (contents === undefined) return undefined
    try {
      return JSON.parse(contents)
    } catch {
      return undefined
    }
  }

  async migrate(environment: NodeJS.ProcessEnv = process.env): Promise<void> {
    if (await this.contents() === undefined) {
      if (environment.ANVIL_SERVER_URL) await this.write([serverAddress(environment.ANVIL_SERVER_URL)])
      return
    }
    const record = await this.read() as { target?: { mode?: unknown } | null } | null | undefined
    if (record?.target?.mode === 'remote') await this.write(storedRemotes(record))
  }

  async remotes(): Promise<string[]> {
    return storedRemotes(await this.read())
  }

  async addRemote(url: string): Promise<string[]> {
    const normalized = serverAddress(url)
    const remotes = await this.remotes()
    if (!remotes.includes(normalized)) remotes.push(normalized)
    await this.write(remotes)
    return remotes
  }

  async removeRemote(url: string): Promise<string[]> {
    const remotes = (await this.remotes()).filter((remote) => remote !== url)
    await this.write(remotes)
    return remotes
  }

  private async write(remotes: string[]): Promise<void> {
    const record: StoredServerConnectionSettings = { version: 1, target: { mode: 'local' }, ...(remotes.length ? { remotes } : {}) }
    await mkdir(this.profileDirectory, { recursive: true, mode: 0o700 })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true })
      await rename(temporary, this.path)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
