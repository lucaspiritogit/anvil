import { readFileSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { TASK_MEDIA_LIMITS, type TaskEvent as OutputTaskEvent, type TaskEventMedia } from '@anvil/protocol/types'
import type { TaskInput } from './agent-executor'

const IMAGE_REFERENCE = /\]\(\s*<?([^)>\s]+\.(?:png|jpe?g|webp)(?:[?#][^)>\s]*)?)>?(?:\s+"[^"]*")?\s*\)/gi
const MAX_IMAGES_PER_MESSAGE = 12

export function messageImagePaths(text: string, cwd: string): string[] {
  const paths: string[] = []
  for (const match of text.matchAll(IMAGE_REFERENCE)) {
    let target = match[1].replace(/[?#].*$/, '')
    if (/^file:\/\//i.test(target)) {
      target = target.slice('file://'.length).replace(/^localhost\//i, '/')
      if (/^\/[A-Za-z]:[\\/]/.test(target)) target = target.slice(1)
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[A-Za-z]:[\\/]/.test(target)) continue
    try {
      target = decodeURIComponent(target)
    } catch {}
    const path = resolve(cwd, target)
    if (!paths.includes(path)) paths.push(path)
    if (paths.length >= MAX_IMAGES_PER_MESSAGE) break
  }
  return paths
}

export class MessageImages {
  private readonly saved = new Map<string, Map<string, TaskEventMedia | null>>()

  constructor(private readonly cwd: string, private readonly save: NonNullable<TaskInput['saveMedia']>) {}

  attach(event: OutputTaskEvent): OutputTaskEvent {
    if (event.category !== 'message' || !event.text.includes('](')) return event
    const paths = messageImagePaths(event.text, this.cwd)
    if (!paths.length) return event
    let stored = this.saved.get(event.id)
    if (!stored) this.saved.set(event.id, stored = new Map())
    const media: TaskEventMedia[] = [...event.media ?? []]
    for (const path of paths) {
      let reference = stored.get(path)
      if (reference === undefined) {
        reference = this.load(event.id, path)
        stored.set(path, reference)
      }
      if (reference && !media.some((existing) => existing.id === reference.id)) media.push(reference)
    }
    return media.length ? { ...event, media } : event
  }

  private load(eventId: string, path: string): TaskEventMedia | null {
    try {
      const stat = statSync(path)
      if (!stat.isFile() || !stat.size || stat.size > TASK_MEDIA_LIMITS.perImageBytes) return null
      return this.save({ eventId, source: basename(path), bytes: new Uint8Array(readFileSync(path)) })
    } catch {
      return null
    }
  }
}
