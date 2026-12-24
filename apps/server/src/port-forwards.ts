import { randomBytes, timingSafeEqual } from 'node:crypto'
import { connect, type Socket } from 'node:net'
import type { PortForward, PortForwardCreator, PortForwardGrant } from '@anvil/protocol/ports'
import type { TailscaleConnection } from './tailscale'

export const MAX_PORT_FORWARDS = 20

type LoopbackAddress = '127.0.0.1' | '::1'

interface ForwardEntry {
  forward: PortForward
  token: string
  target: LoopbackAddress
  sockets: Set<Socket>
  stopPreview?: () => Promise<void>
}

export interface PortForwardOptions {
  broadcast(channel: string, payload: unknown): void
  tailscale?: Pick<TailscaleConnection, 'status' | 'exposePort' | 'unexposePort'>
  reservedPorts?(): number[]
  probe?(port: number, host: LoopbackAddress): Promise<boolean>
}

export function probePort(port: number, host: string, timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host })
    const finish = (result: boolean): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

function validPort(port: unknown): number {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be an integer between 1 and 65535.')
  }
  return port
}

interface ExposeInput {
  taskId?: string
  label?: string
  createdBy: PortForwardCreator
  publish?: boolean
  stopPreview?: () => Promise<void>
}

export class PortForwardManager {
  private readonly entries = new Map<number, ForwardEntry>()
  private readonly pending = new Map<number, Promise<PortForwardGrant>>()
  private closed = false

  constructor(private readonly options: PortForwardOptions) {}

  list(): PortForward[] {
    const tailscaleActive = this.options.tailscale?.status().tailscaleHttps ?? false
    return [...this.entries.values()]
      .map(({ forward }) => tailscaleActive || !forward.privateUrl ? { ...forward } : this.withoutPrivateUrl(forward))
      .sort((left, right) => left.port - right.port)
  }

  private withoutPrivateUrl(forward: PortForward): PortForward {
    const { privateUrl: _privateUrl, ...rest } = forward
    return rest
  }

  private changed(): void {
    this.options.broadcast('ports:changed', this.list())
  }

  private grant(entry: ForwardEntry): PortForwardGrant {
    const forward = this.list().find((item) => item.port === entry.forward.port) ?? { ...entry.forward }
    return { ...forward, token: entry.token }
  }

  requireForwardable(portValue: number): number {
    const port = validPort(portValue)
    if (this.closed) throw new Error('Anvil server is closing.')
    if ((this.options.reservedPorts?.() ?? []).includes(port)) throw new Error(`Port ${port} belongs to Anvil and cannot be forwarded.`)
    if (!this.entries.has(port) && this.entries.size >= MAX_PORT_FORWARDS) throw new Error(`Anvil forwards at most ${MAX_PORT_FORWARDS} ports. Stop one first.`)
    return port
  }

  async expose(portValue: number, input: ExposeInput): Promise<PortForwardGrant> {
    const port = validPort(portValue)
    if (this.closed) throw new Error('Anvil server is closing.')
    if ((this.options.reservedPorts?.() ?? []).includes(port)) throw new Error(`Port ${port} belongs to Anvil and cannot be forwarded.`)
    if (input.stopPreview) await this.dropStaleForward(port, input)
    const existing = this.entries.get(port)
    if (existing) {
      let changed = false
      if (input.stopPreview) {
        existing.stopPreview = input.stopPreview
        existing.forward.preview = true
        if (input.label) existing.forward.label = input.label
        changed = true
      }
      if (input.label && !existing.forward.label) {
        existing.forward.label = input.label
        changed = true
      }
      if (input.taskId && !existing.forward.taskId) {
        existing.forward.taskId = input.taskId
        changed = true
      }
      if (this.shouldPublish(input) && !existing.forward.privateUrl) {
        await this.publish(existing)
        if (this.entries.get(port) !== existing) throw new Error(`Port ${port} stopped forwarding during setup.`)
        changed = true
      }
      if (changed) this.changed()
      return this.grant(existing)
    }
    const inFlight = this.pending.get(port)
    if (inFlight) {
      const grant = await inFlight
      return input.stopPreview || this.shouldPublish(input) && !grant.privateUrl ? this.expose(port, input) : grant
    }
    if (this.entries.size >= MAX_PORT_FORWARDS) throw new Error(`Anvil forwards at most ${MAX_PORT_FORWARDS} ports. Stop one first.`)
    const created = this.create(port, input).finally(() => { this.pending.delete(port) })
    this.pending.set(port, created)
    return created
  }

  private async listeningAddress(port: number): Promise<LoopbackAddress | undefined> {
    const probe = this.options.probe ?? ((candidate: number, host: LoopbackAddress) => probePort(candidate, host))
    for (const host of ['127.0.0.1', '::1'] as const) if (await probe(port, host)) return host
    return undefined
  }

  private async dropStaleForward(port: number, input: ExposeInput): Promise<void> {
    const target = await this.listeningAddress(port)
    const existing = this.entries.get(port)
    if (!existing) return
    const owner = existing.forward.taskId
    if (existing.target !== target || (owner !== undefined && owner !== input.taskId)) await this.remove(port)
  }

  private shouldPublish(input: ExposeInput): boolean {
    return input.createdBy === 'user' && input.publish === true
  }

  private async create(port: number, input: ExposeInput): Promise<PortForwardGrant> {
    const target = await this.listeningAddress(port)
    if (!target) throw new Error(`Nothing is listening on port ${port} on the server.`)
    if (this.closed) throw new Error('Anvil server is closing.')
    if (this.entries.size >= MAX_PORT_FORWARDS) throw new Error(`Anvil forwards at most ${MAX_PORT_FORWARDS} ports. Stop one first.`)
    const entry: ForwardEntry = {
      forward: {
        port,
        createdBy: input.createdBy,
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.label ? { label: input.label } : {}),
        ...(input.stopPreview ? { preview: true } : {})
      },
      token: randomBytes(32).toString('hex'),
      target,
      sockets: new Set(),
      ...(input.stopPreview ? { stopPreview: input.stopPreview } : {})
    }
    this.entries.set(port, entry)
    if (this.shouldPublish(input)) await this.publish(entry)
    if (this.entries.get(port) !== entry) throw new Error(`Port ${port} stopped forwarding during setup.`)
    this.changed()
    return this.grant(entry)
  }

  private async publish(entry: ForwardEntry): Promise<void> {
    const tailscale = this.options.tailscale
    if (!tailscale?.exposePort) {
      entry.forward.privateUrlError = 'This server cannot publish private URLs.'
      return
    }
    const port = entry.forward.port
    try {
      const privateUrl = await tailscale.exposePort(port, entry.target, () => {
        if (this.entries.get(port) !== entry) return
        delete entry.forward.privateUrl
        entry.forward.privateUrlError = 'Tailscale stopped serving this port.'
        this.changed()
      })
      if (this.entries.get(port) !== entry) {
        if (!this.entries.has(port)) await tailscale.unexposePort?.(port).catch(() => {})
        return
      }
      entry.forward.privateUrl = privateUrl
      delete entry.forward.privateUrlError
    } catch (error) {
      delete entry.forward.privateUrl
      entry.forward.privateUrlError = error instanceof Error ? error.message : String(error)
    }
  }

  verify(port: number, token: string | undefined): LoopbackAddress | undefined {
    const entry = this.entries.get(port)
    if (!entry || !token) return undefined
    const expected = Buffer.from(entry.token)
    const candidate = Buffer.from(token)
    if (expected.length !== candidate.length || !timingSafeEqual(expected, candidate)) return undefined
    return entry.target
  }

  has(port: number): boolean {
    return this.entries.has(port)
  }

  track(port: number, ...sockets: Socket[]): boolean {
    const entry = this.entries.get(port)
    if (!entry) return false
    for (const socket of sockets) {
      entry.sockets.add(socket)
      socket.once('close', () => { entry.sockets.delete(socket) })
    }
    return true
  }

  private async remove(port: number): Promise<boolean> {
    const entry = this.entries.get(port)
    if (!entry) return false
    this.entries.delete(port)
    for (const socket of entry.sockets) socket.destroy()
    entry.sockets.clear()
    await entry.stopPreview?.().catch((error: unknown) => {
      console.warn(`Could not stop the preview on port ${port}:`, error)
    })
    await this.options.tailscale?.unexposePort?.(port).catch((error: unknown) => {
      console.warn(`Could not stop Tailscale serving port ${port}:`, error)
    })
    return true
  }

  async stop(portValue: number): Promise<void> {
    const port = validPort(portValue)
    if (await this.remove(port)) this.changed()
  }

  async stopTask(taskId: string): Promise<void> {
    const ports = [...this.entries.values()].filter((entry) => entry.forward.taskId === taskId).map((entry) => entry.forward.port)
    if (!ports.length) return
    await Promise.all(ports.map((port) => this.remove(port)))
    this.changed()
  }

  async close(): Promise<void> {
    this.closed = true
    await Promise.allSettled([...this.pending.values()])
    await Promise.all([...this.entries.keys()].map((port) => this.remove(port)))
  }
}
