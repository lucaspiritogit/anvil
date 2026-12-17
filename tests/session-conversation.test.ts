import { expect, test } from 'vitest'
import type { TaskEvent } from '@anvil/protocol/types'
import { sessionConversation } from '../apps/web/src/components/session-conversation'

const id = 'f32ffea3-2a63-4aeb-90c0-e5d9af8e8730'
const tasks = [{ id, parentTaskId: 'session', title: 'Fix authentication' }]
const event = (text: string, patch: Partial<TaskEvent> = {}): TaskEvent => ({
  id: 'reply', ts: 1, taskId: 'session', stream: 'stdout', category: 'message', kind: 'output', text, ...patch
})
const delivery = (text: string) => event(text, { stream: 'system', category: 'system', kind: 'delivery' })

test('focus presents only the user and assistant in delivery order, without altering raw events', () => {
  const events = [
    delivery('You:\nCan you check?'),
    event('Checking now.'),
    event('Thinking', { category: 'thinking' }),
    event('anvil_start_task', { category: 'tool_use' }),
    event('{"ok":true}', { category: 'tool_result' }),
    event('Tool failed', { id: 'tool-result:call' }),
    event('Error', { category: 'error' }),
    event('Internal', { stream: 'system' }),
    event('Worker report', { workerId: 'worker' }),
    event('{"task":{"id":"123"}}'),
    delivery('Anvil (task update):\nTask finished'),
    delivery('You (steered):\nAdd tests.'),
    delivery('You (from queue):\nAnd check CI.'),
    event('**Done**\nANVIL_ROUTE 1')
  ]
  const messages = sessionConversation(events, 'session', tasks)
  expect(messages.map(message => message.text)).toEqual(['Can you check?', 'Checking now.', 'Add tests.', 'And check CI.', '**Done**'])
  expect(messages.every(message => message.category === 'message')).toBe(true)
  expect(events[0].text).toBe('You:\nCan you check?')
  expect(events.at(-1)?.text).toBe('**Done**\nANVIL_ROUTE 1')
})

test('focus keeps user content verbatim and replaces assistant task references with readable titles', () => {
  const userText = 'Explain this\n{"id":"' + id + '"}\nYou:\nplease'
  const events = [delivery('You (steered):\n' + userText), event('I started task `' + id + '`.'), event('Check ' + id)]
  const messages = sessionConversation(events, 'session', tasks)
  expect(messages.map(message => message.text)).toEqual([userText, 'I started “Fix authentication”.', 'Check “Fix authentication”'])
  expect(sessionConversation(events, 'other', tasks)[2].text).toBe('Check ' + id)
})

test('keeps the source task separate from the question and scoped to the session', () => {
  const input = [delivery(`You (from task ${id}):\nWhat changed here?`)]
  expect(sessionConversation(input, 'session', tasks)[0]).toMatchObject({ sourceTaskId: id, text: 'What changed here?' })
  expect(sessionConversation(input, 'other', tasks)[0].sourceTaskId).toBeUndefined()
})
