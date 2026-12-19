import { expect, test } from 'vitest'
import { emptyHistory, projectTaskEvent } from '@anvil/client-runtime'
import { MAX_TASK_EVENT_PAGE_SIZE, type TaskEvent } from '@anvil/protocol/types'
import { contextCharacters } from '../apps/server/src/context/budget'
import { patchContext } from '../apps/server/src/context/patch'
import { sessionBriefing } from '../apps/server/src/tasks/session-context'

function measure<T>(name: string, run: () => T, size: (output: T) => number, input: number, unit: string) {
  const output = run()
  const timings = Array.from({ length: 5 }, () => {
    const start = performance.now()
    run()
    return performance.now() - start
  }).sort((a, b) => a - b)
  console.log(`${name}: ${input} → ${size(output)} ${unit}, median ${timings[2].toFixed(2)} ms`)
  expect(timings[2]).toBeLessThan(1000)
  return output
}

test('large patches retain source edits after generated files', () => {
  const input = 'diff --git a/package-lock.json b/package-lock.json\n@@ -0,0 +1,50000 @@\n' +
    '+generated dependency\n'.repeat(50_000) + 'diff --git a/main.ts b/main.ts\n@@ -0,0 +1 @@\n+startServer()\n'
  const result = measure('Patch', () => patchContext(input), value => value.patch.length, input.length, 'characters')
  expect(result.patch.length).toBeLessThanOrEqual(contextCharacters.patch)
  expect(result.patch).toContain('startServer()')
  expect(result.patch).not.toContain('generated dependency')
})

test('long session briefings preserve the latest exchange and current prompt', () => {
  const exchanges = Array.from({ length: 500 }, (_, ts) => ({
    ts, text: 'Question ' + ts, replies: ['Context '.repeat(250) + 'Answer ' + ts]
  }))
  const input = exchanges.reduce((sum, turn) => sum + turn.text.length + turn.replies[0].length, 0)
  const briefing = measure('Session', () => sessionBriefing({
    notes: '', exchanges, complete: true, tasks: [], prompt: 'Finish the release'
  }), value => value.length, input, 'characters')
  expect(briefing.length).toBeLessThanOrEqual(contextCharacters.orchestratorBriefing)
  expect(briefing).toContain('Answer 499')
  expect(briefing.endsWith('Finish the release')).toBe(true)
})

test('live event projection keeps one page in memory', () => {
  const stream = Array.from({ length: MAX_TASK_EVENT_PAGE_SIZE * 2 }, (_, i): TaskEvent => ({
    taskId: 'run', id: String(i), ts: i, sequence: i + 1, stream: 'stdout', kind: 'output', category: 'message', text: 'progress'
  }))
  const result = measure('Live history', () => {
    let history = emptyHistory('run')
    let events: TaskEvent[] = []
    for (const event of stream) {
      const next = projectTaskEvent(history, events, event, null)!
      events = next.events!
      history = next.history
    }
    return { history, events }
  }, value => value.events.length, stream.length, 'events')
  expect(result.events).toHaveLength(MAX_TASK_EVENT_PAGE_SIZE)
  expect(result.history.hasOlder).toBe(true)
  expect(result.history.newestCursor?.sequence).toBe(stream.length)
}, 15_000)
