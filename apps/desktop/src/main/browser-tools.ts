import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import { BROWSER_TOOLS, type BrowserToolResult } from '@anvil/protocol/browser-tools'
import type { BrowserToolConnectionData } from '@anvil/protocol/browser-host'
import type { BrowserSessionManager } from './browser-sessions'

interface BrowserToolOwner {
  taskId: string
  title: string
  active: boolean
  turn: number
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object')
  return value as Record<string, unknown>
}

function exactArguments(name: string, input: unknown): Record<string, unknown> {
  const definition = BROWSER_TOOLS.find((tool) => tool.name === name)
  if (!definition) throw new Error('Unknown browser tool')
  const args = object(input)
  const allowed = Object.keys(definition.inputSchema.properties ?? {})
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new Error(`Unsupported argument: ${key}`)
  for (const required of definition.inputSchema.required ?? []) if (!(required in args)) throw new Error(`Missing argument: ${required}`)
  return args
}

function stringArgument(args: Record<string, unknown>, name: string): string {
  if (typeof args[name] !== 'string') throw new Error(`${name} must be a string`)
  return args[name]
}

function optionalNumber(args: Record<string, unknown>, name: string): number | undefined {
  const value = args[name]
  if (value === undefined) return undefined
  if (typeof value !== 'number') throw new Error(`${name} must be a number`)
  return value
}

function numberArgument(args: Record<string, unknown>, name: string): number {
  const value = optionalNumber(args, name)
  if (value === undefined) throw new Error(`${name} must be a number`)
  return value
}

export async function callBrowserTool(manager: BrowserSessionManager, owner: Pick<BrowserToolOwner, 'taskId' | 'title'>, name: string, input: unknown): Promise<unknown> {
  const args = exactArguments(name, input)
  switch (name) {
    case 'browser_open': return manager.open(owner.taskId, owner.title, stringArgument(args, 'url'))
    case 'browser_snapshot': return manager.snapshot(owner.taskId)
    case 'browser_screenshot': return manager.screenshot(owner.taskId)
    case 'browser_click': {
      const selectorValue = args.selector
      if (selectorValue !== undefined && typeof selectorValue !== 'string') throw new Error('selector must be a string')
      return manager.click(owner.taskId, { selector: selectorValue, x: optionalNumber(args, 'x'), y: optionalNumber(args, 'y') })
    }
    case 'browser_type': return manager.type(owner.taskId, stringArgument(args, 'selector'), stringArgument(args, 'text'))
    case 'browser_press': return manager.press(owner.taskId, stringArgument(args, 'key'))
    case 'browser_scroll': return manager.scroll(owner.taskId, numberArgument(args, 'deltaX'), numberArgument(args, 'deltaY'))
    case 'browser_evaluate': return manager.evaluate(owner.taskId, stringArgument(args, 'expression'))
    case 'browser_viewport': {
      const viewport = stringArgument(args, 'viewport')
      if (viewport !== 'desktop' && viewport !== 'mobile') throw new Error('viewport must be desktop or mobile')
      return manager.viewport(owner.taskId, viewport)
    }
    case 'browser_close': manager.close(owner.taskId); return { closed: true }
    default: throw new Error('Unknown browser tool')
  }
}

export async function runBrowserTool(manager: BrowserSessionManager, owner: Pick<BrowserToolOwner, 'taskId' | 'title'>, name: string, input: unknown): Promise<BrowserToolResult> {
  try {
    const result = await callBrowserTool(manager, owner, name, input)
    if (name === 'browser_screenshot') {
      const screenshot = result as Awaited<ReturnType<BrowserSessionManager['screenshot']>>
      return { content: [{ type: 'image', data: screenshot.data, mimeType: screenshot.mimeType }, { type: 'text', text: JSON.stringify({ url: screenshot.url }) }] }
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }] }
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
  }
}

export class BrowserToolServer {
  private readonly owners = new Map<string, BrowserToolOwner>()
  private server?: ServerType
  private starting?: Promise<string>
  private closed = false
  constructor(private readonly manager: BrowserSessionManager) {}

  private start(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Browser tools are closed'))
    if (this.starting) return this.starting
    this.starting = this.listen().catch((error) => {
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
      const protocol = new Server({ name: 'anvil_browser', version: '1.0.0' }, { capabilities: { tools: {} } })
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: BROWSER_TOOLS }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        if (this.closed || !owner.active || owner.turn !== turn || this.owners.get(authorization) !== owner) {
          return { isError: true, content: [{ type: 'text', text: 'Agent turn has ended' }] }
        }
        return runBrowserTool(this.manager, owner, params.name, params.arguments ?? {})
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
          reject(new Error('Browser tools did not bind'))
          return
        }
        resolve(`http://127.0.0.1:${address.port}/mcp`)
      })
    })
  }

  async open(taskId: string, title: string): Promise<BrowserToolConnectionData> {
    const url = await this.start()
    if (this.closed) throw new Error('Browser tools are closed')
    let entry = [...this.owners.entries()].find(([, owner]) => owner.taskId === taskId)
    if (!entry) {
      entry = [`Bearer ${randomBytes(32).toString('hex')}`, { taskId, title, active: false, turn: 0 }]
      this.owners.set(...entry)
    }
    const [authorization, owner] = entry
    if (owner.active) throw new Error('Browser tools are already active for this task')
    owner.title = title
    owner.active = true
    owner.turn++
    return { url, headers: { Authorization: authorization } }
  }

  release(taskId: string): void {
    const owner = [...this.owners.values()].find((candidate) => candidate.taskId === taskId)
    if (owner) owner.active = false
  }

  async close(): Promise<void> {
    this.closed = true
    this.owners.clear()
    this.manager.closeAll()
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
