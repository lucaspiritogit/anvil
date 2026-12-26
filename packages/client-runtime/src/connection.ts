import { createSubscriptions } from './subscriptions'

const RECONNECT_DELAY = 2_000
const CLOSED = 2

export function createConnection(url: string, onReady: () => void, onFailure: (message: string) => void, onBuildChanged: () => void) {
  const subscriptions = createSubscriptions()
  let events: EventSource
  let generation = 0
  let disposed = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let hasBeenReady = false
  let serverBuild: string | undefined
  const connect = (): void => {
    clearTimeout(retry)
    events = new EventSource(`${url}/events`)
    const current = events
    events.onopen = () => {
      if (disposed || events !== current) return
      const attempt = ++generation
      void fetch(`${url}/health`).then(async (response) => {
        const health = await response.json() as { ok?: boolean; build?: unknown }
        if (!response.ok || health.ok !== true) throw new Error('Anvil server is unavailable')
        if (!disposed && attempt === generation && current.readyState === EventSource.OPEN) {
          if (typeof health.build === 'string') {
            if (serverBuild !== undefined && serverBuild !== health.build) {
              onBuildChanged()
              return
            }
            serverBuild = health.build
          }
          hasBeenReady = true
          onReady()
        }
      }).catch((error: Error) => {
        if (!disposed && attempt === generation) onFailure(error.message)
      })
    }
    events.onerror = () => {
      if (disposed || events !== current) return
      generation++
      if (hasBeenReady) onFailure('Disconnected from Anvil server. Reconnecting…')
      if (current.readyState === CLOSED) {
        clearTimeout(retry)
        retry = setTimeout(connect, RECONNECT_DELAY)
      }
    }
    events.onmessage = (event) => {
      if (disposed || events !== current) return
      const { channel, payload } = JSON.parse(event.data) as { channel: string; payload: unknown }
      subscriptions.emit(channel, payload)
    }
  }
  connect()
  return {
    subscribe: subscriptions.subscribe,
    reconnect(): void {
      if (disposed) return
      generation++
      events.close()
      hasBeenReady = false
      serverBuild = undefined
      connect()
    },
    close(): void {
      if (disposed) return
      disposed = true
      clearTimeout(retry)
      events.close()
      subscriptions.clear()
    }
  }
}
