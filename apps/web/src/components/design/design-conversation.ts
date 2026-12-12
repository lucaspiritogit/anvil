import type { DesignSelection } from '@anvil/protocol/design'
import type { Task, TaskEvent } from '@anvil/protocol/types'

const SELECTION_PREAMBLE = 'Selected on the canvas (call design_selection for the HTML):'
const REFERENCE_PREAMBLE = 'Reference images (call design_reference to see each):'
const FRAME_PREAMBLE = 'Target frame on the canvas:'
const KIND_PREAMBLE = 'Deliverable: '
const USER_EVENT = /^You(?: \([^)]*\))?:\n/
const FRAME_LINE = /^- Frame .*\(([^()\s]+)\)(?=:|$)/

export type DesignKind = 'interface' | 'logo' | 'illustration'

export const DESIGN_KINDS: Array<{ id: DesignKind; label: string; placeholder: string; brief: string | null }> = [
  { id: 'interface', label: 'Interface', placeholder: 'Describe a screen or page to design…', brief: null },
  { id: 'logo', label: 'Logo', placeholder: 'Describe the mark: name, mood, shapes to try…', brief: 'a logo. Draw it as inline SVG in its own square frame and place a few distinct marks side by side to compare.' },
  { id: 'illustration', label: 'Illustration', placeholder: 'Describe the scene and the style…', brief: 'an illustration. Draw it as inline SVG in its own frame.' }
]

export function withSelection(message: string, selection: DesignSelection[]): string {
  if (!selection.length) return message
  const lines = selection.map((entry) => `- Frame ${entry.frameName} (${entry.frameId}): \`${entry.selector}\`${entry.text ? ` "${entry.text.slice(0, 60)}"` : ''}`)
  return [SELECTION_PREAMBLE, ...lines, '', message || 'Improve the selected elements.'].join('\n')
}

export function withReferences(message: string, files: string[]): string {
  return files.length ? [REFERENCE_PREAMBLE, ...files.map((file) => `- ${file}`), '', message || 'Use these references.'].join('\n') : message
}

export function withFrame(message: string, frame: { id: string; name: string } | null): string {
  return frame ? [FRAME_PREAMBLE, `- Frame ${frame.name} (${frame.id})`, '', message || 'Improve this frame.'].join('\n') : message
}

export function withKind(message: string, kind: DesignKind): string {
  const brief = DESIGN_KINDS.find((entry) => entry.id === kind)?.brief
  return brief ? `${KIND_PREAMBLE}${brief}\n\n${message}` : message
}

interface Context { text: string; selected: number; references: number; frames: string[]; kind: DesignKind | null }

function withoutContext(message: string): Context {
  const context: Context = { text: message, selected: 0, references: 0, frames: [], kind: null }
  if (context.text.startsWith(KIND_PREAMBLE)) {
    const end = context.text.indexOf('\n\n')
    const brief = (end < 0 ? context.text : context.text.slice(0, end)).slice(KIND_PREAMBLE.length)
    context.kind = DESIGN_KINDS.find((entry) => entry.brief === brief)?.id ?? null
    context.text = end < 0 ? '' : context.text.slice(end + 2)
  }
  for (const preamble of [REFERENCE_PREAMBLE, FRAME_PREAMBLE, SELECTION_PREAMBLE]) {
    if (!context.text.startsWith(preamble)) continue
    const end = context.text.indexOf('\n\n')
    const lines = (end < 0 ? context.text : context.text.slice(0, end)).split('\n').slice(1)
    if (preamble === REFERENCE_PREAMBLE) context.references = lines.length
    else {
      if (preamble === SELECTION_PREAMBLE) context.selected = lines.length
      for (const line of lines) {
        const frameId = FRAME_LINE.exec(line)?.[1]
        if (frameId && !context.frames.includes(frameId)) context.frames.push(frameId)
      }
    }
    context.text = end < 0 ? '' : context.text.slice(end + 2)
  }
  return context
}

export function promptFrames(message: string): string[] {
  return withoutContext(message).frames
}

export type Entry =
  | ({ kind: 'user'; id: string; queued?: boolean } & Omit<Context, 'kind'> & { deliverable: DesignKind | null })
  | { kind: 'agent'; id: string; texts: string[]; frames: string[] }
  | { kind: 'error'; id: string; text: string; frames: string[] }

function userEntry(id: string, message: string, queued?: boolean): Entry {
  const { kind, ...context } = withoutContext(message)
  return { kind: 'user', id, deliverable: kind, ...context, ...(queued ? { queued } : {}) }
}

export function conversation(task: Task, events: TaskEvent[] | undefined): Entry[] {
  const entries: Entry[] = [userEntry('prompt', task.prompt)]
  let frames = entries[0]!.frames
  for (const event of events ?? []) {
    const last = entries.at(-1)!
    if (event.category === 'message' && event.text.trim()) {
      if (last.kind === 'agent') entries[entries.length - 1] = { ...last, texts: [...last.texts, event.text] }
      else entries.push({ kind: 'agent', id: event.id, texts: [event.text], frames })
    } else if (event.category === 'system' && USER_EVENT.test(event.text)) {
      const entry = userEntry(event.id, event.text.replace(USER_EVENT, ''))
      frames = entry.frames
      entries.push(entry)
    } else if (event.category === 'error' && event.kind === 'delivery') {
      entries.push({ kind: 'error', id: event.id, text: event.text, frames })
    }
  }
  for (const queued of task.promptQueue ?? []) entries.push(userEntry(queued.id, queued.message, true))
  return entries
}
