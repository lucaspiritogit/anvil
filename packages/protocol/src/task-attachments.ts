import { TASK_ATTACHMENT_LIMITS, type TaskFileAttachment } from './types'

export function parseTaskAttachments(value: unknown, field = 'attachments'): TaskFileAttachment[] {
  const invalid = (message: string): never => { throw new Error(`Invalid ${field}: ${message}`) }
  if (!Array.isArray(value) || value.length > TASK_ATTACHMENT_LIMITS.count) {
    return invalid(`provide an array of at most ${TASK_ATTACHMENT_LIMITS.count} attachments`)
  }
  let total = 0
  return Array.from(value, (entry: unknown, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      (Object.getPrototypeOf(entry) !== Object.prototype && Object.getPrototypeOf(entry) !== null)) {
      return invalid(`attachment ${index + 1} must contain filename, mimeType and bytes`)
    }
    const attachment = entry as Record<string, unknown>
    if (Object.keys(attachment).some((key) => !['filename', 'mimeType', 'bytes'].includes(key))) {
      return invalid(`attachment ${index + 1} has unknown fields`)
    }
    if (typeof attachment.filename !== 'string' || !attachment.filename.trim() ||
      attachment.filename === '.' || attachment.filename === '..' ||
      attachment.filename.length > 255 || /[\\/\x00-\x1f\x7f]/.test(attachment.filename)) {
      return invalid(`attachment ${index + 1} needs a filename without directory separators, up to 255 characters`)
    }
    if (typeof attachment.mimeType !== 'string' || attachment.mimeType.length > 255 || /[\x00-\x1f\x7f]/.test(attachment.mimeType)) {
      return invalid(`attachment ${index + 1} needs a valid MIME type string`)
    }
    if (!(attachment.bytes instanceof Uint8Array) || !(attachment.bytes.buffer instanceof ArrayBuffer) ||
      attachment.bytes.byteLength > TASK_ATTACHMENT_LIMITS.perFileBytes) {
      return invalid(`attachment ${index + 1} bytes must be a Uint8Array of at most 10 MiB`)
    }
    total += attachment.bytes.byteLength
    if (total > TASK_ATTACHMENT_LIMITS.totalBytes) return invalid('combined attachment bytes must be at most 20 MiB')
    const mimeType = attachment.mimeType.trim() || 'application/octet-stream'
    return { filename: attachment.filename, mimeType, bytes: new Uint8Array(attachment.bytes) }
  })
}
