import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { DesignCaptureRequest, DesignRenderRequest, DesignRenderResult } from '@anvil/protocol/browser-host'
import type { Store } from '../store'
import type { createDesigns } from '../design/designs'
import { DEFAULT_FRAME_SIZE } from '../design/frame-writes'
import { inspectScript } from '../design/inspect'
import { captureScript } from '../design/capture'

type Designs = ReturnType<typeof createDesigns>
export type FrameRenderer = (taskId: string, request: DesignRenderRequest) => Promise<DesignRenderResult>
export type PageCapturer = (taskId: string, request: DesignCaptureRequest) => Promise<DesignRenderResult>

export class DesignImage {
  constructor(readonly data: string, readonly note: string, readonly mimeType = 'image/png') {}
}

const REVIEW_NUDGE = 'You have not seen this yet. Call design_screenshot to look at it and design_inspect to find layout problems, then fix what you find before moving on.'
const REVIEWED_WRITES = new Set(['design_frame_create', 'design_frame_set', 'design_frame_edit', 'design_tokens_set', 'design_component_set', 'design_capture'])

export interface DesignToolConnection {
  url: string
  headers: Record<string, string>
  close(): Promise<void>
}

const frameId = { type: 'string', description: 'Frame id from design_canvas or design_frame_create.' }
const size = { type: 'number', minimum: 1, maximum: 20000 }
const position = { type: 'number' }
const page = { type: 'string', description: 'Page id or name from design_canvas. A new name creates that page. Defaults to the page the user is viewing.' }
const object = (properties: Record<string, object>, required: string[] = []): Tool['inputSchema'] =>
  ({ type: 'object', properties, required, additionalProperties: false })

export const DESIGN_TOOLS: Tool[] = [
  { name: 'design_guide', description: 'How to design in Anvil: workflow, frame sizes, streaming rules. Read once per session before designing.', inputSchema: object({}) },
  { name: 'design_canvas', description: 'List the pages of the design and the frames on each, with id, name, file, size and position. viewing is the page the user has open.', inputSchema: object({}) },
  { name: 'design_frame_get', description: 'Read the HTML of one frame as written. composed: true returns it with component instances expanded and token styles inserted, as rendered. changes: true returns only a line diff of the frame as written against the version last handed off to code, or the full HTML when there is none.', inputSchema: object({ frame_id: frameId, composed: { type: 'boolean' }, changes: { type: 'boolean' } }, ['frame_id']) },
  { name: 'design_frame_create', description: 'Create a frame on a page. Without html it starts empty, ready for design_frame_append. Placed right of the page\'s frames unless x and y are given.', inputSchema: object({ name: { type: 'string' }, page, html: { type: 'string', description: 'A complete HTML document.' }, width: size, height: size, x: position, y: position }, ['name']) },
  { name: 'design_frame_append', description: 'Write a frame section by section. Send one complete section (1-4 KB) per call in document order. start: true clears the frame and opens the stream; done: true closes it and saves the file.', inputSchema: object({ frame_id: frameId, html_chunk: { type: 'string' }, start: { type: 'boolean' }, done: { type: 'boolean' } }, ['frame_id', 'html_chunk']) },
  { name: 'design_frame_set', description: 'Replace a frame with a complete HTML document. Large rewrites play back as a reveal; prefer design_frame_edit for small changes.', inputSchema: object({ frame_id: frameId, html: { type: 'string' } }, ['frame_id', 'html']) },
  { name: 'design_frame_edit', description: 'Replace one exact snippet in a frame. old_str must match exactly once.', inputSchema: object({ frame_id: frameId, old_str: { type: 'string' }, new_str: { type: 'string' } }, ['frame_id', 'old_str', 'new_str']) },
  { name: 'design_frame_update', description: 'Rename, move, resize a frame or move it to another page.', inputSchema: object({ frame_id: frameId, name: { type: 'string' }, page: { ...page, description: 'Page id or name to move the frame to. A new name creates that page.' }, width: size, height: size, x: position, y: position }, ['frame_id']) },
  { name: 'design_frame_delete', description: 'Delete a frame and its file, including a locked baseline or reference that is wrong.', inputSchema: object({ frame_id: frameId }, ['frame_id']) },
  { name: 'design_screenshot', description: 'PNG of a frame exactly as the canvas renders it. Use it to check your own work after every change.', inputSchema: object({ frame_id: frameId, scale: { type: 'number', enum: [1, 2] } }, ['frame_id']) },
  { name: 'design_inspect', description: 'Measure a rendered frame: problems (overflow past the frame, content taller than the frame, clipped text, small text, low contrast, overlapping text) plus boxes and key styles of the main elements, or of the given CSS selectors.', inputSchema: object({ frame_id: frameId, selectors: { type: 'array', items: { type: 'string' }, maxItems: 20 } }, ['frame_id']) },
  { name: 'design_reference', description: 'See a reference image the user pasted, such as references/moodboard.png. The user\'s message names the files; pasted canvas references are also locked frames named "Reference · ...".', inputSchema: object({ file: { type: 'string' } }, ['file']) },
  { name: 'design_selection', description: 'The elements the user selected on the canvas: frame, CSS selector, text, an HTML excerpt and the box. When the user says "this" or "here", start here and change only what they selected.', inputSchema: object({}) },
  { name: 'design_capture', description: 'Capture a screen of the running app (http or https URL, such as http://localhost:3000/pricing) as a locked baseline frame: the DOM with its computed styles inlined, images as placeholders. Design the new version in a separate frame beside it.', inputSchema: object({ url: { type: 'string' }, name: { type: 'string' }, width: size, height: size }, ['url']) },
  { name: 'design_tokens', description: 'Read the design tokens (shared colors, type, spacing, radii...). format: json (default), css, tailwind (@theme block) or markdown.', inputSchema: object({ format: { type: 'string', enum: ['json', 'css', 'tailwind', 'markdown'] } }) },
  { name: 'design_tokens_set', description: 'Create, change or delete tokens. tokens maps names like color-primary to { type, value, description? } or null to delete; a value of {other-token} aliases another token. themes maps a theme name to token overrides (null deletes). Frames use tokens as var(--name).', inputSchema: object({ tokens: { type: 'object' }, themes: { type: 'object' } }) },
  { name: 'design_components', description: 'List reusable components, or read one by name.', inputSchema: object({ name: { type: 'string' } }) },
  { name: 'design_component_set', description: 'Create or replace a component: an optional <!-- description -->, an optional <style>, then one root element. Mark replaceable content with <slot name="x">default</slot>. Every frame using it updates.', inputSchema: object({ name: { type: 'string' }, html: { type: 'string' } }, ['name', 'html']) },
  { name: 'design_component_delete', description: 'Delete a component. Frames that still use it show a missing-component marker.', inputSchema: object({ name: { type: 'string' } }, ['name']) },
  { name: 'design_status', description: 'Show a short status line on the canvas, such as "Laying out the pricing grid". Update it as you move between steps.', inputSchema: object({ text: { type: 'string' } }, ['text']) }
]

const READ_TOOLS = new Set(['design_reference', 'design_canvas', 'design_frame_get', 'design_screenshot', 'design_inspect', 'design_tokens', 'design_components', 'design_selection'])
const designIdProperty = { type: 'string', description: 'Design id from design_list.' }

export const CODE_DESIGN_TOOLS: Tool[] = [
  { name: 'design_list', description: 'List the designs in this workspace made in Anvil design mode, with their frames. Read them to implement a design.', inputSchema: object({}) },
  ...DESIGN_TOOLS.filter((tool) => READ_TOOLS.has(tool.name)).map((tool): Tool => ({
    ...tool,
    inputSchema: { ...tool.inputSchema, properties: { design_id: designIdProperty, ...tool.inputSchema.properties }, required: ['design_id', ...(tool.inputSchema.required ?? [])] }
  }))
]

export const DESIGN_GUIDE = `# Designing in Anvil

Frames you create stay hidden behind a placeholder until your turn ends, so the user sees only the finished result.
Research, build and review them fully before you finish, and delete scratch frames you do not keep. Each frame is one complete HTML document.

## Workflow
1. design_canvas to see the pages and their frames. design_status to say what you are doing.
   Reference images the user pasted live under references/. Look at each with design_reference before designing.
   Pages group frames, such as Web, Mobile and Components. New frames go on the page the user is viewing unless you pass page.
2. New screen: design_frame_create with a name and size, then stream it with design_frame_append:
   the first section with start: true, one complete section (1-4 KB) per call in document order, done: true on the last.
   Begin with <!doctype html>, <head> and a <style> block, then the sections of <body> in order.
3. Small changes: design_frame_edit with an exact snippet. Whole rewrites: design_frame_set.
   The user can edit frames directly on the canvas (text, styles, moving, removing or duplicating elements),
   so re-read a frame with design_frame_get before editing it instead of relying on HTML you read earlier.
4. Keep the status line current with design_status.

## Talking to the user
The user watches the canvas, so the frames speak for themselves. Report progress through design_status, not chat messages.
Do not narrate steps, measurements or reasoning while you work, and do not describe in words what the frames already show.
End with a short reply of a few sentences: which frames you created or changed, and only what the user needs to know,
such as departures from their request or the app, things you could not check, or a question that blocks the next step.

## Frames
- Sizes: desktop ${DEFAULT_FRAME_SIZE.width}x${DEFAULT_FRAME_SIZE.height}, mobile 390x844, tablet 834x1194, card 480x360.
- One screen and viewport per frame. Put responsive variants in separate frames.
- Never embed iframes, the running app or another frame. To start from an existing screen, use design_capture
  and rebuild it as real HTML so the user can inspect each element.
- Frames are sandboxed: no network access outside the design directory. Use system fonts, inline SVG,
  CSS gradients or files saved under assets/. Do not link external fonts, images or scripts.
- Write realistic content, not lorem ipsum. Style with a <style> block and CSS custom properties.
- Scripts run once when they change; prefer CSS for states and layout.

## Review (mandatory)
After every change, call design_screenshot and look at the result, then design_inspect and fix every problem it lists.
When streaming, screenshot after the first visible section before streaming the rest.
Check: content fits the frame, consistent spacing, clear hierarchy, readable contrast, aligned edges, realistic content.
If rendering is unavailable, re-read the HTML with design_frame_get and check it carefully instead.

## Tokens and components
- Put shared values in tokens with design_tokens_set (names follow Tailwind: color-primary, font-sans, text-lg,
  spacing-4, radius-md, shadow-sm) and use them in frames as var(--color-primary). Anvil inserts the ones a frame uses.
- Themes override token values; a frame opts in with <html data-theme="dark">.
- Repeated pieces (buttons, cards, nav bars) become components with design_component_set. Use one with
  <anvil-use component="pricing-card" data-variant="pro"><template slot="title">Pro</template></anvil-use>.
  Attributes on anvil-use are copied to the component's root element; style variants with [data-variant="pro"].
  Content outside templates fills the default <slot>. Prefix component classes with the component name.
- design_frame_get returns frames as written; pass composed: true to see the expanded result.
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

export interface DesignToolOwner {
  workspaceId: string
  designId?: string
  taskId: string
}

export async function callDesignTool(designs: Designs, owner: DesignToolOwner, name: string, input: unknown, render?: FrameRenderer, capture?: PageCapturer): Promise<unknown> {
  if (!owner.designId) return callReadOnlyDesignTool(designs, owner, name, input, render)
  const result = await runDesignTool(designs, { ...owner, designId: owner.designId }, name, input, render, capture)
  const reviewed = REVIEWED_WRITES.has(name) || name === 'design_frame_append' && (result as { open?: boolean }).open === false
  return reviewed && result && typeof result === 'object' ? { ...result, review: REVIEW_NUDGE } : result
}

async function callReadOnlyDesignTool(designs: Designs, owner: DesignToolOwner, name: string, input: unknown, render?: FrameRenderer): Promise<unknown> {
  if (!CODE_DESIGN_TOOLS.some((tool) => tool.name === name)) throw new Error('Only reading designs is available outside design mode')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object')
  if (name === 'design_list') {
    if (Object.keys(input).length) throw new Error('design_list takes no arguments')
    return Promise.all(designs.list(owner.workspaceId).map(async (design) => ({
      id: design.id, name: design.name, projectId: design.projectId,
      frames: ((await designs.canvas(owner.workspaceId, design.id).catch(() => null))?.frames ?? []).map(({ id, name: frameName, page, width, height }) => ({ id, name: frameName, page, width, height }))
    })))
  }
  const { design_id: designId, ...rest } = input as Record<string, unknown>
  if (typeof designId !== 'string' || !designs.list(owner.workspaceId).some((design) => design.id === designId)) throw new Error('design_id must be a design from design_list')
  return runDesignTool(designs, { ...owner, designId }, name, rest, render)
}

async function runDesignTool(designs: Designs, owner: { workspaceId: string; designId: string; taskId: string }, name: string, input: unknown, render?: FrameRenderer, capture?: PageCapturer): Promise<unknown> {
  const definition = DESIGN_TOOLS.find((tool) => tool.name === name)
  if (!definition) throw new Error('Unknown design tool')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object')
  const args = input as Record<string, unknown>
  for (const key of Object.keys(args)) if (!(key in (definition.inputSchema.properties ?? {}))) throw new Error(`Unsupported argument: ${key}`)
  for (const key of definition.inputSchema.required ?? []) if (!(key in args)) throw new Error(`Missing argument: ${key}`)
  const { workspaceId, designId, taskId } = owner
  const { frames } = designs
  const frame = (): string => text(args, 'frame_id')!
  const renderFrame = async (capture: boolean, script?: string, scale: 1 | 2 = 1): Promise<DesignRenderResult> => {
    const request = await designs.renderRequest(workspaceId, designId, frame(), { capture, script, scale })
    if (!render) throw new Error('Rendering needs the Anvil desktop app, which is not connected. Read the HTML with design_frame_get instead.')
    try {
      return await render(taskId, request)
    } catch (error) {
      throw new Error(`Rendering is unavailable: ${error instanceof Error ? error.message : String(error)}. Read the HTML with design_frame_get instead.`)
    }
  }
  const geometry = () => ({ width: number(args, 'width', 1), height: number(args, 'height', 1), x: number(args, 'x'), y: number(args, 'y') })
  switch (name) {
    case 'design_guide': {
      const project = designs.linkedProject(workspaceId, designId)
      return project ? `${DESIGN_GUIDE}
## Linked project
This design is linked to the project ${JSON.stringify(project.name)} at ${project.path}.
Read its components, styles and screens there to match or redesign it. Never change its source code, Git history or branches.

## Running the app
To redesign an existing screen or match the design to the code, capture it from the running app with design_capture and design the new version beside the locked baseline.
If the app is not running, start it yourself without asking: install dependencies with the project's package manager,
create a local env file from its example with generated development secrets, start local services it needs (such as a database in Docker),
apply migrations and seed development data, then run its dev server in the background and log its output to a file.
Sign in with seeded or development accounts; read magic links or codes from the dev server log. Leave the app running when you finish
and tell the user its URL and what you set up. Ask only when a step needs real credentials, paid services or production data.
` : DESIGN_GUIDE
    }
    case 'design_canvas': {
      const canvas = await designs.canvas(workspaceId, designId)
      const viewed = designs.viewedPage(designId)
      return { ...canvas, viewing: canvas.pages.some((entry) => entry.id === viewed) ? viewed : canvas.pages[0].id }
    }
    case 'design_frame_get':
      if (args.composed !== undefined && typeof args.composed !== 'boolean') throw new Error('composed must be a boolean')
      if (args.changes !== undefined && typeof args.changes !== 'boolean') throw new Error('changes must be a boolean')
      if (args.changes === true) {
        const diff = await designs.frameChanges(workspaceId, designId, frame())
        if (diff !== null) return { frame_id: frame(), diff }
      }
      return { frame_id: frame(), html: await designs.frameHtml(workspaceId, designId, frame(), args.composed === true) }
    case 'design_capture': {
      const url = text(args, 'url')!
      let parsed: URL
      try { parsed = new URL(url) } catch { throw new Error('url must be an absolute http or https URL') }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('url must be an absolute http or https URL')
      if (!capture) throw new Error('Capturing needs the Anvil desktop app, which is not connected.')
      const width = number(args, 'width', 1) ?? DEFAULT_FRAME_SIZE.width
      const height = number(args, 'height', 1) ?? DEFAULT_FRAME_SIZE.height
      let html: string
      try {
        const { result } = await capture(taskId, { url: parsed.href, width: Math.min(width, 8_000), height: Math.min(height, 8_000), script: captureScript() })
        html = JSON.parse(result ?? 'null') as string
      } catch (error) {
        throw new Error(`Could not capture ${parsed.href}: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (typeof html !== 'string' || !html) throw new Error(`Could not capture ${parsed.href}: the page returned nothing`)
      const label = text(args, 'name', false)?.trim() || `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
      return frames.create(workspaceId, designId, taskId, { name: `Baseline · ${label}`, html, width, height, locked: true })
    }
    case 'design_reference': {
      const file = text(args, 'file')!
      const { data, mimeType } = await designs.reference(workspaceId, designId, file)
      return new DesignImage(data, `Reference image ${file}.`, mimeType)
    }
    case 'design_selection': {
      const selection = designs.selection(workspaceId, designId)
      return selection.length ? { selection } : { selection: [], note: 'Nothing is selected on the canvas.' }
    }
    case 'design_tokens': {
      const format = args.format ?? 'json'
      if (!['json', 'css', 'tailwind', 'markdown'].includes(format as string)) throw new Error('format must be json, css, tailwind or markdown')
      return designs.exportTokens(workspaceId, designId, format as 'json')
    }
    case 'design_tokens_set':
      if (args.tokens === undefined && args.themes === undefined) throw new Error('Pass tokens, themes or both')
      return designs.setTokens(workspaceId, designId, { tokens: args.tokens, themes: args.themes })
    case 'design_components': {
      const name = text(args, 'name', false)
      return name === undefined ? (await designs.library(workspaceId, designId)).components : designs.component(workspaceId, designId, name)
    }
    case 'design_component_set': return designs.setComponent(workspaceId, designId, text(args, 'name')!, text(args, 'html')!)
    case 'design_component_delete':
      await designs.deleteComponent(workspaceId, designId, text(args, 'name')!)
      return { deleted: text(args, 'name') }
    case 'design_frame_create':
      return frames.create(workspaceId, designId, taskId, { name: text(args, 'name'), page: text(args, 'page', false), html: text(args, 'html', false), ...geometry() })
    case 'design_frame_append':
      return frames.append(workspaceId, designId, taskId, frame(), text(args, 'html_chunk')!, boolean(args, 'start'), boolean(args, 'done'))
    case 'design_frame_set': return frames.set(workspaceId, designId, taskId, frame(), text(args, 'html')!)
    case 'design_frame_edit': return frames.edit(workspaceId, designId, taskId, frame(), text(args, 'old_str')!, text(args, 'new_str')!)
    case 'design_frame_update': return frames.update(workspaceId, designId, taskId, frame(), { name: text(args, 'name', false), page: text(args, 'page', false), ...geometry() })
    case 'design_frame_delete':
      await frames.remove(workspaceId, designId, taskId, frame())
      return { deleted: frame() }
    case 'design_screenshot': {
      const scale = args.scale === undefined ? 1 : args.scale
      if (scale !== 1 && scale !== 2) throw new Error('scale must be 1 or 2')
      const { png } = await renderFrame(true, undefined, scale)
      if (!png) throw new Error('The renderer returned no image')
      return new DesignImage(png, `Screenshot of frame ${frame()} at ${scale}x.`)
    }
    case 'design_inspect': {
      const selectors = args.selectors ?? []
      if (!Array.isArray(selectors) || selectors.length > 20 || selectors.some((selector) => typeof selector !== 'string' || !selector.trim())) {
        throw new Error('selectors must be up to 20 CSS selectors')
      }
      const { result } = await renderFrame(false, inspectScript(selectors))
      if (result === undefined) throw new Error('The renderer returned no inspection')
      return JSON.parse(result) as unknown
    }
    case 'design_status':
      frames.status(designId, taskId, text(args, 'text')!)
      return { ok: true }
    default: throw new Error('Unknown design tool')
  }
}

interface Owner {
  taskId: string
  workspaceId: string
  designId?: string
  active: boolean
  turn: number
}

/** A per-task design capability, enabled only while the design task's agent runs. */
export class DesignToolServer {
  private readonly owners = new Map<string, Owner>()
  private server?: ServerType
  private starting?: Promise<string>
  private closed = false

  constructor(private readonly store: Store, private readonly designs: Designs, private readonly render?: FrameRenderer, private readonly capture?: PageCapturer) {}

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
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: owner.designId ? DESIGN_TOOLS : CODE_DESIGN_TOOLS }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        try {
          if (this.closed || !owner.active || owner.turn !== turn) throw new Error('Agent turn has ended')
          const result = await callDesignTool(this.designs, owner, params.name, params.arguments ?? {}, this.render, this.capture)
          if (result instanceof DesignImage) return { content: [{ type: 'image', data: result.data, mimeType: result.mimeType }, { type: 'text', text: result.note }] }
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
    if (!task) throw new Error('Task not found')
    if (!task.designId && !this.designs.list(task.workspaceId).length) throw new Error('This workspace has no designs')
    const url = await this.start()
    if (this.closed) throw new Error('Design tools are closed')
    let entry = [...this.owners.entries()].find(([, owner]) => owner.taskId === taskId)
    if (!entry) {
      entry = [`Bearer ${randomBytes(32).toString('hex')}`, { taskId, workspaceId: task.workspaceId, ...(task.designId ? { designId: task.designId } : {}), active: false, turn: 0 }]
      this.owners.set(...entry)
    }
    const [authorization, owner] = entry
    if (owner.active) throw new Error('Design tools are already active for this task')
    owner.active = true
    owner.turn++
    const designId = owner.designId
    if (designId) await this.designs.frames.turnStarted(owner.workspaceId, designId, taskId, task.agentLabel)
    let released = false
    return {
      url,
      headers: { Authorization: authorization },
      close: async () => {
        if (released) return
        released = true
        owner.active = false
        if (designId) await this.designs.frames.turnEnded(designId, taskId)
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
