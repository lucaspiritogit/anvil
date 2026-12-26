import { createServer, type Server, type Socket } from 'node:net'
import { request as httpRequest, type ClientRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { PORT_FORWARD_PATH, PORT_FORWARD_PROTOCOL } from '@anvil/protocol/ports'

interface Tunnel {
  server: Server
  localPort: number
  token: string
  sockets: Set<Socket>
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error): void => { reject(error) }
    server.once('error', failed)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', failed)
      const address = server.address()
      if (!address || typeof address === 'string') reject(new Error('Port tunnel did not bind'))
      else resolve(address.port)
    })
  })
}

export class PortTunnels {
  private url?: string
  private readonly tunnels = new Map<number, Tunnel>()
  private readonly pending = new Map<number, Promise<Tunnel>>()
  private generation = 0

  setServer(url: string | undefined): void {
    if (url === this.url) return
    this.closeAll()
    this.url = url
  }

  server(): string | undefined {
    return this.url
  }

  localPort(remotePort: number): number | undefined {
    return this.url ? this.tunnels.get(remotePort)?.localPort : remotePort
  }

  remotePort(localPort: number): number | undefined {
    for (const [remotePort, tunnel] of this.tunnels) if (tunnel.localPort === localPort) return remotePort
    return undefined
  }

  async forward(remotePort: number, token: string): Promise<number> {
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new Error('Port must be between 1 and 65535')
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Port forward token is invalid')
    if (!this.url) return remotePort
    const existing = this.tunnels.get(remotePort)
    if (existing) {
      existing.token = token
      return existing.localPort
    }
    let pending = this.pending.get(remotePort)
    if (!pending) {
      pending = this.open(remotePort, token).finally(() => { this.pending.delete(remotePort) })
      this.pending.set(remotePort, pending)
    }
    const tunnel = await pending
    tunnel.token = token
    return tunnel.localPort
  }

  private async open(remotePort: number, token: string): Promise<Tunnel> {
    const generation = this.generation
    const tunnel: Tunnel = { server: createServer(), localPort: 0, token, sockets: new Set() }
    tunnel.server.on('connection', (socket) => { this.connect(remotePort, tunnel, socket) })
    try {
      tunnel.localPort = await listen(tunnel.server, remotePort)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' && (error as NodeJS.ErrnoException).code !== 'EACCES') throw error
      tunnel.localPort = await listen(tunnel.server, 0)
    }
    if (generation !== this.generation || !this.url) {
      tunnel.server.close()
      throw new Error('The Anvil server changed while opening the port tunnel')
    }
    this.tunnels.set(remotePort, tunnel)
    return tunnel
  }

  private connect(remotePort: number, tunnel: Tunnel, client: Socket): void {
    const url = this.url
    if (!url || this.tunnels.get(remotePort) !== tunnel) {
      client.destroy()
      return
    }
    tunnel.sockets.add(client)
    client.pause()
    const target = new URL(`${PORT_FORWARD_PATH}${remotePort}`, url)
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest
    let request: ClientRequest
    try {
      request = send(target, {
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: PORT_FORWARD_PROTOCOL,
          Authorization: `Bearer ${tunnel.token}`
        }
      })
    } catch {
      client.destroy()
      return
    }
    const closeClient = (): void => {
      tunnel.sockets.delete(client)
      client.destroy()
    }
    client.once('error', closeClient)
    client.once('close', () => {
      tunnel.sockets.delete(client)
      request.destroy()
    })
    request.once('error', closeClient)
    request.once('response', (response) => {
      response.resume()
      closeClient()
      if ((response.statusCode === 401 || response.statusCode === 404) && this.tunnels.get(remotePort) === tunnel) this.stop(remotePort)
    })
    request.once('upgrade', (_response, upstream: Socket, head: Buffer) => {
      if (client.destroyed || this.tunnels.get(remotePort) !== tunnel) {
        upstream.destroy()
        closeClient()
        return
      }
      tunnel.sockets.add(upstream)
      const close = (): void => {
        tunnel.sockets.delete(upstream)
        upstream.destroy()
        closeClient()
      }
      upstream.once('error', close)
      upstream.once('close', close)
      client.once('close', close)
      if (head.length) client.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
      client.resume()
    })
    request.end()
  }

  stop(remotePort: number): void {
    const tunnel = this.tunnels.get(remotePort)
    this.tunnels.delete(remotePort)
    if (!tunnel) return
    tunnel.server.close()
    for (const socket of tunnel.sockets) socket.destroy()
    tunnel.sockets.clear()
  }

  retain(remotePorts: number[]): void {
    const keep = new Set(remotePorts)
    for (const port of [...this.tunnels.keys()]) if (!keep.has(port)) this.stop(port)
  }

  closeAll(): void {
    this.generation++
    for (const port of [...this.tunnels.keys()]) this.stop(port)
  }
}
