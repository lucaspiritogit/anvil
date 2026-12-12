import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { PortForward } from '@anvil/protocol/ports'

export interface PortToolConnection {
  url: string
  headers: Record<string, string>
  close(): void
}

export interface PortToolResult {
  port: number
  localUrl: string
  privateUrl?: string
  note: string
}

export type PortExposer = (taskId: string, port: number, label?: string) => Promise<PortForward>

interface Owner {
  taskId: string
  active: boolean
  turn: number
}

export const PORT_TOOLS: Tool[] = [{
  name: 'expose_port',
  description: 'Make a server you started on this machine reachable from the user\'s computer. Call it after the server is listening, then give the user the returned URLs instead of a bare localhost address.',
  inputSchema: {
    type: 'object',
    properties: {
      port: { type: 'integer', minimum: 1, maximum: 65535, description: 'TCP port the server listens on.' },
      label: { type: 'string', maxLength: 80, description: 'Short name for what runs on the port, such as "Vite dev server".' }
    },
    required: ['port'],
    additionalProperties: false
  }
}]

export function portToolArguments(input: unknown): { port: number; label?: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object')
  const args = input as Record<string, unknown>
  for (const key of Object.keys(args)) if (key !== 'port' && key !== 'label') throw new Error(`Unsupported argument: ${key}`)
  const { port, label } = args
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('port must be an integer between 1 and 65535')
  if (label !== undefined && (typeof label !== 'string' || label.length > 80 || /[\x00-\x1f\x7f]/.test(label))) {
    throw new Error('label must be at most 80 printable characters')
  }
  return { port, ...(label?.trim() ? { label: label.trim() } : {}) }
}

export function portToolResult(forward: PortForward): PortToolResult {
  const localUrl = `http://localhost:${forward.port}`
  const keepRunning = 'Keep the server process running in a terminal session; the URLs stop working when it exits.'
  const desktop = `The user can open ${localUrl} from the Anvil desktop app, which tunnels it when Anvil runs on another machine.`
  const note = forward.privateUrl
    ? `${keepRunning} ${desktop} Anyone on the user's tailnet can also open ${forward.privateUrl}. Dev servers that check the Host header (for example Vite server.allowedHosts) must allow the ${new URL(forward.privateUrl).hostname} host.`
    : `${keepRunning} ${desktop} Only the user can publish a private tailnet URL, from the Ports menu in the task header.`
  return {
    port: forward.port,
    localUrl,
    ...(forward.privateUrl ? { privateUrl: forward.privateUrl } : {}),
    note
  }
}

export class PortToolServer {
  private readonly owners = new Map<string, Owner>()
  private server?: ServerType
  private starting?: Promise<string>
  private closed = false

  port(): number | undefined {
    const address = this.server?.listening ? this.server.address() : undefined
    return address && typeof address === 'object' ? address.port : undefined
  }

  constructor(private readonly expose: PortExposer) {}

  private start(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Port tools are closed'))
    this.starting ??= this.listen().catch((error) => {
      this.starting = undefined
      throw error
    })
    return this.starting
  }

  private async listen(): Promise<string> {
    const [{ Server }, { WebStandardStreamableHTTPServerTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
      import('@modelcontextprotocol/sdk/server/index.js'),
      import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'),
      import('@modelcontextprotocol/sdk/types.js')
    ])
    if (this.closed) throw new Error('Port tools are closed')
    const app = new Hono<{ Bindings: HttpBindings }>()
    app.use('*', async (context, next) => {
      const owner = this.owners.get(context.req.header('authorization') ?? '')
      if (!owner?.active || context.req.header('origin') || context.env.incoming.url !== '/mcp') return context.body(null, 403)
      if (context.req.method !== 'POST') {
        context.header('Allow', 'POST')
        return context.body(null, 405)
      }
      await next()
    })
    app.post('/mcp', async (context) => {
      const authorization = context.req.header('authorization') ?? ''
      const owner = this.owners.get(authorization)
      if (!owner?.active) return context.body(null, 403)
      const turn = owner.turn
      const protocol = new Server({ name: 'anvil_ports', version: '1.0.0' }, { capabilities: { tools: {} } })
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: PORT_TOOLS }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        try {
          if (this.closed || !owner.active || owner.turn !== turn || this.owners.get(authorization) !== owner) throw new Error('Agent turn has ended')
          if (params.name !== 'expose_port') throw new Error('Unknown port tool')
          const { port, label } = portToolArguments(params.arguments ?? {})
          const forward = await this.expose(owner.taskId, port, label)
          return { content: [{ type: 'text', text: JSON.stringify(portToolResult(forward)) }] }
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
        }
      })
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      context.env.outgoing.once('close', () => { void protocol.close() })
      await protocol.connect(transport)
      return transport.handleRequest(context.req.raw)
    })
    app.onError((_, context) => context.body(null, 500))
    const server = createAdaptorServer({ fetch: app.fetch, overrideGlobalObjects: false })
    this.server = server
    return new Promise<string>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject)
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('Port tools did not bind'))
          return
        }
        resolve(`http://127.0.0.1:${address.port}/mcp`)
      })
    })
  }

  async open(taskId: string): Promise<PortToolConnection> {
    const url = await this.start()
    if (this.closed) throw new Error('Port tools are closed')
    let entry = [...this.owners.entries()].find(([, owner]) => owner.taskId === taskId && !owner.active)
    if (!entry) {
      entry = [`Bearer ${randomBytes(32).toString('hex')}`, { taskId, active: false, turn: 0 }]
      this.owners.set(...entry)
    }
    const [authorization, owner] = entry
    owner.active = true
    owner.turn++
    let released = false
    return {
      url,
      headers: { Authorization: authorization },
      close: () => {
        if (released) return
        released = true
        owner.active = false
      }
    }
  }

  forgetTask(taskId: string): void {
    for (const [authorization, owner] of this.owners) if (owner.taskId === taskId) this.owners.delete(authorization)
  }

  async close(): Promise<void> {
    this.closed = true
    this.owners.clear()
    await this.starting?.catch(() => {})
    const server = this.server
    if (server?.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        if ('closeAllConnections' in server) server.closeAllConnections()
      })
    }
  }
}
