import { expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Task } from '@anvil/protocol/types'
import { Store } from '../apps/server/src/store'
import { createSessionNaming, parseSessionName } from '../apps/server/src/tasks/session-naming'
import { testHome } from './issue-tracker-doubles'
import { onTestCleanup } from './test-cleanup'

function setup() {
  const open = (): Store => {
    const store = new Store(join(directory, 'config.json'), { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
    onTestCleanup(() => store.close())
    return store
  }
  const directory = join(testHome, randomUUID())
  const store = open()
  const generateText = vi.fn<(options: any) => Promise<string>>()
  const send = vi.fn()
  const record = vi.fn()
  const start = (target = store) => {
    const naming = createSessionNaming({ store: target, agentProcesses: { generateText } as never, send }, record)
    onTestCleanup(() => naming.close())
    return naming
  }
  const add = (patch: Partial<Task> = {}): void => {
    store.addTask({
      id: 'task', agentId: 'codex', agentLabel: 'Codex', prompt: 'the sidebar is wrong, fix it', title: 'the sidebar is wrong, fix it',
      titlePending: true, cwd: testHome, status: 'running', startedAt: 1, exitCode: null,
      inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
      deliveryStatus: 'unavailable', filesChanged: 0, additions: 0, deletions: 0, ...patch
    })
  }
  const settled = () => vi.waitFor(() => expect(store.getTask('task')?.titlePending).toBeUndefined(), { timeout: 8_000 })
  return { open, store, generateText, send, record, start, add, settled }
}

test('names a new session with its own agent and model and publishes it', async () => {
  const { store, generateText, send, start, add, settled } = setup()
  generateText.mockResolvedValue('Fix sidebar layout')
  start()
  add({ agentId: 'claude', agentLabel: 'Claude', model: 'claude-opus-5-5' })
  await settled()
  expect(store.getTask('task')?.title).toBe('Fix sidebar layout')
  expect(generateText).toHaveBeenCalledOnce()
  const options = generateText.mock.calls[0][0]
  expect(options).toMatchObject({ agent: { id: 'claude' }, model: 'claude-opus-5-5', reasoningEffort: 'low' })
  expect(options.prompt).toContain('the sidebar is wrong')
  expect(options.cwd).not.toBe(testHome)
  expect(existsSync(options.cwd)).toBe(false)
  expect(send).toHaveBeenCalledWith('task:updated', expect.objectContaining({ title: 'Fix sidebar layout' }))
})

test('uses the session agent and model for other providers', async () => {
  const { generateText, start, add, settled } = setup()
  generateText.mockResolvedValue('Fix sidebar layout')
  start()
  add({ model: 'chosen-model' })
  await settled()
  expect(generateText.mock.calls[0][0]).toMatchObject({ agent: { id: 'codex' }, model: 'chosen-model', reasoningEffort: undefined })
})

test('waits for agent messages when the prompt is too vague', async () => {
  const { store, generateText, start, add, settled } = setup()
  generateText.mockResolvedValueOnce('NEED_CONTEXT').mockResolvedValueOnce('Fix flaky login test')
  start()
  add({ prompt: 'fix this' })
  await vi.waitFor(() => expect(generateText).toHaveBeenCalledOnce())
  expect(store.getTask('task')?.titlePending).toBe(true)
  store.appendEvent({ id: randomUUID(), taskId: 'task', ts: 2, stream: 'stdout', kind: 'output', category: 'message', text: 'The login test races the redirect.' })
  await settled()
  expect(generateText.mock.calls[1][0].prompt).toContain('The login test races the redirect.')
  expect(store.getTask('task')?.title).toBe('Fix flaky login test')
})

test('requires a name once the session has stopped', async () => {
  const { store, generateText, start, add, settled } = setup()
  generateText.mockResolvedValueOnce('NEED_CONTEXT').mockResolvedValueOnce('Unspecified fix')
  start()
  add({ prompt: 'fix this' })
  await vi.waitFor(() => expect(generateText).toHaveBeenCalledOnce())
  store.updateTask('task', { status: 'cancelled' })
  await settled()
  expect(generateText.mock.calls[1][0].prompt).toContain('Always give a name')
  expect(store.getTask('task')?.title).toBe('Unspecified fix')
})

test('falls back to the prompt and explains a failure', async () => {
  const { store, generateText, record, start, add, settled } = setup()
  generateText.mockRejectedValue(new Error('Claude is signed out'))
  start()
  add()
  await settled()
  expect(store.getTask('task')?.title).toBe('the sidebar is wrong, fix it')
  expect(record).toHaveBeenCalledWith('task', expect.stringContaining('Claude is signed out'))
})

test('resumes unfinished naming after a restart and leaves named sessions alone', async () => {
  const { open, store, generateText, start, add } = setup()
  add()
  add({ id: 'older', title: 'Older session', titlePending: undefined })
  store.close()
  const reopened = open()
  generateText.mockResolvedValue('Fix sidebar layout')
  start(reopened)
  await vi.waitFor(() => expect(reopened.getTask('task')?.title).toBe('Fix sidebar layout'))
  expect(reopened.getTask('older')?.title).toBe('Older session')
  expect(generateText).toHaveBeenCalledOnce()
})

test('closing leaves the session pending for the next start', async () => {
  const { store, generateText, record, start, add } = setup()
  let reply!: (name: string) => void
  generateText.mockReturnValue(new Promise((resolve) => { reply = resolve }))
  const naming = start()
  add()
  await vi.waitFor(() => expect(generateText).toHaveBeenCalledOnce())
  naming.close()
  reply('Too late')
  await new Promise((resolve) => setImmediate(resolve))
  await vi.waitFor(() => expect(existsSync(generateText.mock.calls[0][0].cwd)).toBe(false))
  expect(store.getTask('task')).toMatchObject({ titlePending: true, title: 'the sidebar is wrong, fix it' })
  expect(record).not.toHaveBeenCalled()
})

test('a deleted session is not recreated', async () => {
  const { store, generateText, send, start, add } = setup()
  let reply!: (name: string) => void
  generateText.mockReturnValue(new Promise((resolve) => { reply = resolve }))
  start()
  add()
  await vi.waitFor(() => expect(generateText).toHaveBeenCalledOnce())
  store.deleteTaskCascade('task')
  reply('Too late')
  await vi.waitFor(() => expect(existsSync(generateText.mock.calls[0][0].cwd)).toBe(false))
  expect(store.getTask('task')).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

test('cleans up replies and rejects answers that are not names', () => {
  expect(parseSessionName('"Fix sidebar layout."')).toBe('Fix sidebar layout')
  expect(parseSessionName('Rename `useModel`')).toBe('Rename useModel')
  expect(parseSessionName('**Carrito vacío al recargar**')).toBe('Carrito vacío al recargar')
  expect(parseSessionName('NEED_CONTEXT')).toBeUndefined()
  expect(parseSessionName('word '.repeat(20))!.length).toBeLessThanOrEqual(60)
  expect(() => parseSessionName('Sure!\nFix the sidebar')).toThrow()
  expect(() => parseSessionName('x'.repeat(200))).toThrow()
})

test('ignores legacy pending names on long-lived sessions', async () => {
  const { store, generateText, start, add } = setup()
  add({ kind: 'session', title: 'My project' })
  start()
  expect(store.getTask('task')?.titlePending).toBeUndefined()
  expect(store.getTask('task')?.title).toBe('My project')
  expect(generateText).not.toHaveBeenCalled()
})
