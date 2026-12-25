import { CONTEXT_COMPACTED, contextOccupancy } from '@anvil/protocol/task-context'
import type { TaskEvent, TaskEventMedia } from '@anvil/protocol/types'
import { firstLine, isMcpTool, isToolResult, toolUseKind } from './output-steps'

export type ContextPartKey = 'user' | 'reply' | 'thinking' | 'read' | 'shell' | 'edit' | 'tool' | 'image'

export const CONTEXT_PARTS: readonly { key: ContextPartKey; label: string }[] = [
  { key: 'user', label: 'Your messages' },
  { key: 'reply', label: 'Agent replies' },
  { key: 'thinking', label: 'Thinking' },
  { key: 'read', label: 'File reads and searches' },
  { key: 'shell', label: 'Shell output' },
  { key: 'edit', label: 'Edits' },
  { key: 'tool', label: 'MCP and other tools' },
  { key: 'image', label: 'Images' }
]

export interface ContextItem {
  key: ContextPartKey
  label: string
  tokens: number
  eventId?: string
  sequence?: number
}

export interface ContextGrowthPoint {
  tokens: number
  ts: number
  compacted?: boolean
}

export interface ContextAnalysis {
  used: number | null
  size: number | null
  parts: { key: ContextPartKey; label: string; tokens: number }[]
  other: number
  scaled: boolean
  compacted: boolean
  partial: boolean
  largest: ContextItem[]
  growth: ContextGrowthPoint[]
}

const CHARACTERS_PER_TOKEN = 4
const PIXELS_PER_TOKEN = 750
const MAX_IMAGE_TOKENS = 1600
const MAX_GROWTH_POINTS = 160
const USER_PREFIX = /^You(?: \([^)\n]*\))?:\n?/
const MCP_NAME = /^mcp__/

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARACTERS_PER_TOKEN)
}

function imageTokens({ width, height }: TaskEventMedia): number {
  return width && height ? Math.min(MAX_IMAGE_TOKENS, Math.ceil(width * height / PIXELS_PER_TOKEN)) : 0
}

function toolPart(event: TaskEvent): ContextPartKey {
  if (isMcpTool(event) || MCP_NAME.test(event.text)) return 'tool'
  const kind = toolUseKind(event)
  if (kind === 'read' || kind === 'search') return 'read'
  return kind === 'shell' || kind === 'edit' ? kind : 'tool'
}

function toolLabel(event: TaskEvent): string {
  const [name, detail] = event.text.split('\n', 2)
  return event.title?.trim() || [name.trim(), detail?.trim()].filter(Boolean).join(' ')
}

function sampleGrowth(points: ContextGrowthPoint[]): ContextGrowthPoint[] {
  const stride = Math.ceil(points.length / MAX_GROWTH_POINTS)
  if (stride <= 1) return points
  return points.filter((point, index) => index % stride === 0 || index === points.length - 1 || point.compacted || points[index + 1]?.compacted)
}

export function analyzeContext({ events, prompt, complete, contextUsed, contextSize }: {
  events: readonly TaskEvent[]
  prompt: string
  complete: boolean
  contextUsed: number | null | undefined
  contextSize: number | null | undefined
}): ContextAnalysis {
  const { contextUsed: used, contextSize: size } = contextOccupancy(contextUsed, contextSize)
  let items: ContextItem[] = []
  let tools = new Map<string, ContextItem>()
  let lastTool: ContextItem | undefined
  let text: ContextItem | undefined
  let total = 0
  let compacted = false
  const growth: ContextGrowthPoint[] = []

  const add = (item: ContextItem): ContextItem => {
    items.push(item)
    total += item.tokens
    return item
  }
  const extend = (item: ContextItem, tokens: number): void => {
    item.tokens += tokens
    total += tokens
  }

  if (complete && prompt.trim()) add({ key: 'user', label: firstLine(prompt.trim()), tokens: estimateTokens(prompt) })

  for (const event of events) {
    if (event.workerId) continue
    if (event.category === 'system' && event.text === CONTEXT_COMPACTED) {
      growth.push({ tokens: total, ts: event.ts }, { tokens: 0, ts: event.ts, compacted: true })
      items = []
      tools = new Map()
      lastTool = undefined
      text = undefined
      total = 0
      compacted = true
      continue
    }
    const source = { eventId: event.id, sequence: event.sequence }
    const before = total
    if (event.kind === 'delivery') {
      const prefix = USER_PREFIX.exec(event.text)?.[0]
      if (prefix) {
        const message = event.text.slice(prefix.length)
        add({ key: 'user', label: firstLine(message.trim()), tokens: estimateTokens(message), ...source })
        text = undefined
      }
    } else if (event.kind === 'output' && event.category === 'tool_use') {
      const edits = event.edits?.reduce((sum, edit) => sum + estimateTokens(edit.hunks), 0) ?? 0
      lastTool = add({ key: toolPart(event), label: toolLabel(event), tokens: estimateTokens(event.text) + edits, ...source })
      tools.set(event.id.replace(/^tool-use:/, ''), lastTool)
      text = undefined
    } else if (event.kind === 'output' && isToolResult(event)) {
      const owner = tools.get(event.id.replace(/^tool-result:/, '')) ?? lastTool
      if (owner) extend(owner, estimateTokens(event.text))
      else add({ key: 'tool', label: event.title?.trim() || 'Tool result', tokens: estimateTokens(event.text), ...source })
      text = undefined
    } else if (event.kind === 'output' && (event.category === 'message' || event.category === 'thinking')) {
      const key = event.category === 'message' ? 'reply' : 'thinking'
      if (text?.key === key) extend(text, estimateTokens(event.text))
      else text = add({ key, label: firstLine(event.text.trim()) || (key === 'reply' ? 'Agent reply' : 'Thinking'), tokens: estimateTokens(event.text), ...source })
    }
    for (const media of event.media ?? []) {
      const tokens = imageTokens(media)
      if (tokens) add({ key: 'image', label: media.source, tokens, ...source })
    }
    if (total !== before) growth.push({ tokens: total, ts: event.ts })
  }

  const scale = used !== null && total > used ? used / total : 1
  const scaledTokens = (tokens: number): number => scale === 1 ? tokens : Math.floor(tokens * scale)
  const sums = new Map<ContextPartKey, number>()
  for (const item of items) sums.set(item.key, (sums.get(item.key) ?? 0) + item.tokens)
  const parts = used === null ? [] : CONTEXT_PARTS
    .map((part) => ({ ...part, tokens: scaledTokens(sums.get(part.key) ?? 0) }))
    .filter((part) => part.tokens > 0)

  return {
    used, size, parts,
    other: used === null ? 0 : used - parts.reduce((sum, part) => sum + part.tokens, 0),
    scaled: scale !== 1,
    compacted,
    partial: !complete && !compacted,
    largest: items.map((item) => ({ ...item, tokens: scaledTokens(item.tokens) }))
      .filter((item) => item.tokens > 0)
      .sort((first, second) => second.tokens - first.tokens)
      .slice(0, 6),
    growth: sampleGrowth(growth)
  }
}

export function contextPercent(used: number | null, size: number | null): number | null {
  return used !== null && size !== null ? Math.round(used / size * 100) : null
}

export function mergeTaskEvents(saved: readonly TaskEvent[], live: readonly TaskEvent[]): TaskEvent[] {
  if (!live.length) return [...saved]
  const byId = new Map(saved.map((event) => [event.id, event]))
  for (const event of live) byId.set(event.id, { ...event, sequence: event.sequence ?? byId.get(event.id)?.sequence })
  return [...byId.values()].sort((first, second) => (first.sequence ?? Infinity) - (second.sequence ?? Infinity) || 0)
}
