import type { AnvilApi } from '@anvil/client-api'
import type { AgentAccountTarget, AgentRateLimitTarget, AgentRateLimitsByAgent, WorkspaceAgentAccount } from '@anvil/protocol/types'

export function fixtureAccounts(name: (id: string) => string, busy: boolean, claudeWeeklyOnly = false): AnvilApi['accounts'] {
  const states = new Map<string, WorkspaceAgentAccount>()
  const listeners = new Set<(state: WorkspaceAgentAccount) => void>()
  const key = (target: AgentAccountTarget): string => JSON.stringify([target.workspaceId, target.agentId])
  const current = (target: AgentAccountTarget): WorkspaceAgentAccount => states.get(key(target)) ?? {
    workspaceId: target.workspaceId, agentId: target.agentId, workspaceName: name(target.workspaceId), busy,
    ...(claudeWeeklyOnly && target.agentId === 'claude'
      ? { status: 'connected' as const, accounts: ['Claude: fixture@example.test (pro)'] }
      : { status: 'signed-out' as const, accounts: [] })
  }
  const publish = (state: WorkspaceAgentAccount): WorkspaceAgentAccount => {
    states.set(key(state), state)
    listeners.forEach((listener) => listener(state))
    return state
  }
  window.addEventListener('fixture:account-complete', (event) => {
    const { workspaceId, agentId, success, method } = (event as CustomEvent<AgentAccountTarget & { success: boolean; method?: string }>).detail
    const state = current({ workspaceId, agentId })
    if (state.status !== 'pending') return
    publish({ ...state, status: success ? 'connected' : 'error', sessionId: undefined, terminalSessionId: undefined,
      accounts: success ? [agentId === 'codex' ? 'ChatGPT: fixture@example.test (plus)' : agentId === 'claude' ? 'Claude: fixture@example.test (max)' : agentId === 'antigravity' ? 'Google account' : method === 'api' ? 'OpenAI: API key' : 'OpenAI: subscription'] : [], message: success ? undefined : 'Sign-in failed. Retry the connection.' })
  })
  return {
    status: async (target) => current(target),
    rateLimits: async <Agent extends keyof AgentRateLimitsByAgent>(target: AgentRateLimitTarget<Agent>): Promise<AgentRateLimitsByAgent[Agent]> => {
      const resetsAt = Math.floor(Date.now() / 1000)
      const providers: AgentRateLimitsByAgent = {
        codex: {
          rateLimits: {
            limitId: 'codex', limitName: null,
            primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: resetsAt + 3600 },
            secondary: { usedPercent: 26, windowDurationMins: 10_080, resetsAt: resetsAt + 86_400 },
            rateLimitReachedType: null
          }
        },
        claude: claudeWeeklyOnly ? {
          fiveHour: null,
          weeklyAll: { usedPercent: 26, resetsAt: resetsAt + 86_400 },
          weeklyFable: { usedPercent: 12, resetsAt: resetsAt + 86_400 },
          noFiveHourWindow: true
        } : {
          fiveHour: { usedPercent: 18, resetsAt: resetsAt + 3600 },
          weeklyAll: { usedPercent: 26, resetsAt: resetsAt + 86_400 },
          weeklyFable: { usedPercent: 12, resetsAt: resetsAt + 86_400 }
        },
        antigravity: {
          google: {
            fiveHour: { usedPercent: 24, resetsAt: resetsAt + 14_400 },
            weekly: { usedPercent: 7, resetsAt: resetsAt + 604_800 }
          },
          claude: {
            fiveHour: { usedPercent: 15, resetsAt: resetsAt + 10_800 },
            weekly: { usedPercent: 32, resetsAt: resetsAt + 518_400 }
          }
        }
      }
      return providers[target.agentId]
    },
    onChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    connect: async (input) => {
      const state = current(input)
      if (busy) return { ...state, status: 'busy', message: 'Wait for active work in this workspace.' }
      if (input.method === 'apiKey') {
        return publish({ ...state, status: input.apiKey === 'fixture-fail' ? 'error' : 'connected',
          accounts: input.apiKey === 'fixture-fail' ? [] : ['API key'], message: input.apiKey === 'fixture-fail' ? 'Account operation failed. Retry the connection.' : undefined })
      }
      const sessionId = crypto.randomUUID()
      const deviceAuth = input.agentId === 'codex' && input.method === 'deviceAuth'
      return publish({ ...state, status: 'pending', sessionId, terminalSessionId: input.agentId === 'claude' || input.agentId === 'antigravity' || deviceAuth ? `auth-${sessionId}` : undefined,
        ...(input.agentId === 'antigravity' ? { authAction: 'sign-in' as const } : {}),
        ...(input.agentId === 'codex' && input.method === 'chatgpt' ? { authUrl: 'https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=fixture' } : {}),
        message: deviceAuth ? 'Complete Codex sign-in in the terminal panel: open the link and enter the one-time code.' : 'Complete the native sign-in for this workspace.' })
    },
    cancel: async (input) => {
      const state = current(input)
      if (input.sessionId !== state.sessionId) return state
      return publish({ ...state, status: 'cancelled', sessionId: undefined, terminalSessionId: undefined, message: 'Connection cancelled.' })
    },
    completeCodexCallback: async (input) => {
      const state = current(input)
      if (state.status !== 'pending' || input.sessionId !== state.sessionId) return { error: 'This sign-in is no longer waiting for a browser address. Start the connection again.' }
      const url = new URL(input.callbackUrl)
      if (url.searchParams.get('state') !== 'fixture') return { error: 'This address belongs to a different sign-in. Use the newest browser tab, or start the connection again.' }
      publish({ ...state, status: 'connected', sessionId: undefined, authUrl: undefined, accounts: ['ChatGPT: fixture@example.test (plus)'], message: undefined })
      return {}
    },
    disconnect: async (target) => publish({ ...current(target), status: 'signed-out', accounts: [], sessionId: undefined })
  }
}
