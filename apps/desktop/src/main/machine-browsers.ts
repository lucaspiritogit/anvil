import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { BROWSER_HOST_POLL_MS, isBrowserHostCall, type BrowserHostCall } from '@anvil/protocol/browser-host'
import { browserKey } from '@anvil/protocol/browser-observation'
import type { BrowserToolResult } from '@anvil/protocol/browser-tools'
import type { BrowserSessionManager } from './browser-sessions'
import { runBrowserTool } from './browser-tools'

const RETRY_MS = 2_000
const UNSUPPORTED_RETRY_MS = 60_000

function post(url: string, channel: string, input: unknown, signal: AbortSignal, timeoutMs: number): Promise<Response> {
  return fetch(`${url}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, input }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  })
}

export function connectBrowserHost(url: string, run: (call: BrowserHostCall, signal: AbortSignal) => Promise<BrowserToolResult>): () => void {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const hostId = randomBytes(16).toString('hex')
  const answer = async (call: BrowserHostCall): Promise<void> => {
    const result = await run(call, signal)
    if (signal.aborted) return
    const send = async (value: BrowserToolResult): Promise<boolean> => {
      const response = await post(url, 'browser-host:answer', { hostId, requestId: call.requestId, result: value }, signal, 30_000)
      await response.body?.cancel()
      return response.ok
    }
    if (!await send(result)) await send({ isError: true, content: [{ type: 'text', text: 'The server refused the browser result.' }] })
  }
  void (async () => {
    while (!signal.aborted) {
      let pause = RETRY_MS
      try {
        const response = await post(url, 'browser-host:poll', { hostId }, signal, BROWSER_HOST_POLL_MS + 10_000)
        const calls: unknown = await response.json()
        if (response.ok && Array.isArray(calls)) {
          pause = 0
          for (const call of calls) if (isBrowserHostCall(call)) void answer(call).catch(() => {})
        } else if (response.status === 400) {
          // Servers from before this channel existed reject it as unknown.
          pause = UNSUPPORTED_RETRY_MS
        }
      } catch {}
      if (pause) await delay(pause, undefined, { signal }).catch(() => {})
    }
  })()
  return () => lifetime.abort()
}

/** Offers this computer's browser to every added machine. */
export class MachineBrowsers {
  private readonly links = new Map<string, () => void>()

  constructor(private readonly manager: BrowserSessionManager) {}

  connect(url: string, machineId?: string): () => void {
    return connectBrowserHost(url, async (call, signal) => {
      const key = browserKey(call.taskId, machineId)
      const result = await runBrowserTool(this.manager, { taskId: key, title: call.title }, call.name, call.arguments)
      if (signal.aborted) this.manager.close(key)
      return result
    })
  }

  sync(machines: Iterable<[id: string, url: string]>): void {
    const wanted = new Map(machines)
    for (const [id, stop] of this.links) {
      if (wanted.has(id)) continue
      stop()
      this.links.delete(id)
      this.manager.closeMachine(id)
    }
    for (const [id, url] of wanted) if (!this.links.has(id)) this.links.set(id, this.connect(url, id))
  }

  close(): void {
    this.sync([])
  }
}
