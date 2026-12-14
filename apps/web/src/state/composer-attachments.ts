import { useEffect, useRef, useState } from 'react'
import { parseTaskAttachments } from '@anvil/protocol/task-attachments'
import { TASK_ATTACHMENT_LIMITS, type TaskFileAttachment } from '@anvil/protocol/types'

export interface ComposerAttachment {
  id: number
  filename: string
  mimeType: string
  size: number
  status: 'reading' | 'ready' | 'error'
  attachment?: TaskFileAttachment
  preview?: string
  error?: string
}

interface AttachmentInput {
  file: File | null
  mimeType: string
  pasted: boolean
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html'
}

const PREVIEWABLE_IMAGE_MIME = /^image\/(png|jpeg|webp|gif|svg\+xml|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i
const PREVIEWABLE_IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i

function isPreviewableImage(filename: string, mimeType: string): boolean {
  return PREVIEWABLE_IMAGE_MIME.test(mimeType) || PREVIEWABLE_IMAGE_EXTENSION.test(filename)
}

function resolveFilename(rawName: string, mimeType: string, id: number, pasted: boolean): string {
  const valid = Boolean(rawName.trim()) && rawName !== '.' && rawName !== '..' &&
    rawName.length <= 255 && !/[\\/\x00-\x1f\x7f]/.test(rawName)
  if (valid) return rawName
  const extension = MIME_EXTENSIONS[mimeType.toLowerCase()]
  const prefix = pasted
    ? (mimeType.toLowerCase().startsWith('image/') ? 'pasted-image' : 'pasted-file')
    : 'attached-file'
  return extension ? `${prefix}-${id}.${extension}` : `${prefix}-${id}`
}

async function readAttachment(file: File, filename: string, mimeType: string): Promise<TaskFileAttachment> {
  const [attachment] = parseTaskAttachments([{
    filename,
    mimeType,
    bytes: new Uint8Array(await file.arrayBuffer())
  }])
  return attachment
}

interface AttachmentDraft {
  entries: { current: Map<number, ComposerAttachment> }
  nextId: { current: number }
  listeners: Set<() => void>
}

const drafts = new Map<string, AttachmentDraft>()

function draftFor(key: string): AttachmentDraft {
  let draft = drafts.get(key)
  if (!draft) {
    draft = { entries: { current: new Map() }, nextId: { current: 0 }, listeners: new Set() }
    drafts.set(key, draft)
  }
  return draft
}

export function useComposerAttachments(key?: string) {
  const draft = key ? draftFor(key) : undefined
  const localEntries = useRef(new Map<number, ComposerAttachment>())
  const localNextId = useRef(0)
  const entries = draft?.entries ?? localEntries
  const nextId = draft?.nextId ?? localNextId
  const [attachments, setLocalAttachments] = useState<ComposerAttachment[]>(() => [...entries.current.values()])
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const setAttachments = (next: ComposerAttachment[]): void => {
    if (draft) for (const listener of draft.listeners) listener()
    else setLocalAttachments(next)
  }

  useEffect(() => {
    if (!draft) return
    const listener = (): void => setLocalAttachments([...draft.entries.current.values()])
    draft.listeners.add(listener)
    listener()
    return () => { draft.listeners.delete(listener) }
  }, [draft])

  const clear = (): void => {
    for (const entry of entries.current.values()) if (entry.preview) URL.revokeObjectURL(entry.preview)
    entries.current.clear()
  }
  useEffect(() => draft ? undefined : clear, [])

  const remove = (id: number): void => {
    const entry = entries.current.get(id)
    if (entry?.preview) URL.revokeObjectURL(entry.preview)
    entries.current.delete(id)
    setAttachments([...entries.current.values()])
    setAttachmentError(null)
  }

  const ingest = (inputs: readonly AttachmentInput[]): void => {
    if (!inputs.length) return
    setAttachmentError(null)
    for (const input of inputs) {
      if (entries.current.size >= TASK_ATTACHMENT_LIMITS.count) {
        setAttachmentError(`Attach at most ${TASK_ATTACHMENT_LIMITS.count} files. Remove a file before attaching more.`)
        break
      }
      const id = ++nextId.current
      const rawMime = (input.file?.type || input.mimeType || '').trim()
      const mimeType = rawMime || 'application/octet-stream'
      const initialName = input.file?.name || `${input.pasted ? 'Pasted' : 'Attached'} file ${id}`
      const entry: ComposerAttachment = {
        id,
        filename: initialName,
        mimeType,
        size: 0,
        status: 'reading'
      }
      entries.current.set(id, entry)
      try {
        if (!input.file) throw new Error('The clipboard file could not be read. Copy it again and retry.')
        const filename = resolveFilename(input.file.name, rawMime, id, input.pasted)
        entry.filename = filename
        if (input.file.size > TASK_ATTACHMENT_LIMITS.perFileBytes) {
          throw new Error('Files must be at most 10 MiB each')
        }
        const total = [...entries.current.values()].reduce((sum, item) => sum + item.size, 0)
        if (total + input.file.size > TASK_ATTACHMENT_LIMITS.totalBytes) {
          throw new Error('Combined file size must be at most 20 MiB')
        }
        entry.size = input.file.size
        const file = input.file
        void readAttachment(file, filename, mimeType).then((attachment) => {
          if (entries.current.get(id) !== entry) return
          parseTaskAttachments(
            [...entries.current.values()]
              .flatMap((item) => item.attachment ? [item.attachment] : [])
              .concat(attachment)
          )
          if (isPreviewableImage(filename, attachment.mimeType)) {
            entry.preview = URL.createObjectURL(file)
          }
          entry.attachment = attachment
          entry.mimeType = attachment.mimeType
          entry.size = attachment.bytes.byteLength
          entry.status = 'ready'
          setAttachments([...entries.current.values()])
        }).catch((error: unknown) => {
          if (entries.current.get(id) !== entry) return
          entry.status = 'error'
          entry.size = 0
          entry.error = error instanceof Error ? error.message : 'The file could not be read'
          setAttachments([...entries.current.values()])
        })
      } catch (error) {
        entry.status = 'error'
        entry.size = 0
        entry.error = error instanceof Error ? error.message : 'The file could not be read'
      }
    }
    setAttachments([...entries.current.values()])
  }

  const attach = (files: readonly File[]): void => {
    ingest(files.map((file) => ({ file, mimeType: file.type, pasted: false })))
  }

  const paste = (items: DataTransferItemList): void => {
    ingest(Array.from(items)
      .filter((item) => item.kind === 'file')
      .map((item) => ({ file: item.getAsFile(), mimeType: item.type, pasted: true })))
  }

  return {
    attachments,
    attachmentError,
    attach,
    paste,
    remove,
    pending: attachments.some((item) => item.status === 'reading'),
    ready: attachments.flatMap((item) => item.attachment ? [item.attachment] : []),
    reset: (): void => { clear(); setAttachments([]); setAttachmentError(null) }
  }
}
