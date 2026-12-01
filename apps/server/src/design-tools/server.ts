import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { Store } from '../store'
import type { createDesigns } from '../design/designs'
import { DEFAULT_FRAME_SIZE } from '../design/frame-writes'

type Designs = ReturnType<typeof createDesigns>

export interface DesignToolConnection {
  url: string
  headers: Record<string, string>
  close(): Promise<void>
}

const frameId = { type: 'string', description: 'Frame id from design_canvas or design_frame_create.' }
const size = { type: 'number', minimum: 1, maximum: 20000 }
const position = { type: 'number' }
const object = (properties: Record<string, object>, required: string[] = []): Tool['inputSchema'] =>
  ({ type: 'object', properties, required, additionalProperties: false })

export const DESIGN_TOOLS: Tool[] = [
  { name: 'design_guide', description: 'How to design in Anvil: workflow, frame sizes, streaming rules. Read once per session before designing.', inputSchema: object({}) },
  { name: 'design_canvas', description: 'List the frames on the canvas with id, name, file, size and position.', inputSchema: object({}) },
  { name: 'design_frame_get', description: 'Read the HTML of one frame.', inputSchema: object({ frame_id: frameId }, ['frame_id']) },
  { name: 'design_frame_create', description: 'Create a frame. Without html it starts empty, ready for design_frame_append. Placed right of the existing frames unless x and y are given.', inputSchema: object({ name: { type: 'string' }, html: { type: 'string', description: 'A complete HTML document.' }, width: size, height: size, x: position, y: position }, ['name']) },
  { name: 'design_frame_append', description: 'Stream a frame section by section so the user watches it build. Send one complete section (1-4 KB) per call in document order. start: true clears the frame and opens the stream; done: true closes it and saves the file.', inputSchema: object({ frame_id: frameId, html_chunk: { type: 'string' }, start: { type: 'boolean' }, done: { type: 'boolean' } }, ['frame_id', 'html_chunk']) },
  { name: 'design_frame_set', description: 'Replace a frame with a complete HTML document. Large rewrites play back as a reveal; prefer design_frame_edit for small changes.', inputSchema: object({ frame_id: frameId, html: { type: 'string' } }, ['frame_id', 'html']) },
  { name: 'design_frame_edit', description: 'Replace one exact snippet in a frame. old_str must match exactly once.', inputSchema: object({ frame_id: frameId, old_str: { type: 'string' }, new_str: { type: 'string' } }, ['frame_id', 'old_str', 'new_str']) },
  { name: 'design_frame_update', description: 'Rename, move or resize a frame.', inputSchema: object({ frame_id: frameId, name: { type: 'string' }, width: size, height: size, x: position, y: position }, ['frame_id']) },
  { name: 'design_frame_delete', description: 'Delete a frame and its file.', inputSchema: object({ frame_id: frameId }, ['frame_id']) },
  { name: 'design_status', description: 'Show a short status line on the canvas, such as "Laying out the pricing grid". Update it as you move between steps.', inputSchema: object({ text: { type: 'string' } }, ['text']) }
]

export const DESIGN_GUIDE = `# Designing in Anvil

The user watches the canvas live while you work. Each frame is one complete HTML document.

## Workflow
1. design_canvas to see existing frames. design_status to say what you are doing.
2. New screen: design_frame_create with a name and size, then stream it with design_frame_append:
   the first section with start: true, one complete section (1-4 KB) per call in document order, done: true on the last.
   Begin with <!doctype html>, <head> and a <style> block, then the sections of <body> in order.
3. Small changes: design_frame_edit with an exact snippet. Whole rewrites: design_frame_set.
4. Keep the status line current with design_status.

## Frames
- Sizes: desktop ${DEFAULT_FRAME_SIZE.width}x${DEFAULT_FRAME_SIZE.height}, mobile 390x844, tablet 834x1194, card 480x360.
- One screen and viewport per frame. Put responsive variants in separate frames.
- Frames are sandboxed: no network access outside the design directory. Use system fonts, inline SVG,
  CSS gradients or files saved under assets/. Do not link external fonts, images or scripts.
- Write realistic content, not lorem ipsum. Style with a <style> block and CSS custom properties.
- Scripts run once when they change; prefer CSS for states and layout.
`

function text(args: Record<string, unknown>, name: string, required = true): string | undefined {
  const value = args[name]
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string') throw new Error(`${name} must be a string`)
  return value
}
function number(args: Record<string, unknown>, name: string, minimum?: number): number | undefined {
  const value = args[name]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || (minimum !== undefined && (value < minimum || value > 20000))) {
    throw new Error(`${name} must be a ${minimum === undefined ? 'finite number' : `number from ${minimum} to 20000`}`)
  }
  return Math.round(value)
}
function boolean(args: Record<string, unknown>, name: string): boolean {
  const value = args[name]
  if (value !== undefined && typeof value !== 'boolean') throw new Error(`${name} must be a boolean`)
  return value === true
}

export async function callDesignTool(designs: Designs, owner: { workspaceId: string; designId: string; taskId: string }, name: string, input: unknown): Promise<unknown> {
  const definition = DESIGN_TOOLS.find((tool) => tool.name === name)
  if (!definition) throw new Error('Unknown design tool')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object')
  const args = input as Record<string, unknown>
  for (const key of Object.keys(args)) if (!(key in (definition.inputSchema.properties ?? {}))) throw new Error(`Unsupported argument: ${key}`)
  for (const key of definition.inputSchema.required ?? []) if (!(key in args)) throw new Error(`Missing argument: ${key}`)
  const { workspaceId, designId, taskId } = owner
  const { frames } = designs
  const frame = (): string => text(args, 'frame_id')!
  const geometry = () => ({ width: number(args, 'width', 1), height: number(args, 'height', 1), x: number(args, 'x'), y: number(args, 'y') })
  switch (name) {
    case 'design_guide': return DESIGN_GUIDE
    case 'design_canvas': return { frames: await designs.canvas(workspaceId, designId) }
    case 'design_frame_get': return { frame_id: frame(), html: await designs.frameHtml(workspaceId, designId, frame()) }
    case 'design_frame_create':
      return frames.create(workspaceId, designId, taskId, { name: text(args, 'name'), html: text(args, 'html', false), ...geometry() })
    case 'design_frame_append':
      return frames.append(workspaceId, designId, taskId, frame(), text(args, 'html_chunk')!, boolean(args, 'start'), boolean(args, 'done'))
    case 'design_frame_set': return frames.set(workspaceId, designId, taskId, frame(), text(args, 'html')!)
    case 'design_frame_edit': return frames.edit(workspaceId, designId, taskId, frame(), text(args, 'old_str')!, text(args, 'new_str')!)
    case 'design_frame_update': return frames.update(workspaceId, designId, taskId, frame(), { name: text(args, 'name', false), ...geometry() })
    case 'design_frame_delete':
      await frames.remove(workspaceId, designId, taskId, frame())
      return { deleted: frame() }
    case 'design_status':
      frames.status(designId, taskId, text(args, 'text')!)
      return { ok: true }
    default: throw new Error('Unknown design tool')
  }
}

interface Owner {
  taskId: string
  workspaceId: string
  designId: string
  active: boolean
  turn: number
}

/** A per-task design capability, enabled only while the design task's agent runs. */
export class DesignToolServer {
  private readonly owners = new Map<string, Owner>()
  private server?: ServerType
  private starting?: Promise<string>
  private closed = false

  constructor(private readonly store: Store, private readonly designs: Designs) {}

  private start(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Design tools are closed'))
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
    if (this.closed) throw new Error('Design tools are closed')
    const app = new Hono<{ Bindings: HttpBindings }>()
    app.post('/mcp', async (context) => {
      const owner = this.owners.get(context.req.header('authorization') ?? '')
      if (!owner?.active) return context.body(null, 403)
      const turn = owner.turn
      const protocol = new Server({ name: 'anvil_design', version: '1.0.0' }, { capabilities: { tools: {} } })
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: DESIGN_TOOLS }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        try {
          if (this.closed || !owner.active || owner.turn !== turn) throw new Error('Agent turn has ended')
          const result = await callDesignTool(this.designs, owner, params.name, params.arguments ?? {})
          return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] }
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
        if (!address || typeof address === 'string') reject(new Error('Design tools did not bind'))
        else resolve(`http://127.0.0.1:${address.port}/mcp`)
      })
    })
  }

  async open(taskId: string): Promise<DesignToolConnection> {
    const task = this.store.getTask(taskId)
    if (!task?.designId) throw new Error('Task has no design')
    const url = await this.start()
    if (this.closed) throw new Error('Design tools are closed')
    let entry = [...this.owners.entries()].find(([, owner]) => owner.taskId === taskId)
    if (!entry) {
      entry = [`Bearer ${randomBytes(32).toString('hex')}`, { taskId, workspaceId: task.workspaceId, designId: task.designId, active: false, turn: 0 }]
      this.owners.set(...entry)
    }
    const [authorization, owner] = entry
    if (owner.active) throw new Error('Design tools are already active for this task')
    owner.active = true
    owner.turn++
    await this.designs.frames.turnStarted(owner.workspaceId, owner.designId, taskId, task.agentLabel)
    let released = false
    return {
      url,
      headers: { Authorization: authorization },
      close: async () => {
        if (released) return
        released = true
        owner.active = false
        await this.designs.frames.turnEnded(owner.designId, taskId)
      }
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
