import { describe, expect, test } from 'vitest'
import { checkoutLabel, inputMix, patchFileStats, planProgress, planProgressLabel, tokenShares, usageByStage } from '../apps/web/src/components/task-details'

describe('planProgressLabel', () => {
  test('counts complete issues and falls back to Details without a plan', () => {
    expect(planProgressLabel(planProgress([{ status: 'complete' }, { status: 'working' }, { status: 'queued' }, { status: 'blocked' }]))).toBe('Plan 1/4')
    expect(planProgressLabel(planProgress([{ status: 'queued' }]))).toBe('Plan 0/1')
    expect(planProgressLabel(planProgress([]))).toBe('Details')
    expect(planProgressLabel(planProgress(undefined))).toBe('Details')
  })
})

describe('patchFileStats', () => {
  test('lists files with status and line counts', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1..2 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,3 @@',
      ' keep',
      '-old',
      '+new',
      '+more',
      'diff --git a/new.md b/new.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.md',
      '@@ -0,0 +1 @@',
      '+hello',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git a/old.ts b/moved.ts',
      'similarity index 100%',
      'rename from old.ts',
      'rename to moved.ts'
    ].join('\n')
    expect(patchFileStats(patch)).toEqual([
      { path: 'src/a.ts', status: 'M', additions: 2, deletions: 1 },
      { path: 'new.md', status: 'A', additions: 1, deletions: 0 },
      { path: 'gone.txt', status: 'D', additions: 0, deletions: 1 },
      { path: 'moved.ts', status: 'R', additions: 0, deletions: 0 }
    ])
    expect(patchFileStats('')).toEqual([])
  })
})

describe('tokenShares', () => {
  test('mixed providers count cached tokens once and distinguish unknown cache ratios', () => {
    expect(inputMix(200, 120, 40, 300)).toEqual({ fresh: 140, cacheShare: 120 / 260 })
    expect(inputMix(0, 0, 0, 0).cacheShare).toBeNull()
  })

  test('turns are grouped by stage and unknown costs stay unknown', () => {
    const turn = { id: '1', taskId: 't', agentId: 'codex', model: null, workerId: null, startedAt: 1, updatedAt: 2,
      totalTokens: 10, inputTokens: 8, outputTokens: 2, cachedTokens: 0, costUsd: null }
    expect(usageByStage([turn, { ...turn, stage: 'plan', costUsd: 0.25 }, { ...turn, stage: 'plan' }])).toEqual([
      { name: 'Other turns', total: 10, turns: 1, cost: null },
      { name: 'plan', total: 20, turns: 2, cost: 0.25 }
    ])
  })
  test('separates cached input for Codex only', () => {
    expect(tokenShares({ agentId: 'codex', inputTokens: 100, outputTokens: 20, cachedTokens: 60 }).map((share) => share.tokens)).toEqual([40, 20, 60])
    expect(tokenShares({ agentId: 'claude', inputTokens: 100, outputTokens: 20, cachedTokens: 60 }).map((share) => share.tokens)).toEqual([100, 20, 60])
  })
})

describe('checkoutLabel', () => {
  test('names the checkout mode and base branch', () => {
    expect(checkoutLabel({ baseBranch: 'main' })).toBe('Worktree · main')
    expect(checkoutLabel({ checkoutMode: 'local', baseBranch: 'main' })).toBe('Checkout · main')
    expect(checkoutLabel({})).toBe('Worktree')
  })
})
