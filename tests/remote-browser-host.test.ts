import { expect, onTestFinished, test, vi } from 'vitest'
import type { BrowserHostCall } from '@anvil/protocol/browser-host'
import { BROWSER_UNAVAILABLE, RemoteBrowserHosts } from '../apps/server/src/remote-browser-host'

const FIRST = 'a'.repeat(32)
const SECOND = 'b'.repeat(32)
const result = (text: string) => ({ content: [{ type: 'text' as const, text }] })

function fixture(options?: ConstructorParameters<typeof RemoteBrowserHosts>[0]) {
  const hosts = new RemoteBrowserHosts(options)
  onTestFinished(() => hosts.close())
  return hosts
}

async function serve(hosts: RemoteBrowserHosts, hostId: string, polled: Promise<BrowserHostCall[]>): Promise<BrowserHostCall> {
  const [call] = await polled
  hosts.answer({ hostId, requestId: call.requestId, result: result(hostId) })
  return call
}

test('answers at once when no desktop app is connected', async () => {
  await expect(fixture().call('task', 'Task', 'browser_snapshot', {})).rejects.toThrow(BROWSER_UNAVAILABLE)
})

test('keeps a task with the desktop that opened it and gives new tasks to the latest desktop', async () => {
  const hosts = fixture()
  let first = hosts.poll(FIRST)
  const opened = hosts.call('task-a', 'Task A', 'browser_open', { url: 'http://localhost:3000/' })
  expect(await serve(hosts, FIRST, first)).toMatchObject({ taskId: 'task-a', title: 'Task A', name: 'browser_open', arguments: { url: 'http://localhost:3000/' } })
  await expect(opened).resolves.toEqual(result(FIRST))

  const leaving = new AbortController()
  first = hosts.poll(FIRST, leaving.signal)
  let second = hosts.poll(SECOND)
  const newer = hosts.call('task-b', 'Task B', 'browser_snapshot', {})
  const { requestId } = await serve(hosts, SECOND, second)
  await expect(newer).resolves.toEqual(result(SECOND))
  hosts.answer({ hostId: SECOND, requestId, result: result('late') })

  const sticky = hosts.call('task-a', 'Task A', 'browser_snapshot', {})
  const [call] = await first
  hosts.answer({ hostId: SECOND, requestId: call.requestId, result: result('forged') })
  const again = hosts.poll(FIRST, leaving.signal)
  leaving.abort()
  await expect(sticky).rejects.toThrow('desktop app disconnected')
  await expect(again).resolves.toEqual([])

  second = hosts.poll(SECOND)
  const moved = hosts.call('task-a', 'Task A', 'browser_snapshot', {})
  await serve(hosts, SECOND, second)
  await expect(moved).resolves.toEqual(result(SECOND))
})

test('fails waiting calls when a desktop goes silent or does not answer', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const hosts = fixture({ pollMs: 100, graceMs: 50, callMs: 1_000 })
  void hosts.poll(FIRST)
  const silent = expect(hosts.call('task', 'Task', 'browser_snapshot', {})).rejects.toThrow('desktop app disconnected')
  await vi.advanceTimersByTimeAsync(51)
  await silent

  const keepPolling = (): void => { void hosts.poll(FIRST).then(keepPolling, () => {}) }
  keepPolling()
  const slow = expect(hosts.call('task', 'Task', 'browser_open', {})).rejects.toThrow('did not answer')
  await vi.advanceTimersByTimeAsync(1_001)
  await slow
})
