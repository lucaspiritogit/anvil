import type { Task } from '@anvil/protocol/types'

type ProviderSession = Pick<Task, 'sessionId' | 'sessionTurns' | 'contextUsed' | 'contextSize' | 'contextCompactionError'>

export function resetProviderSession(sessionId?: string): ProviderSession {
  return { sessionId, sessionTurns: 0, contextUsed: null, contextSize: null, contextCompactionError: null }
}

export function beginProviderTurn(current: ProviderSession, options: { newWorker: boolean; conversation: boolean; fresh: boolean }) {
  const patch: ProviderSession = options.newWorker ? resetProviderSession() : {}
  if (options.conversation) patch.sessionTurns = (current.sessionTurns ?? 0) + 1
  return {
    resumeSessionId: options.fresh || options.newWorker ? undefined : current.sessionId,
    patch,
    rollback(latest: ProviderSession): ProviderSession {
      const saved = options.fresh || options.newWorker ? current : latest
      return {
        sessionId: saved.sessionId, sessionTurns: current.sessionTurns,
        contextUsed: saved.contextUsed, contextSize: saved.contextSize,
        contextCompactionError: options.newWorker ? current.contextCompactionError : latest.contextCompactionError
      }
    }
  }
}
