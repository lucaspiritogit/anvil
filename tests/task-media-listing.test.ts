import { expect, test, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { TaskEvent, TaskEventMedia, TaskMediaEntry } from '@anvil/protocol/types'
import { Store } from '../apps/server/src/store'
import { handlers, testHome } from './issue-tracker-doubles'
import { rendererEvent } from './renderer-fixture'
import { registerTestIpc } from './test-ipc'
import { onTestCleanup } from './test-cleanup'

const options = { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') }
const image = (id: string, source = 'browser_screenshot'): TaskEventMedia =>
  ({ id: id.repeat(64).slice(0, 64), mimeType: 'image/png', bytes: 68, width: 1280, height: 800, source })
function event(id: string, extra: Partial<TaskEvent> = {}): TaskEvent {
  return { id, taskId: 'task', ts: 1, stream: 'stdout', kind: 'output', category: 'tool_result', text: `SECRET ${id}`, ...extra }
}

test('tasks:media lists media references in sequence order with worker ids and without loading event text', () => {
  const store = new Store(join(testHome, '.anvil-composer/config.json'), options)
  onTestCleanup(() => store.close())
  store.addProject({ id: 'project', name: 'Test', path: testHome, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  for (const id of ['task', 'other', 'empty']) store.addTask({
    id, projectId: 'project', title: id, prompt: 'Summarize this task', cwd: testHome,
    agentId: 'codex', agentLabel: 'Codex', status: 'succeeded', deliveryStatus: 'no_changes', startedAt: 0,
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
    filesChanged: 0, additions: 0, deletions: 0
  })
  registerTestIpc()
  const call = (taskId: unknown): TaskMediaEntry[] => handlers.get('tasks:media')!(rendererEvent, taskId)

  store.appendEvent(event('plain'))
  store.appendEvent(event('late', { ts: 50, workerId: 'builder', media: [image('a')] }))
  store.appendEvent(event('other-shot', { taskId: 'other', media: [image('b')] }))
  store.appendEvent(event('early', { ts: 10, workerId: 'verifier', media: [image('c', 'record_video'), image('d', 'record_video')] }))
  store.appendEvent(event('lead', { ts: 60, media: [image('e')] }))
  store.appendEvent(event('snapshot', { ts: 70, workerId: 'builder', media: [image('f')] }))
  store.appendEvent(event('snapshot', { ts: 70, workerId: 'builder' }))
  store.appendEvent(event('late', { ts: 50, workerId: 'builder', text: 'SECRET updated', media: [image('a'), image('f')] }))

  const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
  const listed = call('task')
  const queries = prepare.mock.calls.map(([query]) => query).filter((query) => /from "task_events"/i.test(query))
  prepare.mockRestore()

  expect(listed.map((entry) => entry.eventId)).toEqual(['late', 'early', 'lead'])
  expect(listed.map((entry) => entry.sequence)).toEqual([...listed.map((entry) => entry.sequence)].sort((left, right) => left - right))
  expect(listed[0]).toEqual({ eventId: 'late', sequence: expect.any(Number), workerId: 'builder', ts: 50, source: 'browser_screenshot', media: [image('a'), image('f')] })
  expect(listed[1]).toMatchObject({ workerId: 'verifier', ts: 10, source: 'record_video' })
  expect(listed[1].media).toHaveLength(2)
  expect(listed[2]).not.toHaveProperty('workerId')
  expect(JSON.stringify(listed)).not.toContain('SECRET')
  expect(queries).toHaveLength(1)
  expect(queries[0]).not.toMatch(/"text"|"edits"/)

  expect(call('other').map((entry) => entry.eventId)).toEqual(['other-shot'])
  expect(call('empty')).toEqual([])
  expect(call('missing')).toEqual([])
  expect(() => call({ taskId: 'task' })).toThrow(/Invalid IPC request/)
})
