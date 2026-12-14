import { randomBytes } from 'node:crypto'
import { createAdaptorServer, type HttpBindings, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { MAX_CREW_BRIEF_LENGTH, MAX_CREW_NOTES_LENGTH, type CrewAssignment, type CrewRole } from '@anvil/protocol/crews'

export interface CrewToolConnection {
  url: string
  headers: Record<string, string>
  close(): void
}

export interface CrewToolOwner {
  taskId: string
  workerId: string
  role: CrewRole
  duty?: CrewAssignment['duty']
}

export const CREW_TOOLS: Tool[] = [
  {
    name: 'anvil_ask_user',
    description: 'Ask the user what only they can answer. Pass one `question`, or up to 5 related `questions` at once so the user answers them together. When there are obvious choices, offer 2 to 4 short `options` per question; the user picks one or types their own answer. All answers come back to you in one message once every question is answered. Keep working on a safe assumption meanwhile.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', minLength: 1, description: 'A single free-text question.' },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          description: 'Several questions asked together, each with optional suggested answers.',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', minLength: 1 },
              options: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Short, distinct suggested answers. The user may still type their own.' }
            },
            required: ['question'],
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'anvil_submit_verdict',
    description: 'Submit your verdict on the builder\'s work, exactly once. "pass" means the user\'s request is met. "fail" needs at least one concrete finding the builder can act on.',
    inputSchema: {
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['pass', 'fail'] },
        summary: { type: 'string', minLength: 1, description: 'One or two sentences on what you checked and what you found.' },
        findings: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              severity: { type: 'string', enum: ['high', 'medium', 'low'] },
              body: { type: 'string', minLength: 1, description: 'The problem and how you know, specific enough to fix without asking.' },
              file: { type: 'string', description: 'Repository-relative path, when the problem has one.' },
              line: { type: 'integer', minimum: 1 }
            },
            required: ['severity', 'body'],
            additionalProperties: false
          }
        }
      },
      required: ['verdict', 'summary'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_choose_pattern',
    description: 'Record how this task should run. Call exactly once. quotes must be exact substrings of the user\'s request.',
    inputSchema: {
      type: 'object',
      properties: {
        complexity: { type: 'string', enum: ['simple', 'medium', 'split', 'difficult'] },
        pattern: { type: 'string', enum: ['single', 'builder-verifier', 'lanes', 'best-of-n', 'council'] },
        reviewers: { type: 'boolean', description: 'True when the change is large or risky enough for specialist reviewers.' },
        reasons: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string', minLength: 1 } },
        quotes: { type: 'array', maxItems: 5, items: { type: 'string', minLength: 1 }, description: 'Exact substrings of the user\'s request that drove the choice.' }
      },
      required: ['complexity', 'pattern', 'reviewers', 'reasons'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_route',
    description: 'Choose who handles the user\'s request or latest message, exactly once for each. Anvil delivers the user\'s words itself, exactly as written; you choose the recipient and may add a brief in your own words.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start_crew', 'deliver', 'start_builder', 'answer'], description: '"start_crew" starts the crew while it has not started yet; "answer" replies to the user yourself.' },
        recipients: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1 }, description: 'For "deliver": handles of the agents that receive the message, such as "agent-2".' },
        reply: { type: 'string', description: 'For "answer": your whole reply to the user.' },
        pipeline: { type: 'boolean', description: 'Required for "deliver" and "start_builder". True when the message asks for a code change the crew should build and check again. False when it only asks for an errand, such as opening a pull request, pushing or running a command: the agent does it and the crew does not rerun its checks.' },
        reason: { type: 'string', minLength: 1, maxLength: 300, description: 'One short sentence on why, shown to the user.' },
        brief: { type: 'string', maxLength: MAX_CREW_BRIEF_LENGTH, description: `Optional with "start_crew", "start_builder" and "deliver", never with "answer": your markdown brief for the agents that build or plan the change, shown to them after the user's verbatim words and labelled as yours. Where the relevant code is, what to build, constraints, how to verify and what to report back. Never sent to verifiers, reviewers or jurors. At most ${MAX_CREW_BRIEF_LENGTH} characters.` },
        complexity: { type: 'string', enum: ['simple', 'medium', 'split', 'difficult'], description: 'With "start_crew" when the user chose Auto: how complex the request is.' },
        pattern: { type: 'string', enum: ['single', 'builder-verifier', 'lanes', 'best-of-n', 'council'], description: 'With "start_crew" when the user chose Auto: how the crew works.' },
        reviewers: { type: 'boolean', description: 'With "start_crew" when the user chose Auto: true when the change is risky enough for specialist reviewers.' },
        reasons: { type: 'array', maxItems: 5, items: { type: 'string', minLength: 1 }, description: 'With "start_crew" when the user chose Auto: why this pattern.' },
        quotes: { type: 'array', maxItems: 5, items: { type: 'string', minLength: 1 }, description: 'With "start_crew" when the user chose Auto: exact substrings of the user\'s request that drove the choice.' }
      },
      required: ['action', 'reason'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_write_notes',
    description: `Replace your whole notes document with \`notes\`. Anvil keeps it for you and briefs any new session of yours from it, so it is your only memory of earlier turns. Each call overwrites the previous notes; nothing is appended. At most ${MAX_CREW_NOTES_LENGTH} characters.`,
    inputSchema: {
      type: 'object',
      properties: {
        notes: { type: 'string', description: 'The complete notes, in your own words: decisions the user made, standing preferences, what is open, and what the user is waiting on.' }
      },
      required: ['notes'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_define_lanes',
    description: 'Split the task into lanes that can be built at the same time. Paths must not overlap between lanes. quotes must be exact substrings of the user\'s request.',
    inputSchema: {
      type: 'object',
      properties: {
        lanes: {
          type: 'array', minItems: 1, maxItems: 6,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 40 },
              paths: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1 }, description: 'Repository-relative folders or files this lane owns.' },
              quotes: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1 } },
              summary: { type: 'string', maxLength: 600, description: 'Your coordination note for this lane, shown labelled as yours.' },
              brief: { type: 'string', maxLength: MAX_CREW_BRIEF_LENGTH, description: `Optional markdown brief for this lane's builder, shown labelled as yours: the files and functions it touches, constraints, how to verify and what to report back. Replaces the crew's brief for this lane. At most ${MAX_CREW_BRIEF_LENGTH} characters.` }
            },
            required: ['name', 'paths', 'quotes', 'summary'],
            additionalProperties: false
          }
        }
      },
      required: ['lanes'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_submit_findings',
    description: 'Submit your review findings for your lens, exactly once. Use an empty list when you found nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', minLength: 1 },
        findings: {
          type: 'array', maxItems: 50,
          items: {
            type: 'object',
            properties: {
              severity: { type: 'string', enum: ['high', 'medium', 'low'] },
              body: { type: 'string', minLength: 1 },
              file: { type: 'string' },
              line: { type: 'integer', minimum: 1 }
            },
            required: ['severity', 'body'],
            additionalProperties: false
          }
        }
      },
      required: ['summary', 'findings'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_submit_proposal',
    description: 'Submit your proposal (or, as the orchestrator, the synthesised plan), exactly once.',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string', minLength: 1, maxLength: 120 }, body: { type: 'string', minLength: 1 } },
      required: ['title', 'body'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_cast_vote',
    description: 'Rank every proposal label, best first, exactly once.',
    inputSchema: {
      type: 'object',
      properties: { ranking: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } }, rationale: { type: 'string', minLength: 1 } },
      required: ['ranking', 'rationale'],
      additionalProperties: false
    }
  },
  {
    name: 'anvil_report',
    description: 'Report progress or completion to the crew checklist. Use status "done" when your part is finished.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['in_progress', 'done'] }, summary: { type: 'string', minLength: 1 } },
      required: ['status', 'summary'], additionalProperties: false
    }
  }
]

/** Which crew tools each role may call. */
export const CREW_ROLE_TOOLS: Record<CrewRole, string[]> = {
  orchestrator: ['anvil_choose_pattern', 'anvil_define_lanes', 'anvil_submit_proposal', 'anvil_route', 'anvil_write_notes', 'anvil_ask_user'],
  builder: ['anvil_ask_user', 'anvil_report'],
  verifier: ['anvil_submit_verdict'],
  reviewer: ['anvil_submit_findings'],
  lane: ['anvil_ask_user', 'anvil_report'],
  candidate: ['anvil_report'],
  seat: ['anvil_submit_proposal'],
  juror: ['anvil_cast_vote']
}

/** Tools only the orchestrator that receives user messages may call. */
export const CREW_ROUTER_TOOLS = ['anvil_write_notes']

export function crewToolsFor(role: CrewRole, duty?: CrewAssignment['duty']): Tool[] {
  const allowed = CREW_ROLE_TOOLS[role].filter((name) => duty === 'route' || !CREW_ROUTER_TOOLS.includes(name))
  return CREW_TOOLS.filter((tool) => allowed.includes(tool.name))
}

export function crewToolArguments(role: CrewRole, name: string, input: unknown, duty?: CrewAssignment['duty']): Record<string, unknown> {
  const definition = crewToolsFor(role, duty).find((tool) => tool.name === name)
  if (!definition) throw new Error(`The ${role} role cannot call ${name}`)
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object')
  const args = input as Record<string, unknown>
  const allowed = Object.keys(definition.inputSchema.properties ?? {})
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new Error(`Unsupported argument: ${key}`)
  for (const required of definition.inputSchema.required ?? []) if (!(required in args)) throw new Error(`Missing argument: ${required}`)
  return args
}

export type CrewToolHandler = (owner: CrewToolOwner, name: string, args: Record<string, unknown>) => unknown | Promise<unknown>

interface ActiveOwner extends CrewToolOwner {
  active: boolean
  turn: number
}

/** A per-worker MCP capability, accepted only while that worker's turn is running. */
export class CrewToolServer {
  private readonly owners = new Map<string, ActiveOwner>()
  private server?: ServerType
  private starting?: Promise<string>
  private closed = false

  port(): number | undefined {
    const address = this.server?.listening ? this.server.address() : undefined
    return address && typeof address === 'object' ? address.port : undefined
  }

  constructor(private readonly handle: CrewToolHandler) {}

  private start(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Crew tools are closed'))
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
    if (this.closed) throw new Error('Crew tools are closed')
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
      const protocol = new Server({ name: 'anvil_crew', version: '1.0.0' }, { capabilities: { tools: {} } })
      protocol.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: crewToolsFor(owner.role, owner.duty) }))
      protocol.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        try {
          if (this.closed || !owner.active || owner.turn !== turn || this.owners.get(authorization) !== owner) throw new Error('Agent turn has ended')
          const args = crewToolArguments(owner.role, params.name, params.arguments ?? {}, owner.duty)
          const result = await this.handle({ taskId: owner.taskId, workerId: owner.workerId, role: owner.role, ...(owner.duty ? { duty: owner.duty } : {}) }, params.name, args)
          return { content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }) }] }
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
          reject(new Error('Crew tools did not bind'))
          return
        }
        resolve(`http://127.0.0.1:${address.port}/mcp`)
      })
    })
  }

  async open(owner: CrewToolOwner): Promise<CrewToolConnection> {
    const url = await this.start()
    if (this.closed) throw new Error('Crew tools are closed')
    let entry = [...this.owners.entries()].find(([, existing]) => existing.taskId === owner.taskId && existing.workerId === owner.workerId)
    if (!entry) {
      entry = [`Bearer ${randomBytes(32).toString('hex')}`, { ...owner, active: false, turn: 0 }]
      this.owners.set(...entry)
    }
    const [authorization, active] = entry
    if (active.active) throw new Error('Crew tools are already active for this worker')
    active.role = owner.role
    active.duty = owner.duty
    active.active = true
    active.turn++
    let released = false
    return {
      url,
      headers: { Authorization: authorization },
      close: () => {
        if (released) return
        released = true
        active.active = false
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
