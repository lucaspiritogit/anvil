import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { validateImageHeaders } from '@anvil/protocol/image-headers'
import { TASK_MEDIA_LIMITS, TASK_MEDIA_TOKEN_TTL_MS, type TaskEventMedia, type TaskMediaToken } from '@anvil/protocol/types'

export interface TaskMediaLimits {
  perImageBytes: number
  count: number
  totalBytes: number
  pixels: number
}

interface ManifestEntry extends Omit<TaskEventMedia, 'expired'> {
  eventId: string
}

interface Manifest {
  entries: ManifestEntry[]
  expired: string[]
}

export interface TaskMediaFile extends Pick<TaskEventMedia, 'id' | 'mimeType' | 'width' | 'height' | 'source'> {
  path: string
}

const MEDIA_EXTENSIONS: Record<TaskEventMedia['mimeType'], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

export function promptWithScreenshots(prompt: string, files: readonly TaskMediaFile[]): string {
  if (!files.length) return prompt
  const block = [
    `Attached screenshot${files.length === 1 ? '' : 's'} from earlier in this task (saved outside the repository; open ${files.length === 1 ? 'it' : 'them'} directly from ${files.length === 1 ? 'this path' : 'these paths'}):`,
    ...files.map((file) => `- ${file.path} (${file.source}${file.width && file.height ? `, ${file.width}x${file.height}` : ''})`)
  ].join('\n')
  return prompt ? `${prompt}\n\n${block}` : block
}

export type TaskMediaRead = { bytes: Uint8Array; mimeType: TaskEventMedia['mimeType'] } | 'expired' | undefined

const MEDIA_ID = /^[a-f0-9]{64}$/

/** Agent-produced images, stored once per task by content hash and served only through the media route. */
export class TaskMediaStorage {
  constructor(
    private readonly root: string | ((taskId: string) => string),
    private readonly limits: TaskMediaLimits = TASK_MEDIA_LIMITS
  ) {}

  private path(taskId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error('Invalid task media owner')
    const root = typeof this.root === 'string' ? this.root : this.root(taskId)
    return join(root, taskId)
  }

  private manifest(directory: string): Manifest {
    try {
      const parsed = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as Partial<Manifest>
      return {
        entries: Array.isArray(parsed.entries) ? parsed.entries.filter((entry) => entry && MEDIA_ID.test(entry.id) && typeof entry.eventId === 'string') : [],
        expired: Array.isArray(parsed.expired) ? parsed.expired.filter((id) => MEDIA_ID.test(id)) : []
      }
    } catch {
      return { entries: [], expired: [] }
    }
  }

  private write(directory: string, name: string, data: string | Uint8Array): void {
    const pending = join(directory, `${randomUUID()}.pending`)
    try {
      writeFileSync(pending, data, { mode: 0o600 })
      renameSync(pending, join(directory, name))
    } finally {
      rmSync(pending, { force: true })
    }
  }

  save(taskId: string, input: { eventId: string; source: string; bytes: Uint8Array }): TaskEventMedia {
    const directory = this.path(taskId)
    const { bytes } = input
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > this.limits.perImageBytes) {
      throw new Error(`Task media must be nonempty and at most ${this.limits.perImageBytes} bytes`)
    }
    if (typeof input.eventId !== 'string' || !input.eventId) throw new Error('Task media needs an owning event')
    const source = typeof input.source === 'string' ? input.source.replace(/\s+/g, ' ').trim().slice(0, 100) : ''
    if (!source) throw new Error('Task media needs a source')
    const image = validateImageHeaders(bytes, { pixels: this.limits.pixels })
    const id = createHash('sha256').update(bytes).digest('hex')
    const reference: TaskEventMedia = { id, mimeType: image.mimeType, bytes: bytes.byteLength, width: image.width, height: image.height, source }

    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const manifest = this.manifest(directory)
    const file = join(directory, `${id}.image`)
    if (!existsSync(file)) this.write(directory, `${id}.image`, bytes)
    manifest.expired = manifest.expired.filter((expired) => expired !== id)
    if (!manifest.entries.some((entry) => entry.id === id && entry.eventId === input.eventId)) {
      manifest.entries.push({ ...reference, eventId: input.eventId })
    }
    this.evict(directory, manifest, id)
    this.write(directory, 'manifest.json', JSON.stringify(manifest))
    return reference
  }

  private evict(directory: string, manifest: Manifest, keep: string): void {
    const expired = new Set(manifest.expired)
    const live = (): ManifestEntry[] => {
      const seen = new Set<string>()
      return manifest.entries.filter((entry) => !expired.has(entry.id) && !seen.has(entry.id) && seen.add(entry.id))
    }
    const over = (entries: ManifestEntry[]): boolean =>
      entries.length > this.limits.count || entries.reduce((sum, entry) => sum + entry.bytes, 0) > this.limits.totalBytes
    for (let stored = live(); over(stored); stored = live()) {
      const edges = new Set<string>()
      const byEvent = new Map<string, ManifestEntry[]>()
      for (const entry of manifest.entries) byEvent.set(entry.eventId, [...byEvent.get(entry.eventId) ?? [], entry])
      for (const entries of byEvent.values()) {
        edges.add(entries[0].id)
        edges.add(entries.at(-1)!.id)
      }
      const victim = stored.find((entry) => entry.id !== keep && !edges.has(entry.id)) ?? stored.find((entry) => entry.id !== keep)
      if (!victim) return
      rmSync(join(directory, `${victim.id}.image`), { force: true })
      expired.add(victim.id)
      manifest.expired.push(victim.id)
    }
  }

  read(taskId: string, id: string): TaskMediaRead {
    if (!MEDIA_ID.test(id)) return undefined
    const directory = this.path(taskId)
    if (!existsSync(directory)) return undefined
    const manifest = this.manifest(directory)
    const entry = manifest.entries.find((candidate) => candidate.id === id)
    if (!entry) return undefined
    if (manifest.expired.includes(id)) return 'expired'
    try {
      return { bytes: new Uint8Array(readFileSync(join(directory, `${id}.image`))), mimeType: entry.mimeType }
    } catch {
      return 'expired'
    }
  }

  attach(taskId: string, id: string): TaskMediaFile | 'expired' | undefined {
    if (!MEDIA_ID.test(id)) return undefined
    const directory = this.path(taskId)
    if (!existsSync(directory)) return undefined
    const entry = this.manifest(directory).entries.find((candidate) => candidate.id === id)
    if (!entry) return undefined
    const attached = join(directory, 'attached')
    const path = join(attached, `${id.slice(0, 16)}.${MEDIA_EXTENSIONS[entry.mimeType]}`)
    if (!existsSync(path)) {
      const original = join(directory, `${id}.image`)
      if (!existsSync(original)) return 'expired'
      mkdirSync(attached, { recursive: true, mode: 0o700 })
      const pending = join(attached, `${randomUUID()}.pending`)
      try {
        copyFileSync(original, pending)
        renameSync(pending, path)
      } finally {
        rmSync(pending, { force: true })
      }
    }
    return { id, path, mimeType: entry.mimeType, width: entry.width, height: entry.height, source: entry.source }
  }

  expired(taskId: string): Set<string> {
    const directory = this.path(taskId)
    return new Set(existsSync(directory) ? this.manifest(directory).expired : [])
  }

  prune(owners: Set<string>): void {
    if (typeof this.root !== 'string') throw new Error('Prune one workspace media directory at a time')
    if (!existsSync(this.root)) return
    for (const name of readdirSync(this.root)) {
      if (!owners.has(name)) rmSync(join(this.root, name), { recursive: true, force: true })
      else for (const file of readdirSync(join(this.root, name))) {
        if (file.endsWith('.pending')) rmSync(join(this.root, name, file), { force: true })
      }
    }
  }

  remove(taskId: string): void {
    rmSync(this.path(taskId), { recursive: true, force: true })
  }
}

/** Short-lived, task-scoped path tokens so an `<img src>` can load media without an Authorization header. */
export class TaskMediaTokens {
  private readonly tokens = new Map<string, { taskId: string; expiresAt: number }>()

  constructor(private readonly ttl: number = TASK_MEDIA_TOKEN_TTL_MS, private readonly now: () => number = Date.now) {}

  issue(taskId: string): TaskMediaToken {
    const now = this.now()
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt <= now) this.tokens.delete(token)
      else if (entry.taskId === taskId && entry.expiresAt - now > this.ttl / 2) return { taskId, token, expiresAt: entry.expiresAt }
    }
    const token = randomBytes(32).toString('base64url')
    const expiresAt = now + this.ttl
    this.tokens.set(token, { taskId, expiresAt })
    return { taskId, token, expiresAt }
  }

  authorized(token: string, taskId: string): boolean {
    const entry = this.tokens.get(token)
    if (!entry) return false
    if (entry.expiresAt <= this.now()) {
      this.tokens.delete(token)
      return false
    }
    return entry.taskId === taskId
  }

  revoke(taskId: string): void {
    for (const [token, entry] of this.tokens) if (entry.taskId === taskId) this.tokens.delete(token)
  }
}

export function resolveTaskMedia(
  source: { tokens: TaskMediaTokens; storage: TaskMediaStorage; hasTask(taskId: string): boolean },
  token: string, taskId: string, mediaId: string
): Exclude<TaskMediaRead, undefined> | 'unauthorized' | undefined {
  if (!source.tokens.authorized(token, taskId)) return 'unauthorized'
  return source.hasTask(taskId) ? source.storage.read(taskId, mediaId) : undefined
}
