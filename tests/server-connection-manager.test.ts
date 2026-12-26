import { expect, test, vi } from 'vitest'
import { ServerConnectionManager } from '../apps/desktop/src/main/server-connection-manager'

const url = 'http://127.0.0.1:4780'

function fixture() {
  const calls: string[] = []
  const connect = vi.fn(async () => ({ url, close: async () => { calls.push('close') } }))
  const startActivity = vi.fn((_url: string) => {
    calls.push('activity')
    return () => { calls.push('stop') }
  })
  return { calls, connect, startActivity, manager: new ServerConnectionManager({ connect, startActivity }) }
}

test('starts the local server once and disposes its activity on close', async () => {
  const { manager, calls, connect, startActivity } = fixture()
  await expect(manager.start()).resolves.toBe(url)
  await expect(manager.start()).resolves.toBe(url)
  expect(connect).toHaveBeenCalledOnce()
  expect(startActivity).toHaveBeenCalledWith(url)
  await manager.close()
  await manager.close()
  expect(calls).toEqual(['activity', 'stop', 'close'])
})

test('a failed start can be retried', async () => {
  const { manager, connect, startActivity, calls } = fixture()
  connect.mockRejectedValueOnce(new Error('port in use'))
  await expect(manager.start()).rejects.toThrow('port in use')
  startActivity.mockImplementationOnce(() => { throw new Error('activity failed') })
  await expect(manager.start()).rejects.toThrow('activity failed')
  expect(calls).toEqual(['close'])
  await expect(manager.start()).resolves.toBe(url)
})
