import { expect, test, vi } from 'vitest'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { captureEvents, loadRecording, recordings, replayPlayer } from './e2e/fixture/replay'

const base = { id: 'output' } as Task

test('captures only redacted text and normalized event metadata with stable tool IDs', () => {
  const use = { id: 'tool-use:private', taskId: 'private', ts: 20, category: 'tool_use', stream: 'stdout', kind: 'output', text: 'private', title: 'private' } as TaskEvent
  const result: TaskEvent = { ...use, id: 'tool-result:private', category: 'tool_result', ts: 40 }
  const recording = captureEvents([use, result, { ...result, ts: 60 }], () => 'safe')
  expect(JSON.stringify(recording)).not.toContain('private')
  const frames = loadRecording(recording, base, 100).frames
  expect(frames.map(frame => frame.event?.id)).toEqual(['tool-use:0', 'tool-result:0', 'tool-result:0'])
  expect(frames.map(frame => frame.event?.ts)).toEqual([100, 120, 140])
  expect(() => captureEvents([use, { ...result, taskId: 'other' }], () => '')).toThrow(/one task/)
})

test('replay keeps the remaining delay when paused or changing speed', () => {
  vi.useFakeTimers()
  try {
    const frames = loadRecording(recordings.approval, base, 0).frames
    const publish = vi.fn()
    const player = replayPlayer(frames, publish)
    player.play(1)
    vi.advanceTimersByTime(200)
    player.pause()
    vi.advanceTimersByTime(1000)
    expect(publish).not.toHaveBeenCalled()
    player.play(2)
    vi.advanceTimersByTime(100)
    expect(publish).toHaveBeenCalledExactlyOnceWith(frames[0], 1)
    player.step()
    vi.runAllTimers()
    expect(publish).toHaveBeenCalledTimes(2)
    expect(frames[1].task?.factoryRun?.gateKind).toBe('approval')
  } finally { vi.useRealTimers() }
})
