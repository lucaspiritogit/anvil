import { randomUUID } from 'node:crypto'
import { BROWSER_HOST_POLL_MS, type BrowserHostAnswer, type BrowserHostCall } from '@anvil/protocol/browser-host'
import type { BrowserToolResult } from '@anvil/protocol/browser-tools'

export const BROWSER_UNAVAILABLE = 'The browser is unavailable because no Anvil desktop app is connected to this machine. Continue without it.'

interface Host {
  queue: BrowserHostCall[]
  deliver?: () => void
  signal?: AbortSignal
  expiry?: NodeJS.Timeout
}

interface PendingCall {
  hostId: string
  resolve(result: BrowserToolResult): void
  reject(error: Error): void
  timeout: NodeJS.Timeout
}

/**
 * Desktop apps long-poll for browser calls, so the server never connects to them.
 * A task stays with the desktop that opened its browser while that desktop is connected.
 * Other tasks use the desktop that connected last.
 */
export class RemoteBrowserHosts {
  private readonly hosts = new Map<string, Host>()
  private readonly taskHosts = new Map<string, string>()
  private readonly pending = new Map<string, PendingCall>()
  private closed = false

  constructor(private readonly options: { pollMs?: number; graceMs?: number; callMs?: number } = {}) {}

  poll(hostId: string, signal?: AbortSignal): Promise<BrowserHostCall[]> {
    if (this.closed) return Promise.reject(new Error('Browser tools are closed'))
    let host = this.hosts.get(hostId)
    if (!host) {
      host = { queue: [] }
      this.hosts.set(hostId, host)
    }
    const current = host
    current.deliver?.()
    clearTimeout(current.expiry)
    current.signal = signal
    // A response can still be lost after it is handed over, so this outlives the poll.
    const aborted = (): void => {
      if (this.hosts.get(hostId) !== current || current.signal !== signal) return
      current.deliver?.()
      this.disconnect(hostId)
    }
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer)
        current.deliver = undefined
        current.expiry = setTimeout(() => this.disconnect(hostId), this.options.graceMs ?? 5_000)
        resolve(current.queue.splice(0))
      }
      const timer = setTimeout(finish, this.options.pollMs ?? BROWSER_HOST_POLL_MS)
      current.deliver = finish
      if (signal?.aborted) aborted()
      else {
        signal?.addEventListener('abort', aborted, { once: true })
        if (current.queue.length) finish()
      }
    })
  }

  answer({ hostId, requestId, result }: BrowserHostAnswer): void {
    const pending = this.pending.get(requestId)
    if (pending?.hostId !== hostId) return
    this.settle(requestId)
    pending.resolve(result)
  }

  call(taskId: string, title: string, name: string, args: Record<string, unknown>): Promise<BrowserToolResult> {
    const hostId = this.taskHosts.get(taskId) ?? [...this.hosts.keys()].at(-1)
    const host = hostId ? this.hosts.get(hostId) : undefined
    if (!hostId || !host) return Promise.reject(new Error(BROWSER_UNAVAILABLE))
    this.taskHosts.set(taskId, hostId)
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.settle(requestId)
        host.queue = host.queue.filter((call) => call.requestId !== requestId)
        reject(new Error('The Anvil desktop app did not answer the browser call in time.'))
      }, this.options.callMs ?? 50_000)
      this.pending.set(requestId, { hostId, resolve, reject, timeout })
      host.queue.push({ requestId, taskId, title, name, arguments: args })
      host.deliver?.()
    })
  }

  forgetTask(taskId: string): void {
    this.taskHosts.delete(taskId)
  }

  private settle(requestId: string): void {
    clearTimeout(this.pending.get(requestId)?.timeout)
    this.pending.delete(requestId)
  }

  private disconnect(hostId: string): void {
    clearTimeout(this.hosts.get(hostId)?.expiry)
    this.hosts.delete(hostId)
    for (const [taskId, owner] of this.taskHosts) if (owner === hostId) this.taskHosts.delete(taskId)
    for (const [requestId, pending] of this.pending) {
      if (pending.hostId !== hostId) continue
      this.settle(requestId)
      pending.reject(new Error('The browser is unavailable because the Anvil desktop app disconnected.'))
    }
  }

  close(): void {
    this.closed = true
    for (const [hostId, host] of this.hosts) {
      host.deliver?.()
      this.disconnect(hostId)
    }
  }
}
