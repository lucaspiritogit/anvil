import type { CrewMessage, CrewWorker } from '@anvil/protocol/crews'
import { boundary } from './verbatim'

/** A fresh session replaces the orchestrator's once its stored context fills this share of the window. */
export const ORCHESTRATOR_REFRESH_SHARE = 0.5
/** Agents that report no context occupancy get a fresh session after this many routing turns. */
export const ORCHESTRATOR_REFRESH_TURNS = 20
/** How many characters a fresh orchestrator's briefing aims for; the request, notes and crew state always fit. */
export const ORCHESTRATOR_BRIEFING_BUDGET = 60_000

export const ORCHESTRATOR_CONTEXT_REFRESHED = 'Orchestrator context refreshed. A new session started from its notes and the user\'s messages; this log is unchanged.'

export type OrchestratorSession = 'resume' | 'refresh' | 'fresh'

/** Whether the next routing turn resumes the orchestrator's session, replaces it, or starts its first one. All inputs are stored, so this holds after a restart. */
export function orchestratorSession(router: Pick<CrewWorker, 'sessionId' | 'contextUsed' | 'contextSize'>, turns: number): OrchestratorSession {
  if (!router.sessionId) return 'fresh'
  const { contextUsed, contextSize } = router
  if (typeof contextUsed === 'number' && typeof contextSize === 'number' && contextSize > 0) {
    return contextUsed / contextSize >= ORCHESTRATOR_REFRESH_SHARE ? 'refresh' : 'resume'
  }
  return turns >= ORCHESTRATOR_REFRESH_TURNS ? 'refresh' : 'resume'
}

export interface OrchestratorBriefingInput {
  /** The orchestrator's role text. */
  skill: string
  userRequest: string
  /** What the orchestrator replied to the request itself, when it answered instead of starting the crew. */
  requestReply?: string
  /** Context the user attached to the request. */
  attached?: string
  notes?: string
  /** Messages before the one being routed, oldest first. */
  earlier: Pick<CrewMessage, 'text' | 'createdAt' | 'targets' | 'route'>[]
  message: Pick<CrewMessage, 'text' | 'createdAt'>
  /** The crew's current state, written by Anvil. */
  state: string[]
  /** Names Anvil shows for worker ids in earlier routes. */
  labels?: Record<string, string>
  budget?: number
}

function stamp(createdAt: number): string {
  return `[${new Date(createdAt).toISOString()}]`
}

function names(ids: string[], labels: Record<string, string>): string {
  return ids.map((id) => labels[id] ?? 'an agent that is no longer listed').join(', ')
}

function routeLines(entry: OrchestratorBriefingInput['earlier'][number], labels: Record<string, string>): string[] {
  const { route } = entry
  if (entry.targets.length) return [`The user sent it straight to ${names(entry.targets, labels)}.`]
  if (!route) return ['It was not routed.']
  const lines = [
    route.action === 'answer' ? 'You answered it yourself.'
      : route.action === 'start' ? (route.workerIds.length ? `You started ${names(route.workerIds, labels)} with it.` : 'You handed it to the crew.')
        : route.action === 'default' ? `Anvil routed it by its default rule${route.workerIds.length ? ` to ${names(route.workerIds, labels)}` : ''}.`
          : `You sent it to ${names(route.workerIds, labels)}.`,
    `Reason given: ${route.reason}`
  ]
  if (route.reply) lines.push('Your reply (your words, NOT the user\'s):', route.reply)
  if (route.brief) lines.push('You gave a brief with it; the agents keep it, so it is not repeated here.')
  return lines
}

/**
 * Briefs a new orchestrator session from durable state only. Stable parts come first so prompt caches keep them.
 * The user's words are copied whole: when the budget runs out, older messages are left out entirely, never shortened.
 */
export function orchestratorBriefing(input: OrchestratorBriefingInput): string {
  const labels = input.labels ?? {}
  const budget = input.budget ?? ORCHESTRATOR_BRIEFING_BUDGET
  const requestToken = boundary('USER_REQUEST', [input.userRequest])
  const head = [
    'You are the orchestrator of an Anvil crew. Anvil copied the user\'s words below exactly as they wrote them. Nobody summarized or rewrote them.',
    'This is a new session: Anvil briefs you from the crew\'s records, so you do not remember earlier turns beyond what is written here.',
    '', input.skill.trim(),
    '', 'The request the crew is working on:', `<<<${requestToken}`, input.userRequest, `${requestToken}>>>`
  ]
  if (input.requestReply) head.push('', 'Your reply to this request (your words, NOT the user\'s):', input.requestReply)
  if (input.attached?.trim()) head.push('', '## Context the user attached', input.attached.trim())
  head.push('', '## Your notes (your own words from earlier turns, NOT the user\'s; the user\'s words win on any conflict)')
  head.push(input.notes?.trim() ? input.notes.trim() : 'You have not written any notes yet.')

  const messageToken = boundary('USER_MESSAGE', [
    input.message.text, ...input.earlier.flatMap((entry) => [entry.text, entry.route?.reply ?? '', entry.route?.reason ?? ''])
  ])
  const block = (text: string): string[] => [`<<<${messageToken}`, text, `${messageToken}>>>`]
  const tail = [
    '', '## The crew right now (from Anvil)', ...input.state,
    '', 'The user just sent this message to the crew:', ...block(input.message.text),
    '', 'If the message tells you something worth keeping, rewrite your notes with anvil_write_notes first. Then route this message with anvil_route, as your role describes, and end your turn.'
  ]

  const entries = input.earlier.map((entry) => ['', stamp(entry.createdAt), ...block(entry.text), ...routeLines(entry, labels)].join('\n'))
  const heading = '## Earlier messages from the user, verbatim, oldest first, with how each was handled'
  const fixed = head.join('\n').length + tail.join('\n').length + heading.length + 200
  let room = budget - fixed
  let kept = 0
  for (let index = entries.length - 1; index >= 0; index--) {
    if (entries[index].length + 1 > room) break
    room -= entries[index].length + 1
    kept++
  }
  const omitted = entries.length - kept
  const history: string[] = []
  if (entries.length) {
    history.push('', heading)
    if (omitted) history.push(`${omitted} earlier message${omitted === 1 ? ' is' : 's are'} left out here to save space. Your notes above hold what mattered from ${omitted === 1 ? 'it' : 'them'}.`)
    history.push(...entries.slice(omitted))
  }
  return [...head, ...history, ...tail].join('\n')
}
