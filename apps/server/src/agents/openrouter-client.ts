import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { contextOccupancy, CONTEXT_COMPACTED } from '@anvil/protocol/task-context'
import type { TaskEventCategory, TaskUsage } from '@anvil/protocol/types'
import type { AgentExecutor, TaskEvent, TaskInput, TaskResult, TaskSteeringInput } from './agent-executor'
import { retryableAgentFailure } from './agent-failure'
import { openRouterDirectory, openRouterModels, readOpenRouterKey, replaceFile, streamChat, type OpenRouterModel } from './openrouter'
import { codemodeTool } from './codemode'
import { localTools, openMcpTools, type AgentTool, type ToolImage, type ToolResult } from './openrouter-tools'
import { StreamingTextOutput } from './streaming-text-output'
import { ToolOutput, toolInputDescription, toolInputTitle } from './tool-output'
import type { WorkspaceExecutionContext } from './workspace-execution'

const COMPACT_AT = 0.8
const MAX_INSTRUCTION_CHARS = 32_000
const COMPACT_PROMPT = 'Summarize this conversation so another agent can continue the work without it. Include the request and its constraints, decisions, files read and changed, commands run with their results, open problems and the next steps. Reply with the summary only.'

type JsonObject = Record<string, unknown>

interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null | JsonObject[]
  tool_calls?: ToolCall[]
  tool_call_id?: string
  reasoning?: string
  reasoning_details?: JsonObject[]
}

interface Session {
  model: string
  messages: Message[]
}

interface Execution {
  taskId: string
  sessionId?: string
  controller: AbortController
  completion: Promise<unknown>
  steering?: string[]
}

export const missingOpenRouterSession = (id: string): string => `The saved OpenRouter session ${id} is unavailable.`

function sessionPath(workspace: WorkspaceExecutionContext, id: string): string {
  if (!/^[\w-]+$/.test(id)) throw new Error('Invalid OpenRouter session identifier')
  return join(openRouterDirectory(workspace), 'sessions', `${id}.json`)
}

async function loadSession(workspace: WorkspaceExecutionContext, id: string): Promise<Session | undefined> {
  try {
    return JSON.parse(await readFile(sessionPath(workspace, id), 'utf8')) as Session
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw failure
  }
}

async function projectInstructions(cwd: string): Promise<string> {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const contents = await readFile(join(cwd, name), 'utf8').catch(() => '')
    if (contents.trim()) return `\n\nProject instructions from ${name}:\n${contents.slice(0, MAX_INSTRUCTION_CHARS)}`
  }
  return ''
}

async function systemPrompt(input: TaskInput): Promise<string> {
  return [
    'You are a software engineering agent working in Anvil. Complete the user\'s request with the tools provided, then reply with a short summary of the result.',
    'Read the relevant code before you change it, follow the conventions of the project, and change only what the request needs. Check your work with the project\'s own tests or tools when you can. Never claim work or checks that you did not do.',
    input.readOnly ? 'This turn is read-only. You can inspect files but not change them or run commands.' : 'Commands run without approval, so avoid destructive ones that the user did not ask for.',
    `Working directory: ${input.cwd}`,
    `Platform: ${process.platform}. Date: ${new Date().toISOString().slice(0, 10)}.`
  ].join('\n') + await projectInstructions(input.cwd)
}

const imagePart = (image: ToolImage): JsonObject => ({
  type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString('base64')}` }
})

function appendReasoning(details: JsonObject[], value: unknown): void {
  if (!Array.isArray(value)) return
  for (const item of value as JsonObject[]) {
    const previous = details.at(-1)
    const field = item.type === 'reasoning.text' ? 'text' : item.type === 'reasoning.summary' ? 'summary' : undefined
    if (previous && field && previous.type === item.type && previous.index === item.index) {
      const joined = `${previous[field] ?? ''}${item[field] ?? ''}`
      Object.assign(previous, Object.fromEntries(Object.entries(item).filter(([, entry]) => entry != null)), { [field]: joined })
    } else {
      details.push({ ...item })
    }
  }
}

export class OpenRouterClient implements AgentExecutor {
  private readonly executions = new Set<Execution>()
  private closed = false

  constructor(private readonly options: { workspace: WorkspaceExecutionContext }) {}

  async close(): Promise<void> {
    this.closed = true
    for (const execution of this.executions) execution.controller.abort()
    await Promise.allSettled([...this.executions].map((execution) => execution.completion))
  }

  async steer(input: TaskSteeringInput): Promise<void> {
    if (!input.message.trim()) throw new Error('A steering message needs some text')
    const execution = [...this.executions].find((entry) => entry.taskId === input.taskId)
    if (!execution) throw new Error('This task has no active OpenRouter turn')
    if (execution.sessionId !== input.sessionId) throw new Error('The task session changed. Try sending again.')
    if (!execution.steering || execution.controller.signal.aborted) throw new Error('OpenRouter is not ready for steering. Wait for an active turn and try again.')
    execution.steering.push(input.message)
  }

  compact(input: TaskInput, onEvent: (event: TaskEvent) => void): Promise<TaskResult> {
    if (!input.resumeSessionId) throw new Error('Compaction requires a saved session')
    return this.execute({ ...input, compactOnly: true, images: undefined, resumeFallbackPrompt: undefined }, onEvent)
  }

  async execute(input: TaskInput, onEvent: (event: TaskEvent) => void): Promise<TaskResult> {
    const failed = (error: string): TaskResult => ({ taskId: input.taskId, issueId: input.issueId, status: 'failed', output: '', changedFiles: [], error })
    if (this.closed) return failed('OpenRouter is shutting down')
    if ([...this.executions].some((entry) => entry.taskId === input.taskId || (input.resumeSessionId && entry.sessionId === input.resumeSessionId))) {
      return failed('This OpenRouter session already has an active turn')
    }
    const controller = new AbortController()
    const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal
    const execution: Execution = { taskId: input.taskId, sessionId: input.resumeSessionId, controller, completion: Promise.resolve() }
    const turn = new OpenRouterTurn(input, this.options.workspace, onEvent, signal, execution).run()
    execution.completion = turn
    this.executions.add(execution)
    try {
      return await turn
    } finally {
      this.executions.delete(execution)
    }
  }
}

class OpenRouterTurn {
  private readonly text: StreamingTextOutput
  private readonly toolOutput: ToolOutput
  private readonly changedFiles = new Set<string>()
  private readonly replies: string[] = []
  private readonly usage: TaskUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null }
  private readonly session: Session = { model: '', messages: [] }
  private sessionId: string = randomUUID()
  private apiKey = ''
  private model!: OpenRouterModel
  private system = ''
  private tools: AgentTool[] = []
  private advertised: AgentTool[] = []
  private contextUsed = 0
  private requests = 0
  private accepted = false

  constructor(
    private readonly input: TaskInput,
    private readonly workspace: WorkspaceExecutionContext,
    private readonly onEvent: (event: TaskEvent) => void,
    private readonly signal: AbortSignal,
    private readonly execution: Execution
  ) {
    this.text = new StreamingTextOutput(input, onEvent)
    this.toolOutput = new ToolOutput(input, onEvent)
  }

  async run(): Promise<TaskResult> {
    const { input } = this
    let status: TaskResult['status'] = 'failed'
    let error: string | undefined
    let retry: TaskResult['retry']
    let closeTools: (() => Promise<void>) | undefined
    try {
      this.signal.throwIfAborted()
      if (input.workspace.workspaceId !== this.workspace.workspaceId) throw new Error('This OpenRouter client belongs to a different workspace.')
      if (!isAbsolute(input.cwd)) throw new Error('OpenRouter requires an absolute working directory')
      if (!input.model) throw new Error('Choose an OpenRouter model before starting this task.')
      this.apiKey = await readOpenRouterKey(this.workspace)
      const model = (await openRouterModels(this.signal)).find((entry) => entry.id === input.model)
      if (!model) throw new Error(`OpenRouter does not list ${input.model} as a model with tool support. Choose another model.`)
      this.model = model
      if (input.reasoningEffort !== undefined && !model.efforts.includes(input.reasoningEffort)) {
        throw new Error(`${model.name} does not support the ${input.reasoningEffort} thinking level. Choose another level.`)
      }
      if (input.images?.length && !model.imageInput) throw new Error(`${model.name} does not accept images. Choose another model or remove the images.`)
      const prompt = await this.openSession()
      const connected = await openMcpTools(input.mcpServers, this.signal, (message) => this.line(message, 'system'))
      closeTools = connected.close
      const local = localTools(input)
      const available = [...local, ...connected.tools]
      const codemode = codemodeTool(available, (name, args, signal) =>
        this.runTool({ id: randomUUID(), type: 'function', function: { name, arguments: args } }, signal))
      this.advertised = [...local, codemode]
      this.tools = [...available, codemode]
      this.system = await systemPrompt(input)
      this.signal.throwIfAborted()
      input.beforeDispatch?.()
      if (input.compactOnly) {
        await this.compact()
      } else {
        this.session.messages.push({
          role: 'user', content: input.images?.length ? [{ type: 'text', text: prompt }, ...input.images.map(imagePart)] : prompt
        })
        await this.save()
        await this.loop(prompt)
      }
      status = 'succeeded'
    } catch (failure) {
      status = this.signal.aborted ? 'cancelled' : 'failed'
      if (status === 'failed') {
        error = failure instanceof Error ? failure.message : String(failure)
        retry = retryableAgentFailure(failure)
      }
    } finally {
      this.execution.steering = undefined
      this.text.flush()
      await closeTools?.()
    }
    if (error) this.line(error, 'error')
    if (status === 'cancelled') this.line('Task cancelled.', 'system')
    return {
      taskId: input.taskId, issueId: input.issueId, status, sessionId: this.execution.sessionId, error, retry,
      output: this.replies.join('\n'), changedFiles: [...this.changedFiles], ...(this.requests ? { usage: { ...this.usage } } : {})
    }
  }

  private line(text: string, category: TaskEventCategory): void {
    this.onEvent({ type: 'output', event: {
      id: randomUUID(), taskId: this.input.taskId, issueId: this.input.issueId, ts: Date.now(), stream: 'system', kind: 'output', category, text
    } })
  }

  private async openSession(): Promise<string> {
    const { input } = this
    let prompt = input.prompt
    if (input.resumeSessionId) {
      const saved = await loadSession(this.workspace, input.resumeSessionId)
      if (saved) {
        this.sessionId = input.resumeSessionId
        this.session.messages = saved.model === this.model.id ? saved.messages
          : saved.messages.map(({ reasoning: _reasoning, reasoning_details: _details, ...message }) => message)
      } else {
        const message = missingOpenRouterSession(input.resumeSessionId)
        if (!input.resumeFallbackPrompt) throw new Error(message)
        this.line(`${message} Starting a new session from the saved task plan and branch; previous conversation history was not restored.`, 'system')
        prompt = input.resumeFallbackPrompt
      }
    }
    this.session.model = this.model.id
    this.execution.sessionId = this.sessionId
    this.onEvent({ type: 'session', taskId: input.taskId, sessionId: this.sessionId })
    return prompt
  }

  private async save(): Promise<void> {
    const path = sessionPath(this.workspace, this.sessionId)
    await mkdir(join(path, '..'), { recursive: true, mode: 0o700 })
    await replaceFile(path, JSON.stringify(this.session))
  }

  private async loop(prompt: string): Promise<void> {
    const steering: string[] = this.execution.steering = []
    const window = Math.min(this.model.contextLength ?? Infinity, this.input.compactWindow ?? Infinity)
    while (true) {
      if (this.contextUsed > window * COMPACT_AT) await this.compact(prompt)
      const { message, finishReason } = await this.request(this.session.messages)
      if (message.tool_calls) {
        await this.runTools(message, message.tool_calls)
      } else {
        if (finishReason === 'length') throw new Error('The model reached its output limit before finishing its reply.')
        if (finishReason === 'content_filter') throw new Error('The model provider blocked this reply.')
        if (!message.content) throw new Error('The model returned an empty reply.')
        this.session.messages.push(message)
        if (!steering.length) this.execution.steering = undefined
        await this.save()
        if (!steering.length) return
      }
      if (steering.length) {
        this.session.messages.push(...steering.splice(0).map((content): Message => ({ role: 'user', content })))
        await this.save()
      }
    }
  }

  private async compact(prompt?: string): Promise<void> {
    const { message } = await this.request([...this.session.messages, { role: 'user', content: COMPACT_PROMPT }], true)
    if (typeof message.content !== 'string' || !message.content.trim()) throw new Error('The model returned an empty summary.')
    this.session.messages = [{
      role: 'user',
      content: `Summary of the earlier conversation:\n${message.content}${prompt ? `\n\nThe current request, verbatim:\n${prompt}\n\nContinue this request from where the summary ends.` : ''}`
    }]
    await this.save()
    this.contextUsed = 0
    this.onEvent({ type: 'context', taskId: this.input.taskId, contextUsed: null, contextSize: null })
    this.line(CONTEXT_COMPACTED, 'system')
  }

  private async request(messages: Message[], summary = false): Promise<{ message: Message; finishReason?: string }> {
    const key = `request-${++this.requests}`
    let content = ''
    let reasoning = ''
    let finishReason: string | undefined
    const details: JsonObject[] = []
    const calls = new Map<number, ToolCall>()
    const body = {
      model: this.model.id, session_id: this.sessionId,
      messages: [{ role: 'system', content: this.system }, ...messages],
      tools: this.advertised.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } })),
      ...(summary ? { tool_choice: 'none' } : {}),
      ...(this.input.reasoningEffort ? { reasoning: { effort: this.input.reasoningEffort } } : {}),
      ...(this.model.id.replace(/^~/, '').startsWith('anthropic/') ? { cache_control: { type: 'ephemeral' } } : {})
    }
    const accept = (): void => {
      if (this.accepted) return
      this.accepted = true
      this.input.onStarted?.()
    }
    for await (const event of streamChat(this.apiKey, body, this.signal, accept)) {
      if (event.usage) this.recordUsage(event.usage as JsonObject)
      const choice = (event.choices as JsonObject[] | undefined)?.[0]
      if (!choice) continue
      if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason
      const delta = (choice.delta ?? {}) as JsonObject
      if (typeof delta.reasoning === 'string' && delta.reasoning) {
        reasoning += delta.reasoning
        if (!summary) this.text.append(`${key}:thinking`, delta.reasoning, 'thinking')
      }
      appendReasoning(details, delta.reasoning_details)
      if (typeof delta.content === 'string' && delta.content) {
        if (!content) this.text.flush(`${key}:thinking`)
        content += delta.content
        if (!summary) this.text.append(`${key}:message`, delta.content, 'message')
      }
      for (const part of Array.isArray(delta.tool_calls) ? delta.tool_calls as JsonObject[] : []) {
        const index = typeof part.index === 'number' ? part.index : calls.size
        const call = calls.get(index) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } }
        const fields = (part.function ?? {}) as JsonObject
        if (typeof part.id === 'string' && part.id) call.id = part.id
        if (typeof fields.name === 'string' && fields.name) call.function.name = fields.name
        if (typeof fields.arguments === 'string') call.function.arguments += fields.arguments
        calls.set(index, call)
      }
    }
    this.text.flush()
    if (content && !summary) this.replies.push(content)
    const toolCalls = [...calls.values()].map((call) => ({ ...call, id: call.id || `call_${randomUUID()}` }))
    return {
      finishReason,
      message: {
        role: 'assistant', content: content || null,
        ...(details.length ? { reasoning_details: details } : reasoning ? { reasoning } : {}),
        ...(toolCalls.length && !summary ? { tool_calls: toolCalls } : {})
      }
    }
  }

  private recordUsage(value: JsonObject): void {
    const count = (entry: unknown): number => typeof entry === 'number' && Number.isFinite(entry) && entry > 0 ? entry : 0
    const inputTokens = count(value.prompt_tokens)
    const outputTokens = count(value.completion_tokens)
    const totalTokens = count(value.total_tokens) || inputTokens + outputTokens
    this.usage.inputTokens += inputTokens
    this.usage.outputTokens += outputTokens
    this.usage.cachedTokens += count((value.prompt_tokens_details as JsonObject | null | undefined)?.cached_tokens)
    this.usage.totalTokens += totalTokens
    if (typeof value.cost === 'number' && Number.isFinite(value.cost)) this.usage.costUsd = (this.usage.costUsd ?? 0) + value.cost
    this.contextUsed = totalTokens
    this.onEvent({ type: 'usage', taskId: this.input.taskId, usage: { ...this.usage } })
    this.onEvent({ type: 'context', taskId: this.input.taskId, ...contextOccupancy(totalTokens, this.model.contextLength) })
  }

  private async runTools(message: Message, calls: ToolCall[]): Promise<void> {
    const results: Message[] = []
    const images: ToolImage[] = []
    for (const call of calls) {
      const result = this.signal.aborted ? { text: 'Cancelled before it ran.', failed: true } : await this.runTool(call)
      results.push({ role: 'tool', tool_call_id: call.id, content: result.images?.length && !this.model.imageInput ? `${result.text}\nThis model cannot view images.` : result.text })
      images.push(...result.images ?? [])
    }
    for (const call of calls) {
      try { JSON.parse(call.function.arguments || '{}') } catch { call.function.arguments = '{}' }
    }
    this.session.messages.push(message, ...results)
    if (images.length && this.model.imageInput) {
      this.session.messages.push({ role: 'user', content: [{ type: 'text', text: 'Images returned by the tools above:' }, ...images.map(imagePart)] })
    }
    await this.save()
    this.signal.throwIfAborted()
  }

  private async runTool(call: ToolCall, signal = this.signal): Promise<ToolResult> {
    const outputId = `${this.requests}:${call.id}`
    const tool = this.tools.find((entry) => entry.name === call.function.name)
    let args: unknown
    let result: ToolResult
    try {
      args = JSON.parse(call.function.arguments || '{}')
    } catch {}
    const valid = args !== null && typeof args === 'object' && !Array.isArray(args)
    this.toolOutput.use(outputId, tool?.label ?? call.function.name, toolInputDescription(valid ? args : call.function.arguments), undefined, toolInputTitle(args))
    try {
      if (!tool) throw new Error(`Unknown tool: ${call.function.name}`)
      if (!valid) throw new Error('The tool arguments are not a valid JSON object')
      result = await tool.run(args as JsonObject, signal)
    } catch (failure) {
      result = { text: this.signal.aborted ? 'Cancelled.' : failure instanceof Error ? failure.message : String(failure), failed: true }
    }
    if (result.edit) {
      this.changedFiles.add(result.edit.path)
      this.toolOutput.edits(outputId, [result.edit.change])
    }
    this.toolOutput.finish(outputId, result.text, 'completed', result.failed === true, result.images?.map((image) => image.bytes))
    return result
  }
}
