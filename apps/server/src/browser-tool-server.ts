import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import { BROWSER_TOOLS, type BrowserToolResult } from '@anvil/protocol/browser-tools'
import type { BrowserCapabilityConnection } from './browser-host-client'

interface Owner {
  taskId: string
  title: string
}

export type BrowserToolCaller = (taskId: string, title: string, name: string, args: Record<string, unknown>) => Promise<BrowserToolResult>

export class RemoteBrowserToolServer {
  private readonly owners = new Map<string, Owner>()
  private server?: ServerType
  private starting?: Promise<string>
  private closed = false

  constructor(private readonly call: BrowserToolCaller) {}

  port(): number | undefined {
    const address = this.server?.listening ? this.server.address() : undefined
    return address && typeof address === 'object' ? address.port : undefined
  }

  private start(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Browser tools are closed'))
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
    if (this.closed) throw new Error('Browser tools are closed')
    const app = new Hono<{ Bindings: HttpBindings }>()
    app.all('*', async (context) => {
      const authorization = context.req.header('authorization') ?? ''
      const owner = this.owners.get(authorization)
      if (!owner || context.req.header('origin') || context.env.incoming.url !== '/mcp') return context.body(null, 403)
      if (context.req.method !== 'POST') return context.body(null, 405, { Allow: 'POST' })
      const protocol = new Server({ name: 'anvil_browser', version: '1.0.0' }, { capabilities: { tools: {} } })
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: BROWSER_TOOLS }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        try {
          if (this.owners.get(authorization) !== owner) throw new Error('Agent turn has ended')
          return await this.call(owner.taskId, owner.title, params.name, params.arguments ?? {})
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
        const port = this.port()
        if (port === undefined) reject(new Error('Browser tools did not bind'))
        else resolve(`http://127.0.0.1:${port}/mcp`)
      })
    })
  }

  async open(taskId: string, title: string): Promise<BrowserCapabilityConnection> {
    const url = await this.start()
    if (this.closed) throw new Error('Browser tools are closed')
    const authorization = `Bearer ${randomBytes(32).toString('hex')}`
    this.owners.set(authorization, { taskId, title })
    return {
      url,
      headers: { Authorization: authorization },
      close: async () => { this.owners.delete(authorization) }
    }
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
