import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { MAX_SESSION_NOTES_LENGTH, type SessionQuestion } from '@anvil/protocol/task-sessions'

export interface ProjectToolConnection {
  url: string
  headers: Record<string, string>
  close(): void
}

export type ProjectSource = { kind: 'new'; name: string } | { kind: 'clone'; url: string } | { kind: 'folder'; path: string }

export interface FactoryChoice {
  dependsOn?: string[]
  expectedFiles?: string[]
  factoryId?: string
  routingReason?: string
}

export type ProjectToolCall =
  | { name: 'anvil_list_projects' }
  | { name: 'anvil_create_project'; source: ProjectSource; prompt?: string } & FactoryChoice
  | { name: 'anvil_start_task'; projectId: string; prompt: string; title?: string } & FactoryChoice
  | { name: 'anvil_write_notes'; notes: string }
  | { name: 'anvil_steer_task'; taskId: string }
  | { name: 'anvil_get_task_report'; taskId: string }
  | { name: 'anvil_mark_task_shipped'; taskId: string; landedCommit?: string }
  | { name: 'anvil_ask_user' } & Pick<SessionQuestion, 'title' | 'context' | 'options' | 'recommended' | 'taskId'>

export type ProjectToolHandler = (taskId: string, call: ProjectToolCall) => Promise<unknown>

interface Owner {
  taskId: string
  active: boolean
  turn: number
}

const promptProperty = { type: 'string', minLength: 1, maxLength: 100_000 }

export const PROJECT_TOOLS: Tool[] = [{
  name: 'anvil_list_projects',
  description: 'List the projects in this Anvil workspace with their ids and folders.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }
}, {
  name: 'anvil_create_project',
  description: 'Add a project to Anvil so it shows in the user\'s sidebar and can run tasks. Give exactly one of name (a new empty Git repository in the workspace\'s projects folder), clone_url (clone a Git repository into that folder) or path (an absolute folder on this machine, created and initialized as a Git repository if it does not exist). Give prompt to also start a task in the new project with your agent; that task works on its own and you do not wait for it.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$', maxLength: 100, description: 'Folder and project name for a new empty project.' },
      clone_url: { type: 'string', maxLength: 2048, description: 'Git URL to clone.' },
      path: { type: 'string', maxLength: 4096, description: 'Absolute folder to add as a project.' },
      prompt: { ...promptProperty, description: 'Instructions for a task to start in the new project.' }
    },
    additionalProperties: false
  }
}, {
  name: 'anvil_start_task',
  description: 'Start a task in an existing Anvil project with your agent. The task works on its own in its own checkout and you do not wait for it; give it everything it needs in the prompt.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 60, description: 'Short task title for the run card, e.g. Add currency to receipts.' },
      project_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Project id from anvil_list_projects or anvil_create_project.' },
      prompt: { ...promptProperty, description: 'Instructions for the task.' }
    },
    required: ['project_id', 'prompt'],
    additionalProperties: false
  }
}]

function withFactoryChoice(tool: Tool): Tool {
  if (tool.name !== 'anvil_start_task' && tool.name !== 'anvil_create_project') return tool
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        ...(tool.name === 'anvil_start_task' ? {
          depends_on: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10, description: 'Earlier task IDs from this session to wait for. Same-project changes are included in the new worktree.' },
          expected_files: { type: 'array', items: { type: 'string' }, maxItems: 64, description: 'Known repository-relative paths this worker will edit. Used for early overlap warnings.' }
        } : {}),
        factory_id: { type: 'string', minLength: 1, maxLength: 255, description: 'In Auto, select the best factory id from this turn’s available factories when starting work.' },
        routing_reason: { type: 'string', minLength: 1, maxLength: 240, description: 'One brief sentence for the user explaining why this factory fits the request.' }
      }
    }
  }
}

export const SESSION_TOOLS: Tool[] = [...PROJECT_TOOLS.map(withFactoryChoice), {
  name: 'anvil_write_notes',
  description: `Append the latest complete user message verbatim to shared memory if it is worth retaining. Never paraphrase, infer decisions, or save tool results. Skip sensitive content. Total limit ${MAX_SESSION_NOTES_LENGTH} characters.`,
  inputSchema: {
    type: 'object',
    properties: {
      notes: { type: 'string', description: 'The entire latest user message exactly as written.' }
    },
    required: ['notes'],
    additionalProperties: false
  }
}, {
  name: 'anvil_get_task_report',
  description: 'Read the report of a task you started from this session: its status, changes, errors and the final message of its agent. Anvil also sends you this report when the task ends.',
  inputSchema: {
    type: 'object',
    properties: { task_id: { type: 'string', description: 'The task id that anvil_start_task returned.' } },
    required: ['task_id'],
    additionalProperties: false
  }
}, {
  name: 'anvil_steer_task',
  description: 'Send a correction to a running child task in this session. Select the task_id from the current task list. Anvil sends the latest user message automatically. If the target is ambiguous, ask which task. Never start a replacement or answer a gate.',
  inputSchema: {
    type: 'object',
    properties: { task_id: { type: 'string' } },
    required: ['task_id'],
    additionalProperties: false
  }
}, {
  name: 'anvil_mark_task_shipped',
  description: 'Move a finished task of this session from review to shipped after its work landed on the project\'s ship target branch outside Anvil. Anvil fetches the branch and checks that the work is there. It never merges or pushes.',
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string' },
      landed_commit: { type: 'string', pattern: '^[0-9a-fA-F]{7,64}$', description: 'Commit on the target branch that carries the work, only when it landed as a different commit (squash, cherry-pick or rebase).' }
    },
    required: ['task_id'],
    additionalProperties: false
  }
}, {
  name: 'anvil_ask_user',
  description: 'Show the user one decision as a card they can answer. The answer arrives later as a user message, so end your turn after asking. Returns no answer.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 160, description: 'The decision in one line.' },
      context: { type: 'string', maxLength: 4000, description: 'Short Markdown with the facts needed to decide and why you recommend an option.' },
      options: {
        type: 'array', minItems: 2, maxItems: 6,
        items: { type: 'object', properties: { label: { type: 'string', maxLength: 120 }, description: { type: 'string', maxLength: 300 } }, required: ['label'], additionalProperties: false }
      },
      recommended: { type: 'integer', minimum: 1, description: 'Number of the option you recommend, counted from 1.' },
      task_id: { type: 'string', description: 'The task of this session the decision is about.' }
    },
    required: ['title'],
    additionalProperties: false
  }
}]

function record(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object')
  const args = input as Record<string, unknown>
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new Error(`Unsupported argument: ${key}`)
  return args
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${field} must be a non-empty string of at most ${max} characters`)
  return value.trim()
}

function factoryChoice(args: Record<string, unknown>): FactoryChoice {
  if (args.factory_id === undefined && args.routing_reason === undefined) return {}
  return {
    factoryId: text(args.factory_id, 'factory_id', 255),
    routingReason: text(args.routing_reason, 'routing_reason', 240)
  }
}

export function projectToolCall(name: string, input: unknown): ProjectToolCall {
  if (name === 'anvil_list_projects') {
    record(input, [])
    return { name }
  }
  if (name === 'anvil_start_task') {
    const args = record(input, ['project_id', 'prompt', 'title', 'factory_id', 'routing_reason', 'depends_on', 'expected_files'])
    if (Array.isArray(args.depends_on) && !args.depends_on.length) {
      throw Error('Supply prerequisite task IDs returned by anvil_start_task in depends_on. Omit depends_on only for independent work.')
    }
    const strings = (field: string, limit: number, length: number) => {
      const values = args[field]
      if (!Array.isArray(values) || values.length > limit) throw Error('Invalid ' + field)
      return [...new Set(values.map(value => text(value, field, length)))]
    }
    return {
      name, ...factoryChoice(args), projectId: text(args.project_id, 'project_id', 200), prompt: text(args.prompt, 'prompt', 100_000),
      ...(args.depends_on === undefined ? {} : { dependsOn: strings('depends_on', 10, 200) }),
      ...(args.expected_files === undefined ? {} : { expectedFiles: strings('expected_files', 64, 1024) }),
      ...(args.title === undefined ? {} : { title: text(args.title, 'title', 60) })
    }
  }
  if (name === 'anvil_steer_task') {
    const args = record(input, ['task_id'])
    return { name, taskId: text(args.task_id, 'task_id', 200) }
  }
  if (name === 'anvil_get_task_report') {
    const args = record(input, ['task_id'])
    return { name, taskId: text(args.task_id, 'task_id', 200) }
  }
  if (name === 'anvil_mark_task_shipped') {
    const args = record(input, ['task_id', 'landed_commit'])
    if (args.landed_commit !== undefined && (typeof args.landed_commit !== 'string' || !/^[0-9a-f]{7,64}$/i.test(args.landed_commit))) {
      throw new Error('landed_commit must be a commit hash of 7 to 64 characters')
    }
    return { name, taskId: text(args.task_id, 'task_id', 200), ...(args.landed_commit === undefined ? {} : { landedCommit: args.landed_commit }) }
  }
  if (name === 'anvil_ask_user') {
    const args = record(input, ['title', 'context', 'options', 'recommended', 'task_id'])
    if (args.options !== undefined && (!Array.isArray(args.options) || args.options.length < 2 || args.options.length > 6)) throw new Error('options must list 2 to 6 choices')
    const options = (args.options as unknown[] | undefined)?.map((value) => {
      const option = record(value, ['label', 'description'])
      return { label: text(option.label, 'label', 120), ...(option.description === undefined ? {} : { description: text(option.description, 'description', 300) }) }
    })
    if (options && new Set(options.map((option) => option.label)).size < options.length) throw new Error('Each option needs a different label')
    const recommended = args.recommended
    if (recommended !== undefined && !(Number.isInteger(recommended) && Number(recommended) >= 1 && Number(recommended) <= (options?.length ?? 0))) {
      throw new Error('recommended must be the number of one of the options')
    }
    return {
      name, title: text(args.title, 'title', 160),
      ...(args.context === undefined ? {} : { context: text(args.context, 'context', 4000) }),
      ...(options ? { options } : {}),
      ...(recommended === undefined ? {} : { recommended: Number(recommended) - 1 }),
      ...(args.task_id === undefined ? {} : { taskId: text(args.task_id, 'task_id', 200) })
    }
  }
  if (name === 'anvil_write_notes') {
    const args = record(input, ['notes'])
    if (typeof args.notes !== 'string') throw new Error('notes must be a string')
    const notes = args.notes.trim()
    if (notes.length > MAX_SESSION_NOTES_LENGTH) throw new Error(`Your notes are ${notes.length} characters; the limit is ${MAX_SESSION_NOTES_LENGTH}. Skip this message.`)
    return { name, notes }
  }
  if (name === 'anvil_create_project') {
    const args = record(input, ['name', 'clone_url', 'path', 'prompt', 'factory_id', 'routing_reason'])
    const given = (['name', 'clone_url', 'path'] as const).filter((key) => args[key] !== undefined)
    if (given.length !== 1) throw new Error('Give exactly one of name, clone_url or path')
    const source: ProjectSource = given[0] === 'name' ? { kind: 'new', name: text(args.name, 'name', 100) }
      : given[0] === 'clone_url' ? { kind: 'clone', url: text(args.clone_url, 'clone_url', 2048) }
        : { kind: 'folder', path: text(args.path, 'path', 4096) }
    if (args.prompt === undefined && (args.factory_id !== undefined || args.routing_reason !== undefined)) throw Error('A factory requires a task prompt')
    return { name, source, ...factoryChoice(args), ...(args.prompt === undefined ? {} : { prompt: text(args.prompt, 'prompt', 100_000) }) }
  }
  throw new Error('Unknown project tool')
}

export class ProjectToolServer {
  private readonly owners = new Map<string, Owner>()
  private server?: ServerType
  private starting?: Promise<string>
  private closed = false

  constructor(private readonly handle: ProjectToolHandler, private readonly session: (taskId: string) => boolean = () => false) {}

  port(): number | undefined {
    const address = this.server?.listening ? this.server.address() : undefined
    return address && typeof address === 'object' ? address.port : undefined
  }

  private start(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Project tools are closed'))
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
    if (this.closed) throw new Error('Project tools are closed')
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
      const protocol = new Server({ name: 'anvil_projects', version: '1.0.0' }, { capabilities: { tools: {} } })
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this.session(owner.taskId) ? SESSION_TOOLS : PROJECT_TOOLS }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        try {
          if (this.closed || !owner.active || owner.turn !== turn || this.owners.get(authorization) !== owner) throw new Error('Agent turn has ended')
          const result = await this.handle(owner.taskId, projectToolCall(params.name, params.arguments ?? {}))
          return { content: [{ type: 'text', text: JSON.stringify(result) }] }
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
          reject(new Error('Project tools did not bind'))
          return
        }
        resolve(`http://127.0.0.1:${address.port}/mcp`)
      })
    })
  }

  async open(taskId: string): Promise<ProjectToolConnection> {
    const url = await this.start()
    if (this.closed) throw new Error('Project tools are closed')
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
