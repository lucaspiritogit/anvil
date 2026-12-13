import { createHash, randomUUID } from 'node:crypto'
import { TASK_MEDIA_LIMITS, type TaskEvent as OutputEvent, type TaskEventMedia } from '@anvil/protocol/types'
import type { TaskEventEdit } from '@anvil/protocol/task-event-edits'
import type { TaskEvent, TaskInput } from './agent-executor'

const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g

export function toolInputDescription(input: unknown): string {
  if (typeof input === 'string') return input
  if (input == null) return ''
  if (typeof input === 'object' && !Array.isArray(input)) {
    const argumentsObject = input as Record<string, unknown>
    for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'description']) {
      if (typeof argumentsObject[key] === 'string') return argumentsObject[key]
    }
  }
  return JSON.stringify(input)
}

export function toolInputTitle(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const description = (input as Record<string, unknown>).description
  return typeof description === 'string' && description.trim() && description.length <= 200 && !description.includes('\n') ? description.trim() : undefined
}

export function decodeToolImage(data: unknown): Uint8Array {
  if (typeof data !== 'string' || data.length > Math.ceil(TASK_MEDIA_LIMITS.perImageBytes / 3) * 4 + 4) return new Uint8Array(0)
  return new Uint8Array(Buffer.from(data, 'base64'))
}

function mediaSource(name: string): string {
  const tool = name.replace(/^mcp__.+?__/, '')
  return (/\s/.test(tool) ? tool : tool.slice(tool.lastIndexOf('/') + 1)) || 'tool'
}

interface ToolCallState {
  use?: OutputEvent
  result?: OutputEvent
  images?: Map<string, TaskEventMedia | string>
}

/** Tool snapshots use stable event IDs. Storage and the renderer replace, not append.
 * The first tool_use line is its name; subsequent lines describe its input.
 * Each instance is execution-scoped so reused protocol IDs cannot overwrite history.
 */
export class ToolOutput {
  private readonly calls = new Map<string, ToolCallState>()

  private readonly issueId: string | undefined

  constructor(private readonly input: TaskInput, private readonly onEvent: (event: TaskEvent) => void) {
    this.issueId = input.issueId
  }

  use(callId: string, name: string, description = '', edits?: TaskEventEdit[], title?: string): void {
    const previous = this.calls.get(callId)?.use
    this.publish(callId, 'use', `${name.replace(/\s+/g, ' ').trim()}${description ? `\n${description}` : ''}`, false, edits ?? previous?.edits, undefined, title?.replace(/\s+/g, ' ').trim() || previous?.title)
    // Reserve the result beside its call even when several tools run concurrently.
    if (!this.calls.get(callId)?.result) this.result(callId, '')
  }

  edits(callId: string, edits: TaskEventEdit[]): void {
    const previous = this.calls.get(callId)?.use
    if (previous) this.publish(callId, 'use', previous.text, false, edits, undefined, previous.title)
  }

  result(callId: string, text: string, failed = false, images?: Uint8Array[]): void {
    if (!images?.length) {
      this.publish(callId, 'result', text, failed, undefined, images ? undefined : this.calls.get(callId)?.result?.media)
      return
    }
    const eventId = this.reserve(callId)
    const call = this.calls.get(callId)!
    const stored = call.images ??= new Map<string, TaskEventMedia | string>()
    const source = mediaSource(call.use?.text.split('\n', 1)[0] ?? '')
    const media: TaskEventMedia[] = []
    const notes: string[] = []
    for (const bytes of images) {
      const key = createHash('sha256').update(bytes).digest('hex')
      let saved = stored.get(key)
      if (saved === undefined) {
        try {
          if (!this.input.saveMedia) throw new Error('Task media storage is unavailable')
          saved = this.input.saveMedia({ eventId, source, bytes })
        } catch (error) {
          saved = `Skipped image: ${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim()}`
        }
        stored.set(key, saved)
      }
      if (typeof saved === 'string') notes.push(saved)
      else if (!media.some((reference) => reference.id === saved.id)) media.push(saved)
    }
    const summary = text || (media.length ? `${media.length} image${media.length === 1 ? '' : 's'}` : '')
    this.publish(callId, 'result', [summary, ...notes].filter(Boolean).join('\n'), failed, undefined, media)
  }

  append(callId: string, text: string): void {
    this.result(callId, (this.calls.get(callId)?.result?.text ?? '') + text)
  }

  finish(callId: string, text: string | undefined, status: string, failed: boolean, images?: Uint8Array[]): void {
    this.result(callId, text ?? (images?.length ? '' : this.calls.get(callId)?.result?.text || status), failed, images)
  }

  private reserve(callId: string): string {
    const call = this.calls.get(callId) ?? {}
    if (!call.result) {
      this.calls.set(callId, call)
      this.publish(callId, 'result', '', false)
    }
    return this.calls.get(callId)!.result!.id
  }

  private publish(callId: string, slot: 'use' | 'result', text: string, failed: boolean, edits?: TaskEventEdit[], media?: TaskEventMedia[], title?: string): void {
    const call = this.calls.get(callId) ?? {}
    const previous = call[slot]
    const nextMedia = media?.length ? media : undefined
    const category = slot === 'use' ? 'tool_use' : failed ? 'error' : 'tool_result'
    const cleaned = text.replace(ANSI, '').replace(/\r(?=\n|$)/g, '')
    const usableEdits = edits?.filter((edit) => edit.additions || edit.deletions)
    const nextEdits = usableEdits?.length ? usableEdits : undefined
    if (previous?.text === cleaned && previous.category === category && previous.title === title && JSON.stringify(previous.edits) === JSON.stringify(nextEdits) &&
      JSON.stringify(previous.media) === JSON.stringify(nextMedia)) return
    const event: OutputEvent = {
      id: previous?.id ?? `tool-${slot}:${randomUUID()}`, taskId: this.input.taskId, issueId: this.issueId,
      ts: previous?.ts ?? Date.now(), stream: failed ? 'stderr' : 'stdout',
      kind: 'output', category, text: cleaned, ...(title ? { title } : {}), ...(nextEdits ? { edits: nextEdits } : {}), ...(nextMedia ? { media: nextMedia } : {})
    }
    call[slot] = event
    this.calls.set(callId, call)
    this.onEvent({ type: 'output', event })
  }
}
