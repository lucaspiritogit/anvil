import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, test, vi } from 'vitest'
import { antigravityWorkspaceEnvironment } from '../apps/server/src/agents/antigravity-acp'
import { parseAntigravityRateLimits, readNativeAntigravityRateLimits } from '../apps/server/src/agents/antigravity-usage'
import { testWorkspace } from './workspace-fixture'

const native = vi.hoisted(() => ({ spawn: vi.fn(), resolveCommand: vi.fn() }))
vi.mock('node:child_process', async () => ({ ...await vi.importActual<typeof import('node:child_process')>('node:child_process'), spawn: native.spawn }))
vi.mock('../apps/server/src/agents/resolve', () => ({ resolveCommand: native.resolveCommand }))

function fakeChild(stdoutText: string, exitCode: number | null, error?: Error) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough
    stderr: PassThrough
    kill: ReturnType<typeof vi.fn>
  }
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = vi.fn()
  queueMicrotask(() => {
    if (error) {
      child.emit('error', error)
      return
    }
    if (stdoutText) child.stdout.end(stdoutText)
    else child.stdout.end()
    child.emit('close', exitCode)
  })
  return child
}

test('parses Google and Claude groups from agy /usage JSON output and drops epoch-zero reset times', () => {
  const payload = {
    conversation_id: '',
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.93, reset_time: '2026-12-13T23:47:23Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.76, reset_time: '2026-12-07T04:47:23Z' }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 0.4, reset_time: '1970-01-01T00:00:00Z' }
            ]
          }
        ]
      }
    }
  }
  const parsed = parseAntigravityRateLimits(payload)
  expect(parsed.google?.fiveHour?.usedPercent).toBeCloseTo(24)
  expect(parsed.google?.fiveHour?.resetsAt).toBe(Date.parse('2026-12-07T04:47:23Z') / 1000)
  expect(parsed.google?.weekly?.usedPercent).toBeCloseTo(7)
  expect(parsed.google?.weekly?.resetsAt).toBe(Date.parse('2026-12-13T23:47:23Z') / 1000)
  expect(parsed.claude?.fiveHour?.usedPercent).toBeCloseTo(60)
  expect(parsed.claude?.fiveHour?.resetsAt).toBeNull()
  expect(parsed.claude?.weekly?.usedPercent).toBeCloseTo(0)
  expect(parsed.claude?.weekly?.resetsAt).toBeNull()
})

test('clamps fractions, handles empty groups, and rejects malformed responses', () => {
  expect(parseAntigravityRateLimits({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-5h', remaining_fraction: 1.5, reset_time: null },
              { id: 'gemini-weekly', remaining_fraction: -0.2, reset_time: 1_800_000_000 }
            ]
          }
        ]
      }
    }
  })).toEqual({
    google: {
      fiveHour: { usedPercent: 0, resetsAt: null },
      weekly: { usedPercent: 100, resetsAt: 1_800_000_000 }
    },
    claude: null
  })
  expect(parseAntigravityRateLimits({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } })).toEqual({ google: null, claude: null })
  expect(() => parseAntigravityRateLimits({ status: 'ERROR', command: { name: 'usage', data: { groups: [] } } })).toThrow('did not succeed')
  expect(() => parseAntigravityRateLimits({ command: { name: 'other', data: { groups: [] } } })).toThrow('Invalid Antigravity usage response')
  expect(() => parseAntigravityRateLimits({
    command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 'bad' }] }] } }
  })).toThrow('Invalid Antigravity usage percentage')
  expect(() => parseAntigravityRateLimits({
    command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.5, reset_time: 'not-a-date' }] }] } }
  })).toThrow('Invalid Antigravity usage reset time')
  expect(() => parseAntigravityRateLimits({})).toThrow('Invalid Antigravity usage response')
})

test('readNativeAntigravityRateLimits runs agy in the workspace environment with stdin closed', async () => {
  const workspace = testWorkspace('work')
  native.resolveCommand.mockReturnValue({ command: '/bin/agy', prefixArgs: [], viaShell: false })
  native.spawn.mockReturnValueOnce(fakeChild(JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [{
          name: 'Gemini Models',
          buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.8, reset_time: '2026-12-07T04:47:23Z' }]
        }]
      }
    }
  }), 0))
  const result = await readNativeAntigravityRateLimits(workspace)
  expect(result.google?.fiveHour?.usedPercent).toBeCloseTo(20)
  expect(native.spawn).toHaveBeenCalledWith('/bin/agy', ['-p', '/usage', '--output-format', 'json'], expect.objectContaining({
    cwd: workspace.home,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: expect.objectContaining({ ...antigravityWorkspaceEnvironment(workspace), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
  }))
  native.spawn.mockReturnValueOnce(fakeChild('', 1))
  await expect(readNativeAntigravityRateLimits(workspace)).rejects.toThrow('Antigravity usage unavailable')
  native.spawn.mockReturnValueOnce(fakeChild('', null, new Error('ENOENT')))
  await expect(readNativeAntigravityRateLimits(workspace)).rejects.toThrow('Antigravity usage unavailable')
  native.resolveCommand.mockReturnValue(null)
  await expect(readNativeAntigravityRateLimits(workspace)).rejects.toThrow('Antigravity unavailable')
})
