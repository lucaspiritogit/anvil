import type { AnvilApi } from '@anvil/client-api'
import type { AntigravityRateLimits, ClaudeRateLimits, CodexRateLimits, WorkspaceAgentAccount } from '@anvil/protocol/types'
import type { ProviderLimit, ProviderLimitsData } from './components/ProviderLimits'

export interface WorkspaceUsageSnapshot {
  codex: CodexRateLimits | null
  claude: ClaudeRateLimits | null
  antigravity: AntigravityRateLimits | null
  codexConnected: boolean
  claudeConnected: boolean
  antigravityConnected: boolean
}

export function emptyWorkspaceUsage(): WorkspaceUsageSnapshot {
  return { codex: null, claude: null, antigravity: null, codexConnected: false, claudeConnected: false, antigravityConnected: false }
}

function resetLabels(timestamp: number | null, now: number): { value: string; reset: string | null } {
  if (timestamp === null || !Number.isFinite(timestamp)) return { value: 'Reset time unavailable', reset: null }
  const remainingMilliseconds = timestamp * 1000 - now
  if (!Number.isFinite(remainingMilliseconds)) return { value: 'Reset time unavailable', reset: null }
  if (remainingMilliseconds <= 0) return { value: 'Resetting now', reset: 'now' }
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  const unit = remainingMilliseconds >= day ? 'day' : remainingMilliseconds >= hour ? 'hour' : 'minute'
  const duration = unit === 'day' ? day : unit === 'hour' ? hour : minute
  const count = Math.ceil(remainingMilliseconds / duration)
  return { value: `Resets in ${count} ${unit}${count === 1 ? '' : 's'}`, reset: `${count}${unit[0]}` }
}

function limitRow(label: string, shortLabel: string, limit: { usedPercent: number; resetsAt: number | null } | null, now: number): ProviderLimit {
  if (!limit || !Number.isFinite(limit.usedPercent)) return { label, shortLabel, value: 'Unavailable', reset: null, remainingPercent: null }
  return {
    label,
    shortLabel,
    ...resetLabels(limit.resetsAt, now),
    remainingPercent: Math.max(0, Math.min(100, 100 - limit.usedPercent))
  }
}

export function workspaceUsageProviders(snapshot: WorkspaceUsageSnapshot, now: number = Date.now()): ProviderLimitsData[] {
  const providers: ProviderLimitsData[] = []
  const codex = snapshot.codex?.rateLimitsByLimitId?.codex ?? snapshot.codex?.rateLimits
  const weekly = codex?.secondary ?? codex?.primary ?? null
  if (snapshot.codexConnected) {
    providers.push({
      id: 'codex', name: 'ChatGPT', company: 'OpenAI', ariaLabel: 'Codex usage limits',
      rows: [{ id: 'default', limits: [limitRow('Weekly', 'week', weekly, now)] }]
    })
  }
  if (snapshot.claudeConnected) {
    providers.push({
      id: 'claude', name: 'Claude', company: 'Anthropic', ariaLabel: 'Claude usage limits',
      rows: [{
        id: 'default',
        limits: [
          ...(snapshot.claude?.noFiveHourWindow ? [] : [limitRow('5 hours', '5h', snapshot.claude?.fiveHour ?? null, now)]),
          limitRow('Current week (all models)', 'week', snapshot.claude?.weeklyAll ?? null, now),
          limitRow('Current week (Fable)', 'fable', snapshot.claude?.weeklyFable ?? null, now)
        ]
      }]
    })
  }
  if (snapshot.antigravityConnected) {
    providers.push({
      id: 'antigravity', name: 'Antigravity', company: 'Antigravity', ariaLabel: 'Antigravity usage limits',
      rows: [
        {
          id: 'google',
          label: 'Google',
          limits: [
            limitRow('Google 5 hours', '5h', snapshot.antigravity?.google?.fiveHour ?? null, now),
            limitRow('Google weekly', 'week', snapshot.antigravity?.google?.weekly ?? null, now)
          ]
        },
        {
          id: 'claude',
          label: 'Claude',
          limits: [
            limitRow('Claude 5 hours', '5h', snapshot.antigravity?.claude?.fiveHour ?? null, now),
            limitRow('Claude weekly', 'week', snapshot.antigravity?.claude?.weekly ?? null, now)
          ]
        }
      ]
    })
  }
  return providers
}

export function watchWorkspaceUsage(
  workspaceId: string,
  accounts: Pick<AnvilApi['accounts'], 'status' | 'rateLimits' | 'onChanged'>,
  onChange: (snapshot: WorkspaceUsageSnapshot) => void,
  initial: WorkspaceUsageSnapshot = emptyWorkspaceUsage()
): () => void {
  let active = true
  let codexRequest = 0
  let claudeRequest = 0
  let antigravityRequest = 0
  let snapshot = initial
  const publish = (patch: Partial<WorkspaceUsageSnapshot>): void => {
    if (!active) return
    snapshot = { ...snapshot, ...patch }
    onChange(snapshot)
  }
  const loadCodexLimits = (request: number): void => {
    void accounts.rateLimits({ workspaceId, agentId: 'codex' }).then((codex) => {
      if (active && request === codexRequest) publish({ codex })
    }).catch(() => {
      if (active && request === codexRequest) publish({ codex: null })
    })
  }
  const applyCodexAccount = (account: WorkspaceAgentAccount, request: number): void => {
    if (!active || request !== codexRequest) return
    const connected = account.status === 'connected' && account.accounts.some((label) => /^ChatGPT(?:[: ]|$)/.test(label))
    if (!connected) {
      publish({ codexConnected: false, codex: null })
      return
    }
    publish({ codexConnected: true })
    loadCodexLimits(request)
  }
  const loadCodex = (): void => {
    const request = ++codexRequest
    void accounts.status({ workspaceId, agentId: 'codex' }).then((account) => {
      applyCodexAccount(account, request)
    }).catch(() => {
      if (active && request === codexRequest) publish({ codexConnected: false, codex: null })
    })
  }
  const loadClaudeLimits = (request: number): void => {
    void accounts.rateLimits({ workspaceId, agentId: 'claude' }).then((claude) => {
      if (active && request === claudeRequest) publish({ claude })
    }).catch(() => {
      if (active && request === claudeRequest) publish({ claude: null })
    })
  }
  const applyClaudeAccount = (account: WorkspaceAgentAccount, request: number): void => {
    if (!active || request !== claudeRequest) return
    if (account.status !== 'connected') {
      publish({ claudeConnected: false, claude: null })
      return
    }
    publish({ claudeConnected: true })
    loadClaudeLimits(request)
  }
  const loadClaude = (): void => {
    const request = ++claudeRequest
    void accounts.status({ workspaceId, agentId: 'claude' }).then((account) => {
      applyClaudeAccount(account, request)
    }).catch(() => {
      if (active && request === claudeRequest) publish({ claudeConnected: false, claude: null })
    })
  }
  const loadAntigravityLimits = (request: number): void => {
    void accounts.rateLimits({ workspaceId, agentId: 'antigravity' }).then((antigravity) => {
      if (active && request === antigravityRequest) publish({ antigravity })
    }).catch(() => {
      if (active && request === antigravityRequest) publish({ antigravity: null })
    })
  }
  const applyAntigravityAccount = (account: WorkspaceAgentAccount, request: number): void => {
    if (!active || request !== antigravityRequest) return
    if (account.status !== 'connected') {
      publish({ antigravityConnected: false, antigravity: null })
      return
    }
    publish({ antigravityConnected: true })
    loadAntigravityLimits(request)
  }
  const loadAntigravity = (): void => {
    const request = ++antigravityRequest
    void accounts.status({ workspaceId, agentId: 'antigravity' }).then((account) => {
      applyAntigravityAccount(account, request)
    }).catch(() => {
      if (active && request === antigravityRequest) publish({ antigravityConnected: false, antigravity: null })
    })
  }
  const off = accounts.onChanged((account) => {
    if (account.workspaceId !== workspaceId) return
    if (account.agentId === 'codex') applyCodexAccount(account, ++codexRequest)
    if (account.agentId === 'claude') applyClaudeAccount(account, ++claudeRequest)
    if (account.agentId === 'antigravity') applyAntigravityAccount(account, ++antigravityRequest)
  })
  onChange(snapshot)
  loadCodex()
  loadClaude()
  loadAntigravity()
  const timer = setInterval(() => {
    loadCodex()
    loadClaude()
    loadAntigravity()
  }, 60_000)
  return () => {
    active = false
    clearInterval(timer)
    off()
  }
}

type UsageAccounts = Pick<AnvilApi['accounts'], 'status' | 'rateLimits' | 'onChanged'>

interface SharedWorkspaceUsage {
  snapshot: WorkspaceUsageSnapshot | null
  listeners: Set<(snapshot: WorkspaceUsageSnapshot) => void>
  stop: (() => void) | null
  idle: ReturnType<typeof setTimeout> | null
}

const WORKSPACE_USAGE_LINGER_MS = 60_000
const sharedUsage = new Map<string, SharedWorkspaceUsage>()

export function cachedWorkspaceUsage(workspaceId: string): WorkspaceUsageSnapshot | null {
  return sharedUsage.get(workspaceId)?.snapshot ?? null
}

export function subscribeWorkspaceUsage(
  workspaceId: string,
  accounts: UsageAccounts,
  listener: (snapshot: WorkspaceUsageSnapshot) => void,
  lingerMs: number = WORKSPACE_USAGE_LINGER_MS
): () => void {
  let entry = sharedUsage.get(workspaceId)
  if (!entry) {
    entry = { snapshot: null, listeners: new Set(), stop: null, idle: null }
    sharedUsage.set(workspaceId, entry)
  }
  const shared = entry
  if (shared.idle) {
    clearTimeout(shared.idle)
    shared.idle = null
  }
  shared.listeners.add(listener)
  if (shared.snapshot) listener(shared.snapshot)
  if (!shared.stop) {
    shared.stop = watchWorkspaceUsage(workspaceId, accounts, (snapshot) => {
      shared.snapshot = snapshot
      for (const notify of shared.listeners) notify(snapshot)
    }, shared.snapshot ?? emptyWorkspaceUsage())
  }
  return () => {
    shared.listeners.delete(listener)
    if (shared.listeners.size || shared.idle) return
    shared.idle = setTimeout(() => {
      shared.idle = null
      if (shared.listeners.size) return
      shared.stop?.()
      shared.stop = null
    }, lingerMs)
  }
}
