import { createHash } from 'node:crypto'
import { MAX_CREW_SUMMARY_LENGTH, type CrewAssignment, type CrewMessage, type CrewRole } from '@anvil/protocol/crews'

/** Only line endings are normalized; every other character must match the user's text exactly. */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

export class QuoteError extends Error {}

export const COMMIT_THEN_REPORT = 'Commit your work, then call anvil_report.'
export const LEAVE_UNCOMMITTED_THEN_REPORT = 'Leave your work uncommitted, then call anvil_report.'

/**
 * Accepts quotes only when each is an exact substring of the user's own words,
 * so an orchestrator can point at what the user said but never paraphrase it.
 */
export function validateQuotes(quotes: unknown, sources: string[]): string[] {
  if (quotes === undefined) return []
  if (!Array.isArray(quotes)) throw new QuoteError('Quotes must be an array of strings')
  const haystacks = sources.map(normalizeLineEndings)
  const accepted: string[] = []
  for (const quote of quotes) {
    if (typeof quote !== 'string') throw new QuoteError('Each quote must be a string')
    const normalized = normalizeLineEndings(quote).trim()
    if (!normalized) throw new QuoteError('Quotes cannot be empty')
    if (!haystacks.some((source) => source.includes(normalized))) {
      throw new QuoteError(`Not an exact quote of the user's words: "${normalized.length > 120 ? `${normalized.slice(0, 117)}...` : normalized}". Copy the text exactly or leave it out.`)
    }
    if (!accepted.includes(normalized)) accepted.push(normalized)
  }
  return accepted
}

export function validateSummary(summary: unknown): string | undefined {
  if (summary === undefined || summary === null) return undefined
  if (typeof summary !== 'string') throw new QuoteError('The summary must be a string')
  const trimmed = summary.trim()
  if (!trimmed) return undefined
  if (trimmed.length > MAX_CREW_SUMMARY_LENGTH) throw new QuoteError(`Keep the summary under ${MAX_CREW_SUMMARY_LENGTH} characters`)
  return trimmed
}

export function validateAssignment(input: { quotes?: unknown; summary?: unknown; scope?: unknown }, sources: string[]): CrewAssignment {
  const scope = input.scope
  if (scope !== undefined && (!Array.isArray(scope) || scope.some((path) => typeof path !== 'string' || !path.trim()))) {
    throw new QuoteError('Scope must be a list of repository paths')
  }
  const summary = validateSummary(input.summary)
  return {
    quotes: validateQuotes(input.quotes, sources),
    ...(summary ? { summary } : {}),
    ...(scope?.length ? { scope: (scope as string[]).map((path) => path.trim()) } : {})
  }
}

/** A boundary that cannot occur inside the text it wraps, so user words can never close their own block. */
function boundary(name: string, texts: string[]): string {
  const digest = createHash('sha256').update(texts.join('\u0000')).digest('hex')
  for (let length = 8; length <= digest.length; length += 4) {
    const token = `${name}_${digest.slice(0, length)}`
    if (texts.every((text) => !text.includes(token))) return token
  }
  return `${name}_${digest}`
}

export interface WorkerPromptInput {
  userRequest: string
  followups: Pick<CrewMessage, 'text' | 'createdAt'>[]
  role: CrewRole
  label: string
  assignment: CrewAssignment
  skill: string
  /** Facts Anvil adds, such as commits and commands; never the user's or the orchestrator's words. */
  anvilContext?: string[]
  /** Replies the orchestrator already gave the user, oldest first. */
  answers?: string[]
}

/**
 * Builds a worker's prompt on the server. The user's request and follow-ups are
 * copied byte for byte; everything the orchestrator adds is labelled as its own.
 */
export function crewWorkerPrompt({ userRequest, followups, role, label, assignment, skill, anvilContext, answers }: WorkerPromptInput): string {
  const requestToken = boundary('USER_REQUEST', [userRequest])
  const sections = [
    'You are one agent in an Anvil crew. Anvil copied the user\'s words below exactly as they wrote them. Nobody summarized or rewrote them.',
    '',
    `<<<${requestToken}`,
    userRequest,
    `${requestToken}>>>`
  ]
  if (followups.length) {
    const followupToken = boundary('USER_FOLLOWUPS', followups.map((message) => message.text))
    sections.push('', 'Later messages from the user, verbatim and oldest first:', `<<<${followupToken}`)
    for (const message of followups) sections.push(`[${new Date(message.createdAt).toISOString()}]`, message.text, '')
    sections.push(`${followupToken}>>>`)
  }
  if (answers?.length) {
    sections.push('', 'What the orchestrator already replied to the user, oldest first (the orchestrator\'s words, NOT the user\'s; the user\'s words above win on any conflict):')
    for (const answer of answers) sections.push('---', answer)
    sections.push('---')
  }
  sections.push('', '## Your assignment (from Anvil)', `Role: ${role}`, `Seat: ${label}`)
  if (assignment.scope?.length) sections.push(`Scope: ${assignment.scope.join(', ')}`)
  for (const line of anvilContext ?? []) sections.push(line)
  if (assignment.quotes.length) {
    sections.push('Focus on these exact parts of the user\'s words:')
    for (const quote of assignment.quotes) sections.push(`> ${quote.replace(/\n/g, '\n> ')}`)
  }
  if (assignment.summary) {
    sections.push('', 'Orchestrator summary (the orchestrator\'s words, NOT the user\'s; the user\'s words above win on any conflict):', assignment.summary)
  }
  sections.push('', skill)
  return sections.join('\n')
}

/** The prompt that resumes a worker when the user routes a new message to it. */
export function crewFollowupPrompt(message: Pick<CrewMessage, 'text' | 'createdAt'>): string {
  const token = boundary('USER_MESSAGE', [message.text])
  return [
    'The user sent a new message. Anvil copied it exactly as written:',
    `<<<${token}`,
    message.text,
    `${token}>>>`,
    '',
    'Act on this message. If your earlier work was already finished, do only what the message asks: do not redo or extend that work, and change no code the message does not ask you to change. Call anvil_report when you finish.'
  ].join('\n')
}

export interface RoutePromptInput {
  /** Given on the orchestrator's first turn only; later turns resume a session that already holds it. */
  opening?: { userRequest: string; earlier: Pick<CrewMessage, 'text' | 'createdAt'>[]; skill: string }
  message: Pick<CrewMessage, 'text' | 'createdAt'>
  /** The crew's current state, written by Anvil. */
  state: string[]
}

/** The prompt that hands a user message to the orchestrator, which chooses who handles it. */
export function crewRoutePrompt({ opening, message, state }: RoutePromptInput): string {
  const token = boundary('USER_MESSAGE', [message.text])
  const sections: string[] = []
  if (opening) {
    const requestToken = boundary('USER_REQUEST', [opening.userRequest])
    sections.push(
      'You are the orchestrator of an Anvil crew. Anvil copied the user\'s words below exactly as they wrote them. Nobody summarized or rewrote them.',
      '', 'The request the crew is working on:', `<<<${requestToken}`, opening.userRequest, `${requestToken}>>>`
    )
    if (opening.earlier.length) {
      const earlierToken = boundary('USER_FOLLOWUPS', opening.earlier.map((entry) => entry.text))
      sections.push('', 'Earlier messages from the user, verbatim and oldest first:', `<<<${earlierToken}`)
      for (const entry of opening.earlier) sections.push(`[${new Date(entry.createdAt).toISOString()}]`, entry.text, '')
      sections.push(`${earlierToken}>>>`)
    }
    sections.push('')
  }
  sections.push(
    opening ? 'The user just sent this message to the crew:' : 'The user sent another message to the crew. Anvil copied it exactly as written:',
    `<<<${token}`, message.text, `${token}>>>`,
    '', '## The crew right now (from Anvil)', ...state
  )
  sections.push('', opening ? opening.skill : 'Route this message with anvil_route, as your role describes, then end your turn.')
  return sections.join('\n')
}

/** The prompt that gives the orchestrator the user's first request when the user picked the pattern themselves. */
export function crewOpeningPrompt({ userRequest, state, skill }: { userRequest: string; state: string[]; skill: string }): string {
  const token = boundary('USER_REQUEST', [userRequest])
  return [
    'You are the orchestrator of an Anvil crew. The user just sent the request below. Anvil copied it exactly as they wrote it. Nobody summarized or rewrote it.',
    '', `<<<${token}`, userRequest, `${token}>>>`,
    '', '## The crew right now (from Anvil)', ...state,
    '', skill
  ].join('\n')
}
