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

export interface PreviewRequest {
  command: string
  port: number
  label?: string
}

export type PreviewStarter = (owner: { taskId: string; cwd: string; isCurrent(): boolean }, request: PreviewRequest) => Promise<PortForward>

export interface PortToolAccess {
  /** Directory previews run in. Omitted when the turn may not start processes. */
  previewCwd?: string
}

interface Owner {
  taskId: string
  active: boolean
  turn: number
  previewCwd?: string
}

const PORT_SCHEMA = { type: 'integer', minimum: 1, maximum: 65535, description: 'TCP port the server listens on.' }
const LABEL_SCHEMA = { type: 'string', maxLength: 80, description: 'Short name for what runs on the port, such as "Vite dev server".' }

export const START_PREVIEW_TOOL: Tool = {
  name: 'start_preview',
  description: 'Run a dev or preview server for the user. Anvil owns the process, so it keeps running after your turn ends and never holds the turn open. Returns once the port is listening. Calling it again on the same port restarts it. The user stops it from the Ports menu.',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', maxLength: 2000, description: 'Shell command that runs the server in the foreground from your working directory, such as "npx vite --port 5173 --strictPort".' },
      port: PORT_SCHEMA,
      label: LABEL_SCHEMA
    },
    required: ['command', 'port'],
    additionalProperties: false
  }
}

export const PORT_TOOLS: Tool[] = [START_PREVIEW_TOOL, {
  name: 'expose_port',
  description: 'Make a server that is already listening on this machine reachable from the user\'s computer, then give the user the returned URLs. To start a server for the user, use start_preview instead.',
  inputSchema: {
    type: 'object',
    properties: {
      port: PORT_SCHEMA,
      label: LABEL_SCHEMA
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

export function previewToolArguments(input: unknown): PreviewRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object')
  const { command, ...rest } = input as Record<string, unknown>
  if (typeof command !== 'string' || !command.trim() || command.length > 2000 || command.includes('\0')) {
    throw new Error('command must be a shell command of at most 2000 characters')
  }
  return { command: command.trim(), ...portToolArguments(rest) }
}

export function portToolResult(forward: PortForward): PortToolResult {
  const localUrl = `http://localhost:${forward.port}`
  const keepRunning = forward.preview
    ? 'Anvil keeps this preview running after your turn ends, so you can finish now.'
    : 'Anvil does not own this server. If you started it for the user, stop it and use start_preview, because a background server you own keeps the task from reaching review.'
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

  constructor(private readonly expose: PortExposer, private readonly startPreview?: PreviewStarter) {}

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
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: this.startPreview && owner.previewCwd ? PORT_TOOLS : PORT_TOOLS.filter((tool) => tool !== START_PREVIEW_TOOL)
      }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const isCurrent = (): boolean => !this.closed && owner.active && owner.turn === turn && this.owners.get(authorization) === owner
        try {
          if (!isCurrent()) throw new Error('Agent turn has ended')
          if (params.name === START_PREVIEW_TOOL.name) {
            if (!this.startPreview || !owner.previewCwd) throw new Error('Previews are unavailable in this turn')
            const forward = await this.startPreview({ taskId: owner.taskId, cwd: owner.previewCwd, isCurrent }, previewToolArguments(params.arguments ?? {}))
            return { content: [{ type: 'text', text: JSON.stringify(portToolResult(forward)) }] }
          }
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

  async open(taskId: string, access: PortToolAccess = {}): Promise<PortToolConnection> {
    const url = await this.start()
    if (this.closed) throw new Error('Port tools are closed')
    let entry = [...this.owners.entries()].find(([, owner]) => owner.taskId === taskId && !owner.active)
    if (!entry) {
      entry = [`Bearer ${randomBytes(32).toString('hex')}`, { taskId, active: false, turn: 0 }]
      this.owners.set(...entry)
    }
    const [authorization, owner] = entry
    owner.active = true
    owner.previewCwd = access.previewCwd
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
