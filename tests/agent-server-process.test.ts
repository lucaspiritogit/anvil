import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import { closeAgentServer } from '../apps/server/src/agents/agent-server-process'

vi.mock('node:child_process', () => ({ spawn: vi.fn(), execFile: vi.fn() }))

test.skipIf(process.platform !== 'win32')('Windows cleanup launches taskkill only while the agent is running', async () => {
  const child = { pid: 123, exitCode: null, signalCode: null } as ChildProcess
  vi.mocked(spawn).mockReturnValue(new EventEmitter() as ChildProcess)
  const closed = Promise.resolve().then(() => { Object.assign(child, { exitCode: 1 }) })
  await closeAgentServer(child, closed)
  expect(spawn).toHaveBeenCalledExactlyOnceWith('taskkill', ['/pid', '123', '/T', '/F'], { windowsHide: true })
})
