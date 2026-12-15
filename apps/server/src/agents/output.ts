import type {
  AgentDefinition,
  TaskEventCategory,
  TaskUsage,
  StreamName
} from '@anvil/protocol/types'

type JsonObject = Record<string, unknown>

/** One rendered line of agent output, already classified for the task log. */
export interface ParsedAgentPart {
  text: string
  category: TaskEventCategory
  stream: StreamName
}

export interface ParsedAgentLine {
  parts: ParsedAgentPart[]
  usage?: Partial<TaskUsage>
  usageMode?: 'add' | 'set'
  /** Agent session this line belongs to, when the protocol reports one. */
  sessionId?: string
}

const NOTHING: ParsedAgentLine = { parts: [] }

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function part(
  text: string | undefined,
  category: TaskEventCategory,
  stream: StreamName = 'stdout'
): ParsedAgentPart[] {
  return text ? [{ text, category, stream }] : []
}

function line(
  text: string | undefined,
  category: TaskEventCategory,
  stream: StreamName = 'stdout'
): ParsedAgentLine {
  return { parts: part(text, category, stream) }
}

/** Compact preview of a tool's arguments, so a tool_use line says what it did. */
function toolSummary(name: string | undefined, input: unknown): string | undefined {
  if (!name) return undefined
  const args = object(input)
  const detail =
    string(args?.command) ??
    string(args?.file_path) ??
    string(args?.path) ??
    string(args?.pattern) ??
    string(args?.query) ??
    string(args?.description)
  if (!detail) return name
  const flat = detail.replace(/\s+/g, ' ').trim()
  return `${name} · ${flat.length > 160 ? `${flat.slice(0, 159)}…` : flat}`
}

function parseCodex(event: JsonObject): ParsedAgentLine {
  if (event.type === 'item.completed') {
    const item = object(event.item)
    const itemType = item?.type
    if (itemType === 'agent_message') return line(string(item?.text), 'message')
    if (itemType === 'reasoning') {
      return line(string(item?.text) ?? string(item?.summary), 'thinking')
    }
    if (itemType === 'command_execution') {
      return {
        parts: [
          ...part(string(item?.command), 'tool_use'),
          ...part(string(item?.aggregated_output), 'tool_result')
        ]
      }
    }
    if (itemType === 'file_change') {
      return line(toolSummary('file_change', item), 'tool_use')
    }
    if (itemType === 'mcp_tool_call') {
      return line(toolSummary(string(item?.tool) ?? 'mcp_tool_call', item?.arguments), 'tool_use')
    }
    if (itemType === 'error') return line(string(item?.message), 'error', 'stderr')
  }
  if (event.type !== 'turn.completed') return NOTHING

  const usage = object(event.usage)
  const inputTokens = number(usage?.input_tokens)
  const outputTokens = number(usage?.output_tokens)
  const cachedTokens = number(usage?.cached_input_tokens)
  return {
    parts: [],
    usageMode: 'set',
    usage: {
      inputTokens,
      outputTokens,
      cachedTokens,
      totalTokens: number(usage?.total_tokens) || inputTokens + outputTokens,
      costUsd: null
    }
  }
}

const SESSION_KEYS = ['sessionID', 'session_id', 'sessionId']

/**
 * Pulls the agent's session id out of an event, wherever the protocol puts it.
 * `session_id` at the top level), so this walks a couple of levels rather than
 * encoding one shape per protocol.
 */
function findSessionId(value: unknown, depth = 0): string | undefined {
  const node = object(value)
  if (!node || depth > 3) return undefined
  for (const key of SESSION_KEYS) {
    const found = string(node[key])
    if (found) return found
  }
  for (const nested of Object.values(node)) {
    const found = findSessionId(nested, depth + 1)
    if (found) return found
  }
  return undefined
}

export function parseAgentLine(
  protocol: NonNullable<AgentDefinition['outputProtocol']>,
  rawLine: string
): ParsedAgentLine {
  let event: JsonObject
  try {
    const value = object(JSON.parse(rawLine))
    if (!value) return line(rawLine, 'message')
    event = value
  } catch {
    // Not JSON: an agent writing plain text through its JSON stream.
    return line(rawLine, 'message')
  }

  const parsed = parseCodex(event)

  const sessionId = findSessionId(event)
  return sessionId ? { ...parsed, sessionId } : parsed
}
