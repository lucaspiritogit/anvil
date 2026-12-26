import { factoryMessage } from '@anvil/protocol/factories'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { isToolResult, USER_TURN } from './output-steps'

const taskReference = /(?:\btask(?:[ _-]?id)?[: #]+)?`?([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})`?/gi

function isPayload(text: string) {
  if (!text.startsWith('{') && !text.startsWith('[')) return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

export interface ReplyMarks {
  questionIds: string[]
  taskIds: string[]
}

export function sessionReplyMarks(events: readonly TaskEvent[], session: Pick<Task, 'id' | 'sessionQuestions'>, tasks: readonly Pick<Task, 'id' | 'parentTaskId' | 'title'>[], history: { hasOlder: boolean; hasNewer: boolean }) {
  const marks = new Map<string, ReplyMarks>()
  const children = new Set(tasks.filter((task) => task.parentTaskId === session.id).map((task) => task.id))
  const questions = (session.sessionQuestions ?? []).filter((question) =>
    !(history.hasOlder && question.askedAt < (events[0]?.ts ?? 0)) && !(history.hasNewer && question.askedAt > (events.at(-1)?.ts ?? 0)))
  const replies = new Set(sessionConversation(events, session.id, tasks).filter((event) => event.kind === 'output').map((event) => event.id))
  let taskIds = new Set<string>()
  let asked = 0
  let reply: string | undefined
  const close = (until: number): void => {
    if (!reply) return
    const from = asked
    while (asked < questions.length && questions[asked].askedAt <= until) asked++
    const questionIds = questions.slice(from, asked).map((question) => question.id)
    if (questionIds.length || taskIds.size) marks.set(reply, { questionIds, taskIds: [...taskIds] })
    taskIds = new Set()
    reply = undefined
  }
  for (const event of events) {
    if (event.workerId) continue
    if (replies.has(event.id)) reply = event.id
    if (event.kind !== 'delivery') continue
    close(event.ts)
    if (!event.text.startsWith('Anvil (task update):\n')) continue
    for (const [, id] of event.text.matchAll(/\(task ([\w-]+)\) ended\. Its report:/g)) if (children.has(id)) taskIds.add(id)
  }
  close(Infinity)
  return marks
}

export function sessionConversation(events: readonly TaskEvent[], sessionId: string, tasks: readonly Pick<Task, 'id' | 'parentTaskId' | 'title'>[]) {
  const titles = new Map(tasks.filter(task => task.parentTaskId === sessionId).map(task => [task.id, task.title]))
  const messages: TaskEvent[] = []
  for (const event of events) {
    if (event.workerId) continue
    if (event.kind === 'delivery') {
      const prefix = USER_TURN.exec(event.text)
      if (prefix) {
        const sourceTaskId = /^You \(from task ([\w-]+)\)/.exec(prefix[0])?.[1]
        messages.push({
          ...event, text: event.text.slice(prefix[0].length), category: 'message',
          ...(sourceTaskId && titles.has(sourceTaskId) ? { sourceTaskId } : {})
        })
      }
      continue
    }
    if (event.kind !== 'output' || event.category !== 'message' || event.stream !== 'stdout' || isToolResult(event)) continue
    const reply = factoryMessage(event.text).trim()
    if ((!reply && !event.media?.length) || isPayload(reply)) continue
    const text = reply.replace(taskReference, (reference, id: string) => {
      const title = titles.get(id.toLowerCase())
      if (title) return '“' + title + '”'
      return /^task/i.test(reference) ? 'the task' : reference
    })
    messages.push(text === event.text ? event : { ...event, text })
  }
  return messages
}
