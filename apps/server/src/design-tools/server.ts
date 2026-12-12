import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { DesignCaptureRequest, DesignRenderRequest, DesignRenderResult } from '@anvil/protocol/browser-host'
import type { DesignTokens } from '@anvil/protocol/design'
import type { Store } from '../store'
import type { createDesigns } from '../design/designs'
import { capturePageHeadless } from '../design/capture-headless'
import { captureScript } from '../design/capture'
import { DEFAULT_FRAME_SIZE, type FrameEdit } from '../design/frame-writes'
import { inspectScript } from '../design/inspect'
import {
  extractFrameSection,
  inspectFrameHeadless,
  outlineFrame,
  type CompactElementDescriptor,
  type HeadlessInspectResult,
  type HeadlessProblem
} from '../design/inspect-headless'
import { composeFrame, exportTokens } from '../design/library'

type Designs = ReturnType<typeof createDesigns>
export type FrameRenderer = (taskId: string, request: DesignRenderRequest) => Promise<DesignRenderResult>
export type PageCapturer = (taskId: string, request: DesignCaptureRequest) => Promise<DesignRenderResult>

export class DesignImage {
  constructor(readonly data: string, readonly note: string, readonly mimeType = 'image/png') {}
}

export interface DesignToolConnection {
  url: string
  headers: Record<string, string>
  close(): Promise<void>
}

interface LiveBox {
  x: number
  y: number
  width: number
  height: number
}

interface LiveElement {
  selector?: string
  tag?: string
  text?: string
  box?: LiveBox
  style?: Record<string, string>
  error?: string
}

interface LiveInspectPayload {
  document?: { width: number; height: number }
  problems?: Array<{ kind?: string; selector?: string | null; detail?: string }>
  elements?: LiveElement[]
}

type DiagnosticProblem = HeadlessProblem & { frame_id?: string }

const COMPONENT_STANDALONE_KINDS = new Set(['undefined-token', 'external-url', 'iframe-embed', 'script-syntax-error', 'missing-component'])

const frameId = { type: 'string', description: 'Frame id.' }
const size = { type: 'number', minimum: 1, maximum: 20000 }
const position = { type: 'number' }
const page = { type: 'string', description: 'Page id or name (creates if new; defaults to viewed page).' }
const object = (properties: Record<string, object>, required: string[] = []): Tool['inputSchema'] =>
  ({ type: 'object', properties, required, additionalProperties: false })

export const DESIGN_TOOLS: Tool[] = [
  { name: 'design_guide', description: 'Workflow, frame sizes, tokens, components, and HTML/CSS/JS rules. Read once before designing.', inputSchema: object({}) },
  { name: 'design_canvas', description: 'List pages and frames (id, name, file, size, position) plus the viewed page.', inputSchema: object({}) },
  {
    name: 'design_frame_get',
    description: 'Read a frame. view: source (default), outline (structure + lines), composed (expanded components/tokens), or diff (changes since handoff). Slice with selector or start_line/end_line.',
    inputSchema: object({
      frame_id: frameId,
      view: { type: 'string', enum: ['source', 'outline', 'composed', 'diff'] },
      selector: { type: 'string' },
      start_line: { type: 'integer', minimum: 1 },
      end_line: { type: 'integer', minimum: 1 },
      composed: { type: 'boolean' },
      changes: { type: 'boolean' }
    }, ['frame_id'])
  },
  {
    name: 'design_frame_create',
    description: 'Create a frame on a page (empty without html for design_frame_append). Returns inline problems if any.',
    inputSchema: object({ name: { type: 'string' }, page, html: { type: 'string' }, width: size, height: size, x: position, y: position }, ['name'])
  },
  {
    name: 'design_frame_append',
    description: 'Stream a frame in 1-4 KB sections in document order. start: true opens/clears; done: true saves and validates.',
    inputSchema: object({ frame_id: frameId, html_chunk: { type: 'string' }, start: { type: 'boolean' }, done: { type: 'boolean' } }, ['frame_id', 'html_chunk'])
  },
  {
    name: 'design_frame_set',
    description: 'Replace a frame with a complete HTML document. Prefer design_frame_edit for small changes.',
    inputSchema: object({ frame_id: frameId, html: { type: 'string' } }, ['frame_id', 'html'])
  },
  {
    name: 'design_frame_edit',
    description: 'Replace one exact snippet (old_str, new_str) or an atomic batch (edits) in a frame. Each old_str must match once.',
    inputSchema: object({
      frame_id: frameId,
      old_str: { type: 'string' },
      new_str: { type: 'string' },
      edits: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: object({ old_str: { type: 'string' }, new_str: { type: 'string' } }, ['old_str', 'new_str'])
      }
    }, ['frame_id'])
  },
  {
    name: 'design_frame_update',
    description: 'Rename, resize, reposition, or move a frame to another page.',
    inputSchema: object({ frame_id: frameId, name: { type: 'string' }, page, width: size, height: size, x: position, y: position }, ['frame_id'])
  },
  { name: 'design_frame_delete', description: 'Delete a frame and its HTML file.', inputSchema: object({ frame_id: frameId }, ['frame_id']) },
  {
    name: 'design_preview',
    description: 'Return the live composed HTML/CSS/JS preview path, frame size, used tokens/components, and static validation problems.',
    inputSchema: object({ frame_id: frameId })
  },
  {
    name: 'design_inspect',
    description: 'Inspect a frame via headless HTML/CSS/JS analysis (tokens, components, contrast, widths, syntax, a11y) plus live layout checks when a renderer is connected.',
    inputSchema: object({ frame_id: frameId, selectors: { type: 'array', items: { type: 'string' }, maxItems: 20 } }, ['frame_id'])
  },
  { name: 'design_reference', description: 'View a user-pasted reference image (e.g. references/moodboard.png).', inputSchema: object({ file: { type: 'string' } }, ['file']) },
  { name: 'design_selection', description: 'Read elements selected by the user on the canvas (frame, selector, text, HTML, box).', inputSchema: object({}) },
  {
    name: 'design_capture',
    description: 'Capture a running http/https page as a locked baseline frame (works in headless mode). Redesign in a separate frame.',
    inputSchema: object({ url: { type: 'string' }, name: { type: 'string' }, width: size, height: size }, ['url'])
  },
  {
    name: 'design_tokens',
    description: 'Read design tokens. format: css (default), tailwind, json, or markdown. Filter to one frame with used_by.',
    inputSchema: object({
      format: { type: 'string', enum: ['css', 'tailwind', 'json', 'markdown'] },
      used_by: { type: 'string', description: 'Frame id to include only tokens used by that frame.' }
    })
  },
  {
    name: 'design_tokens_set',
    description: 'Set or delete (null) tokens ({ type, value, description? }; alias with {other-token}) and theme overrides. Frames use var(--name).',
    inputSchema: object({ tokens: { type: 'object' }, themes: { type: 'object' } })
  },
  {
    name: 'design_components',
    description: 'List component summaries, or read HTML via name, names (batch), or all: true.',
    inputSchema: object({
      name: { type: 'string' },
      names: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      all: { type: 'boolean' }
    })
  },
  {
    name: 'design_component_set',
    description: 'Create or update a component: optional <!-- desc -->, optional <style>, one root element, <slot name="x">default</slot>.',
    inputSchema: object({ name: { type: 'string' }, html: { type: 'string' } }, ['name', 'html'])
  },
  { name: 'design_component_delete', description: 'Delete a component by name.', inputSchema: object({ name: { type: 'string' } }, ['name']) },
  { name: 'design_status', description: 'Show a short progress status line on the canvas.', inputSchema: object({ text: { type: 'string' } }, ['text']) }
]

const READ_TOOLS = new Set(['design_reference', 'design_canvas', 'design_frame_get', 'design_preview', 'design_inspect', 'design_tokens', 'design_components'])
const designIdProperty = { type: 'string', description: 'Design id from design_list.' }

export const CODE_DESIGN_TOOLS: Tool[] = [
  { name: 'design_list', description: 'List workspace designs and their frames.', inputSchema: object({}) },
  ...DESIGN_TOOLS.filter((tool) => READ_TOOLS.has(tool.name)).map((tool): Tool => ({
    ...tool,
    inputSchema: { ...tool.inputSchema, properties: { design_id: designIdProperty, ...tool.inputSchema.properties }, required: ['design_id', ...(tool.inputSchema.required ?? [])] }
  }))
]

export const DESIGN_GUIDE = `# Designing in Anvil

Each frame is a standalone HTML/CSS/JS document. New frames stay hidden behind a placeholder until your turn ends; delete scratch frames before finishing.

## Workflow
1. Call design_canvas to inspect pages and frames, and update design_status as you move between steps.
   Check user-pasted references/ with design_reference before designing. New frames go on the viewed page unless page is passed.
2. New screen: create with design_frame_create (name + size) and stream via design_frame_append (1-4 KB sections in order; start: true first, done: true last), starting with <!doctype html>, <head>/<style>, then <body> sections.
3. Edits: users can edit frames directly on the canvas, so inspect current HTML with design_frame_get first (use view: "outline" and selector or start_line/end_line slices to save tokens). Apply single or batched edits with design_frame_edit (edits: [...]); use design_frame_set only for full rewrites.
4. Validation & preview: writes automatically return inline problems when static HTML/CSS/JS issues exist (missing components/slots, undefined tokens, external URLs, JS syntax errors, contrast, small text, fixed-width overflow, a11y). Fix every reported problem. Use design_inspect for element styles and live layout checks when connected, and design_preview for the live composed HTML/CSS/JS preview path.

## Talking to the user
Report progress through design_status, not chat messages. Do not narrate steps or restate what frames show.
End with a brief summary of created or updated frames and only essential notes or blocking questions.

## Frames
- Sizes: desktop ${DEFAULT_FRAME_SIZE.width}x${DEFAULT_FRAME_SIZE.height}, mobile 390x844, tablet 834x1194, card 480x360. One screen and viewport per frame.
- Never embed iframes, the running app, or another frame. Capture existing screens with design_capture and redesign in a separate frame.
- Sandboxed: no external network URLs. Use system fonts, inline SVG, CSS gradients, or files under assets/.
- Use realistic copy, a <style> block with CSS custom properties, and prefer CSS over scripts.

## Tokens & components
- Store shared values via design_tokens_set (Tailwind-style names: color-primary, font-sans, text-lg, spacing-4, radius-md, shadow-sm) and reference them as var(--name). Themes override tokens via <html data-theme="dark">. Read compact CSS or frame-scoped tokens via design_tokens (used_by).
- Extract repeated UI into components with design_component_set and instantiate via <anvil-use component="pricing-card" data-variant="pro"><template slot="title">Pro</template></anvil-use>. Prefix component classes with the component name. Batch-read components with design_components (names or all: true).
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
function positiveInt(args: Record<string, unknown>, name: string): number | undefined {
  const value = args[name]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`)
  }
  return value
}
function boolean(args: Record<string, unknown>, name: string): boolean {
  const value = args[name]
  if (value !== undefined && typeof value !== 'boolean') throw new Error(`${name} must be a boolean`)
  return value === true
}

function filterTokens(tokens: DesignTokens, names: Set<string>): DesignTokens {
  const filteredTokens: DesignTokens['tokens'] = {}
  for (const name of Object.keys(tokens.tokens)) {
    if (names.has(name)) filteredTokens[name] = tokens.tokens[name]
  }
  const filteredThemes: DesignTokens['themes'] = {}
  for (const [theme, values] of Object.entries(tokens.themes)) {
    const entries = Object.entries(values).filter(([name]) => names.has(name))
    if (entries.length) filteredThemes[theme] = Object.fromEntries(entries)
  }
  return { tokens: filteredTokens, themes: filteredThemes }
}

function isBrowserHostUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /desktop browser host|browser host is unavailable|not connected/i.test(message)
}

function mergeLiveInspection(headless: HeadlessInspectResult, live: LiveInspectPayload) {
  const problems: HeadlessProblem[] = [...headless.problems]
  const seen = new Set(problems.map((problem) => `${problem.kind}:${problem.selector ?? ''}`))
  if (Array.isArray(live.problems)) {
    for (const entry of live.problems) {
      if (!entry || typeof entry !== 'object' || typeof entry.kind !== 'string') continue
      const selector = typeof entry.selector === 'string' ? entry.selector : null
      const key = `${entry.kind}:${selector ?? ''}`
      if (seen.has(key) || problems.length >= 60) continue
      seen.add(key)
      problems.push({
        kind: entry.kind,
        selector,
        detail: typeof entry.detail === 'string' ? entry.detail : ''
      })
    }
  }

  let elements: Array<CompactElementDescriptor & { box?: LiveBox }> = headless.elements
  if (Array.isArray(live.elements) && live.elements.length) {
    const bySelector = new Map<string, LiveElement[]>()
    for (const entry of live.elements) {
      if (!entry || typeof entry !== 'object' || typeof entry.selector !== 'string') continue
      const bucket = bySelector.get(entry.selector) ?? []
      bucket.push(entry)
      bySelector.set(entry.selector, bucket)
    }
    if (headless.elements.length) {
      elements = headless.elements.map((entry) => {
        const match = bySelector.get(entry.selector)?.shift()
        return match?.box ? { ...entry, box: match.box } : entry
      })
    } else {
      elements = live.elements
        .filter((entry): entry is LiveElement & { selector: string } => Boolean(entry && typeof entry === 'object' && typeof entry.selector === 'string'))
        .map((entry) => ({
          selector: entry.selector,
          tag: typeof entry.tag === 'string' ? entry.tag : '',
          ...(entry.text ? { text: entry.text } : {}),
          ...(entry.box ? { box: entry.box } : {}),
          ...(entry.style ? { style: entry.style } : {}),
          ...(entry.error ? { error: entry.error } : {})
        }))
    }
  }

  return {
    ...headless,
    mode: 'live' as const,
    ...(live.document && typeof live.document === 'object' ? { document: live.document } : {}),
    problems,
    elements
  }
}

async function inspectFrameDiagnostics(designs: Designs, workspaceId: string, designId: string, frameId: string): Promise<HeadlessProblem[]> {
  const [canvas, library] = await Promise.all([
    designs.canvas(workspaceId, designId),
    designs.resolvedLibrary(workspaceId, designId)
  ])
  const entry = canvas.frames.find((candidate) => candidate.id === frameId)
  if (!entry) return []
  const html = await designs.frameHtml(workspaceId, designId, entry.id, false).catch(() => '')
  if (!html.trim()) return []
  return inspectFrameHeadless(html, { width: entry.width, height: entry.height, library }).problems
}

async function inspectDesignDiagnostics(designs: Designs, workspaceId: string, designId: string, componentName?: string): Promise<DiagnosticProblem[]> {
  const [canvas, library] = await Promise.all([
    designs.canvas(workspaceId, designId),
    designs.resolvedLibrary(workspaceId, designId)
  ])
  const problems: DiagnosticProblem[] = []
  let matchedFrames = 0
  for (const entry of canvas.frames) {
    if (entry.locked || designs.frames.busy(designId, entry.id)) continue
    const html = await designs.frameHtml(workspaceId, designId, entry.id, false).catch(() => '')
    if (!html.trim()) continue
    if (componentName !== undefined && !outlineFrame(html, library).componentsUsed.includes(componentName)) continue
    matchedFrames++
    const remaining = 40 - problems.length
    if (remaining <= 0) break
    const result = inspectFrameHeadless(html, { width: entry.width, height: entry.height, library, maxProblems: remaining })
    for (const problem of result.problems) problems.push({ frame_id: entry.id, ...problem })
  }
  if (componentName !== undefined && matchedFrames === 0 && library.components.has(componentName)) {
    const probe = `<!doctype html><html><body><anvil-use component="${componentName}"></anvil-use></body></html>`
    const result = inspectFrameHeadless(probe, { width: DEFAULT_FRAME_SIZE.width, height: DEFAULT_FRAME_SIZE.height, library })
    for (const problem of result.problems) {
      if (COMPONENT_STANDALONE_KINDS.has(problem.kind)) problems.push(problem)
    }
  }
  return problems
}

function attachProblems<T extends object>(result: T, problems: DiagnosticProblem[]): T & { problems?: DiagnosticProblem[] } {
  return problems.length ? { ...result, problems } : result
}

export interface DesignToolOwner {
  workspaceId: string
  designId?: string
  taskId: string
}

export async function callDesignTool(designs: Designs, owner: DesignToolOwner, name: string, input: unknown, render?: FrameRenderer, capture?: PageCapturer): Promise<unknown> {
  if (!owner.designId) return callReadOnlyDesignTool(designs, owner, name, input, render)
  return runDesignTool(designs, { ...owner, designId: owner.designId }, name, input, render, capture)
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
  const renderFrame = async (captureImage: boolean, script?: string, scale: 1 | 2 = 1): Promise<DesignRenderResult> => {
    const request = await designs.renderRequest(workspaceId, designId, frame(), { capture: captureImage, script, scale })
    if (!render) throw new Error('Renderer is unavailable')
    return render(taskId, request)
  }
  const geometry = () => ({ width: number(args, 'width', 1), height: number(args, 'height', 1), x: number(args, 'x'), y: number(args, 'y') })
  switch (name) {
    case 'design_guide': {
      const project = designs.linkedProject(workspaceId, designId)
      return project ? `${DESIGN_GUIDE}
## Linked project
This design is linked to the project ${JSON.stringify(project.name)} at ${project.path}.
Read its components, styles, and screens there to match or redesign it. Never modify its source code, Git history, or branches.

## Running the app
To redesign an existing screen, capture it from the running app with design_capture and design the new version beside the locked baseline.
If the app is not running, start it yourself without asking: install dependencies, create a local env file from its example with development secrets, start needed local services, apply migrations and seed data, then run the dev server in the background logging to a file. Leave the app running when finished and share its URL. Ask only when real credentials, paid services, or production data are needed.
` : DESIGN_GUIDE
    }
    case 'design_canvas': {
      const canvas = await designs.canvas(workspaceId, designId)
      const viewed = designs.viewedPage(designId)
      return { ...canvas, viewing: canvas.pages.some((entry) => entry.id === viewed) ? viewed : canvas.pages[0].id }
    }
    case 'design_frame_get': {
      const id = frame()
      if (args.composed !== undefined && typeof args.composed !== 'boolean') throw new Error('composed must be a boolean')
      if (args.changes !== undefined && typeof args.changes !== 'boolean') throw new Error('changes must be a boolean')
      const rawView = text(args, 'view', false)
      if (rawView !== undefined && !['source', 'outline', 'composed', 'diff'].includes(rawView)) {
        throw new Error('view must be source, outline, composed or diff')
      }
      const selector = text(args, 'selector', false)
      if (selector !== undefined && !selector.trim()) throw new Error('selector must be a non-empty string')
      const startLine = positiveInt(args, 'start_line')
      const endLine = positiveInt(args, 'end_line')
      if (startLine !== undefined && endLine !== undefined && startLine > endLine) {
        throw new Error('start_line must be less than or equal to end_line')
      }
      const view = (rawView ?? (args.changes === true ? 'diff' : args.composed === true ? 'composed' : 'source')) as 'source' | 'outline' | 'composed' | 'diff'
      if (view === 'outline' && (selector !== undefined || startLine !== undefined || endLine !== undefined)) {
        throw new Error('selector, start_line and end_line cannot be used with view: outline')
      }
      const [sourceHtml, library] = await Promise.all([
        designs.frameHtml(workspaceId, designId, id, false),
        designs.resolvedLibrary(workspaceId, designId)
      ])
      const outline = outlineFrame(sourceHtml, library)
      if (view === 'outline') {
        return {
          frame_id: id,
          view: 'outline',
          lines: outline.lines,
          bytes: outline.bytes,
          ...(outline.title ? { title: outline.title } : {}),
          ...(outline.theme ? { theme: outline.theme } : {}),
          tokensUsed: outline.tokensUsed,
          componentsUsed: outline.componentsUsed,
          outline: outline.outline
        }
      }
      if (view === 'diff') {
        const diff = await designs.frameChanges(workspaceId, designId, id)
        if (diff !== null) {
          return {
            frame_id: id,
            view: 'diff',
            diff,
            lines: outline.lines,
            bytes: outline.bytes,
            tokensUsed: outline.tokensUsed,
            componentsUsed: outline.componentsUsed
          }
        }
      }
      const targetHtml = view === 'composed' ? composeFrame(sourceHtml, library) : sourceHtml
      if (selector !== undefined || startLine !== undefined || endLine !== undefined) {
        const section = extractFrameSection(targetHtml, { selector, startLine, endLine })
        return {
          frame_id: id,
          html: section.html,
          startLine: section.startLine,
          endLine: section.endLine,
          lines: section.totalLines,
          bytes: section.totalBytes,
          ...(section.selector !== undefined ? { selector: section.selector, matches: section.matches } : {}),
          tokensUsed: outline.tokensUsed,
          componentsUsed: outline.componentsUsed
        }
      }
      const stats = view === 'composed' ? extractFrameSection(targetHtml, {}) : { totalLines: outline.lines, totalBytes: outline.bytes }
      return {
        frame_id: id,
        html: targetHtml,
        lines: stats.totalLines,
        bytes: stats.totalBytes,
        tokensUsed: outline.tokensUsed,
        componentsUsed: outline.componentsUsed
      }
    }
    case 'design_preview': {
      const id = text(args, 'frame_id', false)
      const [canvas, library] = await Promise.all([
        designs.canvas(workspaceId, designId),
        designs.resolvedLibrary(workspaceId, designId)
      ])
      if (id !== undefined) {
        const entry = canvas.frames.find((candidate) => candidate.id === id)
        if (!entry) throw new Error('Frame not found')
        const html = await designs.frameHtml(workspaceId, designId, entry.id, false)
        const inspection = inspectFrameHeadless(html, { width: entry.width, height: entry.height, library })
        return {
          frame_id: entry.id,
          name: entry.name,
          preview_path: designs.previewPath(workspaceId, designId, entry.id),
          width: entry.width,
          height: entry.height,
          ...(inspection.theme ? { theme: inspection.theme } : {}),
          tokensUsed: inspection.tokensUsed,
          componentsUsed: inspection.componentsUsed,
          problems: inspection.problems
        }
      }
      const tokensUsed = new Set<string>()
      const componentsUsed = new Set<string>()
      const problems: DiagnosticProblem[] = []
      const previews = await Promise.all(canvas.frames.map(async (entry) => {
        const html = await designs.frameHtml(workspaceId, designId, entry.id, false).catch(() => '')
        const inspection = inspectFrameHeadless(html, { width: entry.width, height: entry.height, library })
        for (const token of inspection.tokensUsed) tokensUsed.add(token)
        for (const component of inspection.componentsUsed) componentsUsed.add(component)
        for (const problem of inspection.problems) {
          if (problems.length < 40) problems.push({ frame_id: entry.id, ...problem })
        }
        return {
          frame_id: entry.id,
          name: entry.name,
          page: entry.page,
          width: entry.width,
          height: entry.height,
          preview_path: designs.previewPath(workspaceId, designId, entry.id)
        }
      }))
      return {
        preview_path: designs.previewPath(workspaceId, designId),
        frames: previews,
        tokensUsed: [...tokensUsed].sort(),
        componentsUsed: [...componentsUsed].sort(),
        problems
      }
    }
    case 'design_capture': {
      const url = text(args, 'url')!
      let parsed: URL
      try { parsed = new URL(url) } catch { throw new Error('url must be an absolute http or https URL') }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('url must be an absolute http or https URL')
      const width = number(args, 'width', 1) ?? DEFAULT_FRAME_SIZE.width
      const height = number(args, 'height', 1) ?? DEFAULT_FRAME_SIZE.height
      const clampedWidth = Math.min(width, 8_000)
      const clampedHeight = Math.min(height, 8_000)
      let html: string | undefined
      if (capture) {
        try {
          const { result } = await capture(taskId, { url: parsed.href, width: clampedWidth, height: clampedHeight, script: captureScript() })
          html = JSON.parse(result ?? 'null') as string
        } catch (error) {
          if (!isBrowserHostUnavailable(error)) {
            throw new Error(`Could not capture ${parsed.href}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      if (html === undefined) {
        try {
          html = await capturePageHeadless(parsed.href, { width: clampedWidth, height: clampedHeight })
        } catch (error) {
          throw new Error(`Could not capture ${parsed.href}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (typeof html !== 'string' || !html) throw new Error(`Could not capture ${parsed.href}: the page returned nothing`)
      const label = text(args, 'name', false)?.trim() || `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
      const created = await frames.create(workspaceId, designId, taskId, { name: `Baseline · ${label}`, html, width, height, locked: true })
      const problems = await inspectFrameDiagnostics(designs, workspaceId, designId, created.id)
      return attachProblems(created, problems)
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
      const format = args.format ?? 'css'
      if (!['json', 'css', 'tailwind', 'markdown'].includes(format as string)) throw new Error('format must be css, tailwind, json or markdown')
      const usedBy = text(args, 'used_by', false)
      if (usedBy === undefined) return designs.exportTokens(workspaceId, designId, format as 'json' | 'css' | 'tailwind' | 'markdown')
      const [html, library] = await Promise.all([
        designs.frameHtml(workspaceId, designId, usedBy, false),
        designs.resolvedLibrary(workspaceId, designId)
      ])
      const used = new Set(outlineFrame(html, library).tokensUsed)
      return exportTokens(filterTokens(library.tokens, used), format as 'json' | 'css' | 'tailwind' | 'markdown')
    }
    case 'design_tokens_set': {
      if (args.tokens === undefined && args.themes === undefined) throw new Error('Pass tokens, themes or both')
      const updated = await designs.setTokens(workspaceId, designId, { tokens: args.tokens, themes: args.themes })
      const problems = await inspectDesignDiagnostics(designs, workspaceId, designId)
      return attachProblems(updated, problems)
    }
    case 'design_components': {
      const componentName = text(args, 'name', false)
      const all = boolean(args, 'all')
      const rawNames = args.names
      let names: string[] | undefined
      if (rawNames !== undefined) {
        if (!Array.isArray(rawNames) || !rawNames.length || rawNames.length > 50 || rawNames.some((entry) => typeof entry !== 'string' || !entry.trim())) {
          throw new Error('names must be an array of 1 to 50 component names')
        }
        names = rawNames.map((entry) => entry.trim())
      }
      const modeCount = Number(componentName !== undefined) + Number(names !== undefined) + Number(all)
      if (modeCount > 1) throw new Error('Pass only one of name, names, or all')
      if (componentName !== undefined) return designs.component(workspaceId, designId, componentName)
      if (names !== undefined) {
        const library = await designs.resolvedLibrary(workspaceId, designId)
        const components: Array<{ name: string; description?: string; slots: string[]; html: string }> = []
        const missing: string[] = []
        for (const entry of new Set(names)) {
          const component = library.components.get(entry)
          if (!component) missing.push(entry)
          else components.push({ name: component.name, ...(component.description ? { description: component.description } : {}), slots: component.slots, html: component.source })
        }
        return missing.length ? { components, missing } : { components }
      }
      if (all) {
        const library = await designs.resolvedLibrary(workspaceId, designId)
        return {
          components: [...library.components.values()].map((component) => ({
            name: component.name,
            ...(component.description ? { description: component.description } : {}),
            slots: component.slots,
            html: component.source
          }))
        }
      }
      return (await designs.library(workspaceId, designId)).components
    }
    case 'design_component_set': {
      const componentName = text(args, 'name')!
      const summary = await designs.setComponent(workspaceId, designId, componentName, text(args, 'html')!)
      const problems = await inspectDesignDiagnostics(designs, workspaceId, designId, componentName)
      return attachProblems(summary, problems)
    }
    case 'design_component_delete':
      await designs.deleteComponent(workspaceId, designId, text(args, 'name')!)
      return { deleted: text(args, 'name') }
    case 'design_frame_create': {
      const html = text(args, 'html', false)
      const created = await frames.create(workspaceId, designId, taskId, { name: text(args, 'name'), page: text(args, 'page', false), html, ...geometry() })
      if (!html?.trim()) return created
      const problems = await inspectFrameDiagnostics(designs, workspaceId, designId, created.id)
      return attachProblems(created, problems)
    }
    case 'design_frame_append': {
      const id = frame()
      const appended = await frames.append(workspaceId, designId, taskId, id, text(args, 'html_chunk')!, boolean(args, 'start'), boolean(args, 'done'))
      if (appended.open) return appended
      const problems = await inspectFrameDiagnostics(designs, workspaceId, designId, id)
      return attachProblems(appended, problems)
    }
    case 'design_frame_set': {
      const id = frame()
      const updated = await frames.set(workspaceId, designId, taskId, id, text(args, 'html')!)
      const problems = await inspectFrameDiagnostics(designs, workspaceId, designId, id)
      return attachProblems(updated, problems)
    }
    case 'design_frame_edit': {
      const id = frame()
      let updated
      if (args.edits !== undefined) {
        if (args.old_str !== undefined || args.new_str !== undefined) {
          throw new Error('Pass either edits or old_str/new_str, not both')
        }
        if (!Array.isArray(args.edits) || !args.edits.length || args.edits.length > 50) {
          throw new Error('edits must be an array of 1 to 50 { old_str, new_str } objects')
        }
        const batch: FrameEdit[] = args.edits.map((entry, index) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`edits[${index}] must be an object with old_str and new_str`)
          }
          const item = entry as Record<string, unknown>
          for (const key of Object.keys(item)) {
            if (key !== 'old_str' && key !== 'new_str') throw new Error(`Unsupported argument: edits[${index}].${key}`)
          }
          if (typeof item.old_str !== 'string') throw new Error(`edits[${index}].old_str must be a string`)
          if (typeof item.new_str !== 'string') throw new Error(`edits[${index}].new_str must be a string`)
          return { old_str: item.old_str, new_str: item.new_str }
        })
        updated = await frames.editBatch(workspaceId, designId, taskId, id, batch)
      } else {
        if (args.old_str === undefined) throw new Error('Missing argument: old_str')
        if (args.new_str === undefined) throw new Error('Missing argument: new_str')
        updated = await frames.edit(workspaceId, designId, taskId, id, text(args, 'old_str')!, text(args, 'new_str')!)
      }
      const problems = await inspectFrameDiagnostics(designs, workspaceId, designId, id)
      return attachProblems(updated, problems)
    }
    case 'design_frame_update': return frames.update(workspaceId, designId, taskId, frame(), { name: text(args, 'name', false), page: text(args, 'page', false), ...geometry() })
    case 'design_frame_delete':
      await frames.remove(workspaceId, designId, taskId, frame())
      return { deleted: frame() }
    case 'design_inspect': {
      const selectors = args.selectors ?? []
      if (!Array.isArray(selectors) || selectors.length > 20 || selectors.some((selector) => typeof selector !== 'string' || !selector.trim())) {
        throw new Error('selectors must be up to 20 CSS selectors')
      }
      const id = frame()
      const [canvas, library] = await Promise.all([
        designs.canvas(workspaceId, designId),
        designs.resolvedLibrary(workspaceId, designId)
      ])
      const entry = canvas.frames.find((candidate) => candidate.id === id)
      if (!entry) throw new Error('Frame not found')
      const html = await designs.frameHtml(workspaceId, designId, entry.id, false)
      const headless = inspectFrameHeadless(html, { width: entry.width, height: entry.height, library, selectors })
      if (!render) return headless
      try {
        const { result } = await renderFrame(false, inspectScript(selectors))
        if (result !== undefined) {
          const live = JSON.parse(result) as LiveInspectPayload
          if (live && typeof live === 'object') return mergeLiveInspection(headless, live)
        }
      } catch {
      }
      return headless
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

  port(): number | undefined {
    const address = this.server?.listening ? this.server.address() : undefined
    return address && typeof address === 'object' ? address.port : undefined
  }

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
