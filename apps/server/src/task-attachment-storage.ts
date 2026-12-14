import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { TaskFileAttachment } from '@anvil/protocol/types'

export interface StoredTaskAttachment {
  filename: string
  storedName: string
  mimeType: string
  size: number
  path: string
}

interface StoredAttachmentManifestEntry {
  filename: string
  storedName: string
  mimeType: string
  size: number
}

const MANIFEST_NAME = 'manifest.json'
const MAX_STORED_NAME_LENGTH = 200
const FOLLOWUP_SUFFIX = '.followups'

function safeStoredName(filename: string, taken: Set<string>, index: number): string {
  const cleaned = filename.replace(/[<>:"|?*]/g, '_').trim()
  const rawExtension = extname(cleaned)
  const extension = rawExtension.length <= 32 ? rawExtension : ''
  const rawStem = extension ? cleaned.slice(0, -extension.length) : cleaned
  const baseStem = (rawStem || `attachment-${index + 1}`).slice(0, Math.max(1, MAX_STORED_NAME_LENGTH - extension.length - 12))
  let candidate = `${baseStem}${extension}`
  if (candidate.toLowerCase() === MANIFEST_NAME || candidate === '.' || candidate === '..' || taken.has(candidate.toLowerCase())) {
    let suffix = 2
    do {
      candidate = `${baseStem}-${suffix}${extension}`
      suffix += 1
    } while (candidate.toLowerCase() === MANIFEST_NAME || taken.has(candidate.toLowerCase()))
  }
  taken.add(candidate.toLowerCase())
  return candidate
}

function isValidStoredName(name: unknown): name is string {
  return typeof name === 'string' && Boolean(name.trim()) &&
    name !== '.' && name !== '..' && name.toLowerCase() !== MANIFEST_NAME &&
    !/[\\/\x00-\x1f\x7f]/.test(name)
}

export function promptWithAttachments(prompt: string, attachments: readonly Pick<StoredTaskAttachment, 'filename' | 'mimeType' | 'size' | 'path'>[] | undefined): string {
  if (!attachments?.length) return prompt
  const summary = attachments.map(({ filename, mimeType, size, path }) => ({ filename, mimeType, size, path }))
  const block = [
    'Attached files (saved outside the repository; inspect or read them directly from these paths):',
    JSON.stringify(summary)
  ].join('\n\n')
  return prompt ? `${prompt}\n\n${block}` : block
}

export class TaskAttachmentStorage {
  constructor(private readonly root: string | ((taskId: string) => string)) {}

  private path(taskId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error('Invalid task attachment owner')
    const root = typeof this.root === 'string' ? this.root : this.root(taskId)
    return join(root, taskId)
  }

  save(taskId: string, attachments: readonly TaskFileAttachment[]): StoredTaskAttachment[] {
    return attachments.length ? this.write(this.path(taskId), attachments) : []
  }

  saveFollowup(taskId: string, attachments: readonly TaskFileAttachment[]): StoredTaskAttachment[] {
    return attachments.length ? this.write(join(`${this.path(taskId)}${FOLLOWUP_SUFFIX}`, randomUUID()), attachments) : []
  }

  private write(target: string, attachments: readonly TaskFileAttachment[]): StoredTaskAttachment[] {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    const pending = `${target}-${randomUUID()}.pending`
    mkdirSync(pending, { mode: 0o700 })
    try {
      const taken = new Set<string>()
      const manifest: StoredAttachmentManifestEntry[] = attachments.map((attachment, index) => {
        const storedName = safeStoredName(attachment.filename, taken, index)
        writeFileSync(join(pending, storedName), attachment.bytes, { mode: 0o600 })
        return {
          filename: attachment.filename,
          storedName,
          mimeType: attachment.mimeType,
          size: attachment.bytes.byteLength
        }
      })
      writeFileSync(join(pending, MANIFEST_NAME), JSON.stringify(manifest), { mode: 0o600 })
      renameSync(pending, target)
      return manifest.map((entry) => ({ ...entry, path: join(target, entry.storedName) }))
    } finally {
      rmSync(pending, { recursive: true, force: true })
    }
  }

  read(taskId: string): StoredTaskAttachment[] | undefined {
    const directory = this.path(taskId)
    if (!existsSync(directory)) return undefined
    try {
      const parsed = JSON.parse(readFileSync(join(directory, MANIFEST_NAME), 'utf8')) as unknown
      if (!Array.isArray(parsed)) throw new Error('Invalid manifest')
      return parsed.map((item) => {
        if (!item || typeof item !== 'object') throw new Error('Invalid entry')
        const entry = item as Record<string, unknown>
        if (typeof entry.filename !== 'string' || !entry.filename.trim() ||
          !isValidStoredName(entry.storedName) ||
          typeof entry.mimeType !== 'string' ||
          typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
          throw new Error('Invalid entry metadata')
        }
        const filePath = join(directory, entry.storedName)
        if (!existsSync(filePath)) throw new Error('Missing file')
        return {
          filename: entry.filename,
          storedName: entry.storedName,
          mimeType: entry.mimeType,
          size: entry.size,
          path: filePath
        }
      })
    } catch {
      throw new Error('Saved task attachments are unreadable. Start a new task and attach the original files again.')
    }
  }

  prune(owners: Set<string>): void {
    if (typeof this.root !== 'string') throw new Error('Prune one workspace attachment directory at a time')
    if (!existsSync(this.root)) return
    for (const name of readdirSync(this.root)) {
      const owner = name.endsWith(FOLLOWUP_SUFFIX) ? name.slice(0, -FOLLOWUP_SUFFIX.length) : name
      if (!owners.has(owner)) rmSync(join(this.root, name), { recursive: true, force: true })
    }
  }

  remove(taskId: string): void {
    rmSync(this.path(taskId), { recursive: true, force: true })
    rmSync(`${this.path(taskId)}${FOLLOWUP_SUFFIX}`, { recursive: true, force: true })
  }
}
