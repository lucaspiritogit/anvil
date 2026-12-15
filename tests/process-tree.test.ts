import { afterEach, expect, test, vi } from 'vitest'
import { closeProcessTree } from '../apps/server/src/process-tree'

const ps = vi.hoisted(() => vi.fn<() => string>())

vi.mock('node:child_process', () => ({
  execFile: (_command: string, _args: string[], _options: unknown, callback: Function) =>
    callback(null, { stdout: ps() })
}))

afterEach(() => {
  vi.restoreAllMocks()
  ps.mockReset()
})

const posix = test.skipIf(process.platform === 'win32')
const pid = 2147483647

function shutdown(after: string) {
  ps.mockReturnValueOnce(`${pid} 1 ${pid} S`).mockReturnValueOnce(after)
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
  })
  return closeProcessTree(pid, Promise.resolve(), () => {})
}

posix('failed signals to a vanished process and group do not fail shutdown', async () => {
  await expect(shutdown('1 0 1 S')).resolves.toBeUndefined()
  expect(process.kill).toHaveBeenCalledWith(-pid, 'SIGKILL')
  expect(process.kill).toHaveBeenCalledWith(pid, 'SIGKILL')
})

posix('a zombie awaiting reaping does not fail shutdown', async () => {
  await expect(shutdown(`${pid} 1 ${pid} Z+`)).resolves.toBeUndefined()
})

posix('shutdown reports a signal failure for a live process', async () => {
  await expect(shutdown(`${pid} 1 123 S`)).rejects.toThrow(`Could not kill process tree: pid ${pid} (EPERM)`)
})

posix('shutdown detects a surviving group even when its leader exited', async () => {
  await expect(shutdown(`123 1 ${pid} S`)).rejects.toThrow(`Could not kill process tree: group ${pid} (EPERM)`)
})
