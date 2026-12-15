import { describe, expect, it } from 'vitest'
import {
  FOLLOW_THRESHOLD, atBottom, followReceived, followScrolled, initialFollow, jumpLabel, pauseFollow, progressLabel, resumeFollow
} from '../apps/web/src/components/output-follow'

const metrics = (distance: number) => ({ scrollTop: 1000 - 400 - distance, scrollHeight: 1000, clientHeight: 400 })

describe('output follow', () => {
  it('keeps following while scroll stays within the bottom threshold', () => {
    const state = initialFollow(10)
    expect(atBottom(metrics(FOLLOW_THRESHOLD - 1))).toBe(true)
    expect(followScrolled(state, metrics(FOLLOW_THRESHOLD - 1), 10)).toBe(state)
  })

  it('pauses when scrolled up past the threshold and records the baseline', () => {
    const paused = followScrolled(initialFollow(10), metrics(FOLLOW_THRESHOLD + 1), 12)
    expect(paused).toEqual({ following: false, baseline: 12, newLines: 0 })
    expect(followScrolled(paused, metrics(300), 15)).toBe(paused)
  })

  it('counts new lines only while paused', () => {
    const paused = pauseFollow(initialFollow(5), 5)
    expect(followReceived(paused, 9).newLines).toBe(4)
    expect(followReceived(paused, 3).newLines).toBe(0)
    const following = followReceived(initialFollow(5), 9)
    expect(following).toEqual({ following: true, baseline: 9, newLines: 0 })
  })

  it('resumes on reaching the bottom manually', () => {
    const paused = followReceived(pauseFollow(initialFollow(5), 5), 8)
    expect(followScrolled(paused, metrics(0), 8)).toEqual({ following: true, baseline: 8, newLines: 0 })
  })

  it('resumes on jump and clears the counter', () => {
    const paused = followReceived(pauseFollow(initialFollow(2), 2), 7)
    expect(paused.newLines).toBe(5)
    expect(resumeFollow(7)).toEqual({ following: true, baseline: 7, newLines: 0 })
  })

  it('labels the jump button and the single progress indicator', () => {
    expect(jumpLabel(0, true)).toBe('Jump to live')
    expect(jumpLabel(1, true)).toBe('Jump to live · 1 new line')
    expect(jumpLabel(3, true)).toBe('Jump to live · 3 new lines')
    expect(jumpLabel(0, false)).toBe('Jump to latest')
    expect(progressLabel(15, false, { done: 0, total: 4 })).toBe('Step 15 · Plan 0/4')
    expect(progressLabel(15, true, null)).toBe('Step 15+')
    expect(progressLabel(0, false, { done: 0, total: 0 })).toBe('Step 1')
  })
})
