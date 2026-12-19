import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { AnvilApi } from '@anvil/client-api'
import type { AgentAccountTarget, AntigravityRateLimits, ClaudeRateLimits, CodexRateLimits, WorkspaceAgentAccount } from '@anvil/protocol/types'
import { emptyWorkspaceUsage, startWorkspaceUsage, useWorkspaceUsage, watchWorkspaceUsage, workspaceUsageProviders, type WorkspaceUsageSnapshot } from '../apps/web/src/workspace-usage-limits'
import { ProviderLimits } from '../apps/web/src/components/ProviderLimits'

vi.mock('../apps/web/src/components/ProviderIcon', () => ({
  ProviderIcon: () => null
}))

const codexLimits: CodexRateLimits = {
  rateLimits: {
    limitId: 'codex', limitName: null, rateLimitReachedType: null,
    primary: { usedPercent: 90, windowDurationMins: 300, resetsAt: 2_000_000_000 },
    secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 2_000_001_000 }
  }
}
const claudeLimits: ClaudeRateLimits = {
  fiveHour: { usedPercent: 15, resetsAt: 2_000_000_000 },
  weeklyAll: { usedPercent: 35, resetsAt: 2_000_001_000 },
  weeklyFable: { usedPercent: 80, resetsAt: null }
}
const antigravityLimits: AntigravityRateLimits = {
  google: {
    fiveHour: { usedPercent: 24, resetsAt: 2_000_000_000 },
    weekly: { usedPercent: 7, resetsAt: 2_000_001_000 }
  },
  claude: {
    fiveHour: { usedPercent: 15, resetsAt: null },
    weekly: { usedPercent: 32, resetsAt: null }
  }
}

function account(workspaceId: string, agentId: AgentAccountTarget['agentId'], status: WorkspaceAgentAccount['status'] = 'connected'): WorkspaceAgentAccount {
  return {
    workspaceId, agentId, workspaceName: workspaceId, status,
    accounts: status === 'connected'
      ? [agentId === 'codex' ? 'ChatGPT: person@example.test (plus)' : agentId === 'claude' ? 'Claude: person@example.test (max)' : 'Google account']
      : [],
    busy: false
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) await Promise.resolve()
}

type AnyRateLimits = CodexRateLimits | ClaudeRateLimits | AntigravityRateLimits

function accountsFixture(): {
  api: Pick<AnvilApi['accounts'], 'status' | 'rateLimits' | 'onChanged'>
  emit: (account: WorkspaceAgentAccount) => void
  status: ReturnType<typeof vi.fn<(input: AgentAccountTarget) => Promise<WorkspaceAgentAccount>>>
  rateLimits: ReturnType<typeof vi.fn<(input: AgentAccountTarget) => Promise<AnyRateLimits>>>
  unsubscribe: ReturnType<typeof vi.fn>
} {
  const status = vi.fn(async (input: AgentAccountTarget) => account(input.workspaceId, input.agentId))
  const rateLimits = vi.fn(async (input: AgentAccountTarget): Promise<AnyRateLimits> =>
    input.agentId === 'claude' ? claudeLimits : input.agentId === 'antigravity' ? antigravityLimits : codexLimits)
  const handlers = new Set<(account: WorkspaceAgentAccount) => void>()
  const unsubscribe = vi.fn()
  return {
    api: {
      status,
      rateLimits: rateLimits as AnvilApi['accounts']['rateLimits'],
      onChanged: (handler) => {
        handlers.add(handler)
        return () => { handlers.delete(handler); unsubscribe() }
      }
    },
    emit: (next) => { for (const handler of handlers) handler(next) },
    status, rateLimits, unsubscribe
  }
}

test('shows connected Codex, Claude, and two-row Antigravity limits', () => {
  const providers = workspaceUsageProviders({
    codex: codexLimits, claude: claudeLimits, antigravity: antigravityLimits,
    codexConnected: true, claudeConnected: true, antigravityConnected: true
  }, Date.UTC(2026, 0, 1))
  expect(providers.map((provider) => provider.id)).toEqual(['codex', 'claude', 'antigravity'])
  expect(providers[0].rows[0].limits[0].remainingPercent).toBe(60)
  expect(providers[1].rows[0].limits.map((limit) => [limit.label, limit.remainingPercent])).toEqual([
    ['5 hours', 85], ['Current week (all models)', 65], ['Current week (Fable)', 20]
  ])
  expect(providers[1].rows[0].limits[2].value).toBe('Reset time unavailable')
  expect(providers[1].rows[0].limits[0].value.startsWith('Resets in ')).toBe(true)
  expect(providers[2].rows.map((row) => ({
    id: row.id,
    label: row.label,
    limits: row.limits.map((limit) => [limit.shortLabel, limit.remainingPercent])
  }))).toEqual([
    { id: 'google', label: 'Google', limits: [['5h', 76], ['week', 93]] },
    { id: 'claude', label: 'Claude', limits: [['5h', 85], ['week', 68]] }
  ])
  expect(providers[2].rows[1].limits[0].value).toBe('Reset time unavailable')
})

test('renders missing Claude and Antigravity windows as unavailable rather than zero usage', () => {
  const providers = workspaceUsageProviders({
    codex: null, codexConnected: false,
    claude: { ...claudeLimits, weeklyAll: null, weeklyFable: null }, claudeConnected: true,
    antigravity: { google: { fiveHour: { usedPercent: 20, resetsAt: null }, weekly: null }, claude: null }, antigravityConnected: true
  })
  const markup = renderToStaticMarkup(createElement(ProviderLimits, { providers }))
  expect(markup).toContain('aria-label="Claude usage limits"')
  expect(markup).toContain('aria-label="Antigravity usage limits"')
  expect(markup).toContain('85% left')
  expect(markup).toContain('80% left')
  expect(markup.match(/role="meter"/g)).toHaveLength(2)
  expect(markup.match(/Unavailable/g)).toHaveLength(5)
  expect(markup).toContain('Current week (Fable)')
  expect(workspaceUsageProviders({
    codex: codexLimits, codexConnected: false,
    claude: claudeLimits, claudeConnected: false,
    antigravity: antigravityLimits, antigravityConnected: false
  })).toEqual([])
})

test('omits the Claude five-hour row for plans without that window but keeps it while unknown', () => {
  const labels = (claude: ClaudeRateLimits | null): string[] => workspaceUsageProviders({
    codex: null, codexConnected: false, claude, claudeConnected: true, antigravity: null, antigravityConnected: false
  })[0].rows[0].limits.map((limit) => limit.label)
  expect(labels({ ...claudeLimits, fiveHour: null, noFiveHourWindow: true })).toEqual(['Current week (all models)', 'Current week (Fable)'])
  expect(labels({ ...claudeLimits, fiveHour: null })).toEqual(['5 hours', 'Current week (all models)', 'Current week (Fable)'])
  expect(labels(null)).toEqual(['5 hours', 'Current week (all models)', 'Current week (Fable)'])
  const markup = renderToStaticMarkup(createElement(ProviderLimits, { providers: workspaceUsageProviders({
    codex: null, codexConnected: false, claude: { ...claudeLimits, fiveHour: null, noFiveHourWindow: true }, claudeConnected: true, antigravity: null, antigravityConnected: false
  }) }))
  expect(markup).not.toContain('5 hours')
  expect(markup).not.toContain('Unavailable')
})

test('bounds percentages and rejects malformed usage without hiding other windows', () => {
  const providers = workspaceUsageProviders({
    codex: null, codexConnected: false, claudeConnected: true,
    claude: { fiveHour: { usedPercent: -5, resetsAt: Number.MAX_VALUE }, weeklyAll: { usedPercent: 150, resetsAt: null }, weeklyFable: { usedPercent: NaN, resetsAt: null } },
    antigravity: null, antigravityConnected: false
  })
  expect(providers[0].rows[0].limits.map((limit) => limit.remainingPercent)).toEqual([100, 0, null])
  expect(providers[0].rows[0].limits[0].value).toBe('Reset time unavailable')
})

test('uses relative days, hours and minutes for all providers with singular units and expired windows', () => {
  const now = Date.parse('2026-10-04T12:00:00Z')
  for (const [remainingSeconds, expected] of [
    [-1, 'Resetting now'], [0, 'Resetting now'], [1, 'Resets in 1 minute'],
    [60, 'Resets in 1 minute'], [61, 'Resets in 2 minutes'],
    [3600, 'Resets in 1 hour'], [7200, 'Resets in 2 hours'],
    [86400, 'Resets in 1 day'], [172800, 'Resets in 2 days']
  ] as const) {
    const resetsAt = now / 1000 + remainingSeconds
    const providers = workspaceUsageProviders({
      codexConnected: true, claudeConnected: true, antigravityConnected: true,
      codex: { rateLimits: { ...codexLimits.rateLimits!, secondary: { ...codexLimits.rateLimits!.secondary!, resetsAt } } },
      claude: { fiveHour: { usedPercent: 15, resetsAt }, weeklyAll: null, weeklyFable: null },
      antigravity: { google: { fiveHour: { usedPercent: 20, resetsAt }, weekly: null }, claude: null }
    }, now)
    expect(providers[0].rows[0].limits[0].value).toBe(expected)
    expect(providers[1].rows[0].limits[0].value).toBe(expected)
    expect(providers[2].rows[0].limits[0].value).toBe(expected)
  }
})

test('does not request or display limits for signed-out or API-key accounts', async () => {
  const fixture = accountsFixture()
  fixture.status.mockImplementation(async (input) => input.agentId === 'codex'
    ? { ...account(input.workspaceId, input.agentId), accounts: ['API key'] }
    : account(input.workspaceId, input.agentId, 'signed-out'))
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  await settle()
  expect(fixture.rateLimits).not.toHaveBeenCalled()
  expect(workspaceUsageProviders(latest)).toEqual([])
  fixture.emit(account('work', 'claude'))
  await settle()
  expect(workspaceUsageProviders(latest).map((provider) => provider.id)).toEqual(['claude'])
  expect(fixture.rateLimits).toHaveBeenCalledOnce()
  fixture.emit(account('work', 'antigravity'))
  await settle()
  expect(workspaceUsageProviders(latest).map((provider) => provider.id)).toEqual(['claude', 'antigravity'])
  expect(fixture.rateLimits).toHaveBeenCalledTimes(2)
  stop()
})

test('connected providers remain visible with unavailable windows if their limits fail', async () => {
  const fixture = accountsFixture()
  fixture.rateLimits.mockRejectedValue(new Error('Limits unavailable'))
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  await settle()
  const providers = workspaceUsageProviders(latest)
  expect(providers.map((provider) => provider.id)).toEqual(['codex', 'claude', 'antigravity'])
  expect(providers.flatMap((provider) => provider.rows.flatMap((row) => row.limits)).every((limit) => limit.remainingPercent === null)).toBe(true)
  stop()
})

test('loads providers independently and preserves others when one fails', async () => {
  const fixture = accountsFixture()
  const codex = deferred<CodexRateLimits>()
  fixture.rateLimits.mockImplementation(async (input) =>
    input.agentId === 'codex' ? codex.promise : input.agentId === 'claude' ? claudeLimits : antigravityLimits)
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  await settle()
  expect(latest.codex).toBeNull()
  expect(latest.claude).toEqual(claudeLimits)
  expect(latest.antigravity).toEqual(antigravityLimits)
  codex.resolve(codexLimits)
  await settle()
  expect(latest.codex).toEqual(codexLimits)
  fixture.rateLimits.mockImplementation(async (input) => {
    if (input.agentId === 'codex') throw new Error('Codex unavailable')
    return input.agentId === 'claude' ? claudeLimits : antigravityLimits
  })
  fixture.emit(account('work', 'codex'))
  await settle()
  expect(latest.codex).toBeNull()
  expect(latest.claude).toEqual(claudeLimits)
  expect(latest.antigravity).toEqual(antigravityLimits)
  stop()
})

test('refreshes every 15 minutes and responds to account changes in its workspace', async () => {
  vi.useFakeTimers()
  try {
    const fixture = accountsFixture()
    const snapshots: WorkspaceUsageSnapshot[] = []
    const stop = watchWorkspaceUsage('work', fixture.api, (next) => snapshots.push(next))
    await settle()
    expect(fixture.rateLimits).toHaveBeenCalledTimes(3)
    fixture.emit(account('personal', 'claude'))
    await settle()
    expect(fixture.rateLimits).toHaveBeenCalledTimes(3)
    fixture.emit(account('work', 'claude'))
    await settle()
    expect(fixture.rateLimits).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
    expect(fixture.status).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(fixture.rateLimits).toHaveBeenCalledTimes(7)
    expect(fixture.status).toHaveBeenCalledTimes(6)
    stop()
    expect(fixture.unsubscribe).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(fixture.rateLimits).toHaveBeenCalledTimes(7)
  } finally {
    vi.useRealTimers()
  }
})

test('hides signed-out Antigravity and ignores limits from the preceding account', async () => {
  const fixture = accountsFixture()
  const pendingLimits = deferred<AntigravityRateLimits>()
  fixture.rateLimits.mockImplementation(async (input) =>
    input.agentId === 'antigravity' ? pendingLimits.promise : input.agentId === 'claude' ? claudeLimits : codexLimits)
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  await settle()
  expect(latest.antigravityConnected).toBe(true)
  fixture.emit(account('work', 'antigravity', 'signed-out'))
  pendingLimits.resolve(antigravityLimits)
  await settle()
  expect(latest.antigravityConnected).toBe(false)
  expect(latest.antigravity).toBeNull()
  expect(workspaceUsageProviders(latest).map((provider) => provider.id)).toEqual(['codex', 'claude'])
  stop()
})

test('hides signed-out Claude and ignores limits from the preceding account', async () => {
  const fixture = accountsFixture()
  const pendingLimits = deferred<ClaudeRateLimits>()
  fixture.rateLimits.mockImplementation(async (input) =>
    input.agentId === 'claude' ? pendingLimits.promise : input.agentId === 'antigravity' ? antigravityLimits : codexLimits)
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  await settle()
  expect(latest.claudeConnected).toBe(true)
  fixture.emit(account('work', 'claude', 'signed-out'))
  pendingLimits.resolve(claudeLimits)
  await settle()
  expect(latest.claudeConnected).toBe(false)
  expect(latest.claude).toBeNull()
  expect(workspaceUsageProviders(latest).map((provider) => provider.id)).toEqual(['codex', 'antigravity'])
  stop()
})

test('hides disconnected Codex and ignores its pending limits while retaining connected providers', async () => {
  const fixture = accountsFixture()
  const pendingLimits = deferred<CodexRateLimits>()
  fixture.rateLimits.mockImplementation(async (input) =>
    input.agentId === 'codex' ? pendingLimits.promise : input.agentId === 'antigravity' ? antigravityLimits : claudeLimits)
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  await settle()
  expect(latest.codexConnected).toBe(true)
  fixture.emit(account('work', 'codex', 'signed-out'))
  pendingLimits.resolve(codexLimits)
  await settle()
  expect(latest.codexConnected).toBe(false)
  expect(latest.codex).toBeNull()
  expect(workspaceUsageProviders(latest).map((provider) => provider.id)).toEqual(['claude', 'antigravity'])
  stop()
})

test('hides stale provider cards when their refreshed account status is unavailable', async () => {
  vi.useFakeTimers()
  try {
    const fixture = accountsFixture()
    let latest = emptyWorkspaceUsage()
    const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
    await settle()
    expect(workspaceUsageProviders(latest)).toHaveLength(3)
    fixture.status.mockRejectedValue(new Error('Account unavailable'))
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(workspaceUsageProviders(latest)).toEqual([])
    expect(latest.codex).toBeNull()
    expect(latest.claude).toBeNull()
    expect(latest.antigravity).toBeNull()
    stop()
  } finally {
    vi.useRealTimers()
  }
})

test('keeps a new Claude connection when an earlier status request reports signed out', async () => {
  const fixture = accountsFixture()
  const pendingStatus = deferred<WorkspaceAgentAccount>()
  fixture.status.mockReturnValue(pendingStatus.promise)
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  fixture.emit(account('work', 'claude'))
  await settle()
  pendingStatus.resolve(account('work', 'claude', 'signed-out'))
  await settle()
  expect(latest.claudeConnected).toBe(true)
  expect(latest.claude).toEqual(claudeLimits)
  stop()
})

test('keeps a new Codex subscription when an earlier status request reports an API key', async () => {
  const fixture = accountsFixture()
  const pendingStatus = deferred<WorkspaceAgentAccount>()
  fixture.status.mockImplementation(async (input) => input.agentId === 'codex' ? pendingStatus.promise : account(input.workspaceId, input.agentId))
  let latest = emptyWorkspaceUsage()
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => { latest = next })
  fixture.emit(account('work', 'codex'))
  await settle()
  pendingStatus.resolve({ ...account('work', 'codex'), accounts: ['API key'] })
  await settle()
  expect(latest.codexConnected).toBe(true)
  expect(latest.codex).toEqual(codexLimits)
  stop()
})

test('discards all providers after workspace cleanup', async () => {
  const fixture = accountsFixture()
  const pendingCodex = deferred<CodexRateLimits>()
  const pendingClaude = deferred<ClaudeRateLimits>()
  const pendingAntigravity = deferred<AntigravityRateLimits>()
  fixture.rateLimits.mockImplementation(async (input) =>
    input.agentId === 'claude' ? pendingClaude.promise : input.agentId === 'antigravity' ? pendingAntigravity.promise : pendingCodex.promise)
  const changes = vi.fn()
  const stop = watchWorkspaceUsage('work', fixture.api, changes)
  await settle()
  stop()
  const count = changes.mock.calls.length
  pendingCodex.resolve(codexLimits)
  pendingClaude.resolve(claudeLimits)
  pendingAntigravity.resolve(antigravityLimits)
  await settle()
  expect(changes).toHaveBeenCalledTimes(count)
})

test('keeps prior limits while a seeded watch refreshes account status', async () => {
  const fixture = accountsFixture()
  const pendingLimits = deferred<AnyRateLimits>()
  fixture.rateLimits.mockImplementation(() => pendingLimits.promise)
  const seed: WorkspaceUsageSnapshot = {
    codex: codexLimits, claude: claudeLimits, antigravity: antigravityLimits,
    codexConnected: true, claudeConnected: true, antigravityConnected: true
  }
  const snapshots: WorkspaceUsageSnapshot[] = []
  const stop = watchWorkspaceUsage('work', fixture.api, (next) => snapshots.push(next), seed)
  await settle()
  expect(snapshots.every((snapshot) => snapshot.codex === codexLimits && snapshot.claude === claudeLimits && snapshot.antigravity === antigravityLimits)).toBe(true)
  stop()
})

test('refreshes only the finishing provider and ignores repeated updates and other workspaces', async () => {
  const fixture = accountsFixture()
  const unsubscribe = vi.fn()
  let update!: Parameters<Parameters<typeof startWorkspaceUsage>[2]>[0]
  const stop = startWorkspaceUsage('work', fixture.api, (listener) => {
    update = listener
    return unsubscribe
  })
  try {
    await settle()
    fixture.status.mockClear()
    fixture.rateLimits.mockClear()
    const task = { id: 'one', workspaceId: 'work', agentId: 'claude', status: 'running' } as const
    const other = { ...task, id: 'two', workspaceId: 'personal', agentId: 'codex' }
    for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
      const finished = { tasks: [{ ...task, status }, { ...other, status }] }
      update({ tasks: [task, other] }, { tasks: [] })
      update(finished, { tasks: [task, other] })
      update({ tasks: [...finished.tasks] }, finished)
      await settle()
      expect(fixture.status).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'work', agentId: 'claude' })
      expect(fixture.rateLimits).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'work', agentId: 'claude' })
      fixture.status.mockClear()
      fixture.rateLimits.mockClear()
    }
  } finally {
    stop()
  }
  expect(unsubscribe).toHaveBeenCalledOnce()
})

test('keeps limits cached and starts a fresh check on every workspace opening', async () => {
  const fixture = accountsFixture()
  const open = () => startWorkspaceUsage('shared', fixture.api, () => () => {})
  const close = open()
  await settle()
  close()
  expect(fixture.unsubscribe).toHaveBeenCalledOnce()
  const reopen = open()
  expect(useWorkspaceUsage.getState().shared.codex).toEqual(codexLimits)
  expect(fixture.status).toHaveBeenCalledTimes(6)
  reopen()
})
