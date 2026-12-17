import { factoryMessage } from '@anvil/protocol/factories'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { isToolResult } from './output-steps'

const userTurn = /^You(?: \([^)\n]*\))?:\n/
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

export function sessionConversation(events: readonly TaskEvent[], sessionId: string, tasks: readonly Pick<Task, 'id' | 'parentTaskId' | 'title'>[]) {
  const titles = new Map(tasks.filter(task => task.parentTaskId === sessionId).map(task => [task.id, task.title]))
  const messages: TaskEvent[] = []
  for (const event of events) {
    if (event.workerId) continue
    if (event.kind === 'delivery') {
      const prefix = userTurn.exec(event.text)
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
