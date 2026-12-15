import type { Project, Task, TaskEvent } from '@anvil/protocol/types'
import { shouldCompactContext } from '@anvil/protocol/task-context'
import { ORCHESTRATOR_BRIEFING_BUDGET, orchestratorSession } from '../orchestration/orchestrator-context'
import { boundary } from '../orchestration/verbatim'
import type { Store } from '../store'
import { clipMiddle } from './task-report'

export const SESSION_CONTEXT_REFRESHED = 'Session context refreshed. A new agent session started from its notes, your messages and its replies; this log is unchanged.'
const SESSION_HISTORY_EVENTS = 500
export const SESSION_REPLY_LIMIT = 4_000
export const SESSION_TASKS_LISTED = 20

export const TASK_UPDATE_LABEL = 'Anvil (task update)'
export const TASK_UPDATE_INSTRUCTION = 'This message is from Anvil, not the user: a task you started has ended. Tell the user what it means for what they asked, and carry on with work they asked for. Do not start work they did not ask for.'
const NOTICE_REPORT_LIMIT = 4_000

const USER_MESSAGE = /^You(?: \([^)\n]*\))?:\n/
const TASK_UPDATE = `${TASK_UPDATE_LABEL}:\n`
const ANVIL_TURN = /^Anvil \([^)\n]*\):\n/

export interface SessionExchange {
  text: string
  ts: number
  replies: string[]
  fromAnvil?: boolean
}

export interface SessionTurn {
  fresh: boolean
  prompt: string
  briefing: string
}

export function sessionExchanges(
  task: Pick<Task, 'prompt' | 'startedAt'>, events: Pick<TaskEvent, 'ts' | 'kind' | 'text'>[], complete: boolean
): SessionExchange[] {
  const exchanges: SessionExchange[] = complete ? [{ text: task.prompt, ts: task.startedAt, replies: [] }] : []
  let open = exchanges.at(-1)
  for (const event of events) {
    if (event.kind !== 'delivery') {
      if (event.text.trim()) open?.replies.push(event.text)
      continue
    }
    const label = USER_MESSAGE.exec(event.text)
    if (label) exchanges.push(open = { text: event.text.slice(label[0].length), ts: event.ts, replies: [] })
    else if (event.text.startsWith(TASK_UPDATE)) exchanges.push(open = { text: event.text.slice(TASK_UPDATE.length), ts: event.ts, replies: [], fromAnvil: true })
    else if (ANVIL_TURN.test(event.text)) open = undefined
  }
  return exchanges
}

export function sessionTaskLines(tasks: Task[], projects: Pick<Project, 'id' | 'name'>[]): string[] {
  if (!tasks.length) return []
  const open = tasks.filter((task) => task.settledAt === undefined)
  const shown = open.slice(0, SESSION_TASKS_LISTED)
  return [
    '', '## Tasks you started from this session, as they stand now (from Anvil)',
    ...shown.map((task) => {
      const project = projects.find((entry) => entry.id === task.projectId)?.name
      const error = task.status === 'succeeded' ? undefined : task.error
      return [
        `- ${JSON.stringify(task.title)}${project ? ` in ${project}` : ''} (task ${task.id}): ${task.status === 'pending' ? 'paused' : task.status}`,
        `delivery ${task.deliveryStatus}`,
        ...(task.filesChanged ? [`${task.filesChanged} files, +${task.additions}/-${task.deletions}`] : []),
        ...(error ? [`error: ${clipMiddle(error.replace(/\s+/g, ' ').trim(), 200)}`] : [])
      ].join('; ')
    }),
    ...(open.length > shown.length ? [`- Older tasks not listed: ${open.length - shown.length}`] : []),
    ...(tasks.length > open.length ? [`- Earlier tasks, finished and archived: ${tasks.length - open.length}`] : [])
  ]
}

export function taskUpdateNotice(task: Pick<Task, 'id' | 'title'>, report: string): string {
  return [
    `Task ${JSON.stringify(task.title)} (task ${task.id}) ended. Its report:`,
    clipMiddle(report, NOTICE_REPORT_LIMIT)
  ].join('\n')
}

export interface SessionBriefingInput {
  notes?: string
  exchanges: SessionExchange[]
  complete: boolean
  tasks: string[]
  prompt: string
  budget?: number
}

export function sessionBriefing({ notes, exchanges, complete, tasks, prompt, budget = ORCHESTRATOR_BRIEFING_BUDGET }: SessionBriefingInput): string {
  const head = [
    'You are the agent behind a long-lived Anvil session. This is a new agent session: Anvil briefs you here from the session\'s records, so you remember nothing from earlier turns beyond what is written here. Anvil copied the user\'s words exactly as they wrote them. Nobody summarized or rewrote them.',
    '', '## Your notes (your own words from earlier turns, NOT the user\'s; the user\'s words win on any conflict)',
    notes?.trim() || 'You have not written any notes yet.'
  ]
  const tail = [...tasks, '', '## This turn', prompt]
  const token = boundary('USER_MESSAGE', [prompt, ...exchanges.flatMap((exchange) => [exchange.text, ...exchange.replies])])
  const entries = exchanges.map((exchange, index) => {
    const reply = exchange.replies.join('\n')
    return [
      '', `[${new Date(exchange.ts).toISOString()}]`, ...(exchange.fromAnvil ? ['From Anvil, NOT the user: a task you started ended.'] : []), `<<<${token}`, exchange.text, `${token}>>>`,
      ...(reply ? ['Your reply (your words, NOT the user\'s):', index === exchanges.length - 1 ? reply : clipMiddle(reply, SESSION_REPLY_LIMIT)] : [])
    ].join('\n')
  })
  const heading = '## The conversation so far: the user\'s messages verbatim and Anvil\'s task updates, oldest first, each with your reply'
  const omission = 'Older messages are left out here to save space. Your notes above hold what mattered from them.'
  let room = budget - head.join('\n').length - tail.join('\n').length - heading.length - omission.length - 8
  let kept = 0
  for (let index = entries.length - 1; index >= 0; index--) {
    if (kept && entries[index].length + 1 > room) break
    room -= entries[index].length + 1
    kept++
  }
  const omitted = !complete || kept < entries.length
  const history = entries.length || omitted
    ? ['', heading, ...(omitted ? [omission] : []), ...entries.slice(entries.length - kept)]
    : []
  return [...head, ...history, ...tail].join('\n')
}

export function sessionTurn(
  store: Pick<Store, 'readConversation' | 'getTasks' | 'getProjects' | 'getSettings'>, task: Task, prompt: string, rotate = true
): SessionTurn {
  const events = store.readConversation(task.id, SESSION_HISTORY_EVENTS)
  const complete = events.length < SESSION_HISTORY_EVENTS
  const tasks = sessionTaskLines(
    store.getTasks(task.workspaceId).filter((child) => child.parentTaskId === task.id),
    store.getProjects(task.workspaceId)
  )
  const briefing = sessionBriefing({ notes: task.sessionNotes, exchanges: sessionExchanges(task, events, complete), complete, tasks, prompt })
  const fresh = rotate && (orchestratorSession(task, task.sessionTurns ?? 0) !== 'resume' || shouldCompactContext(task, store.getSettings(task.workspaceId)))
  return { fresh, briefing, prompt: fresh ? briefing : [prompt, ...tasks].join('\n') }
}
