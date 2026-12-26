import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { AgentDefinition, TaskUsage } from '@anvil/protocol/types'
import type { AgentExecutor, TaskEvent, TaskInput, TaskResult } from './agent-executor'
import type { WorkspaceExecutionContext } from './workspace-execution'
import { closeAgentServer } from './agent-server-process'
import { resolveCommand } from './resolve'
import { StreamingTextOutput } from './streaming-text-output'

export interface AntigravityAccountStatus {
  connected: boolean
}

const accessFile = (workspace: WorkspaceExecutionContext) => join(workspace.directory, 'antigravity-cli.enabled')

export function antigravityEnabled(workspace: WorkspaceExecutionContext): boolean {
  return existsSync(accessFile(workspace))
}

export function setAntigravityEnabled(workspace: WorkspaceExecutionContext, enabled: boolean): void {
  const path = accessFile(workspace)
  if (!enabled) rmSync(path, { force: true })
  else if (!existsSync(path)) writeFileSync(path, '', { flag: 'wx', mode: 0o600 })
}

export function antigravityWorkspaceEnvironment(workspace: WorkspaceExecutionContext): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(workspace.environment).filter(([key]) =>
    !/^(GEMINI_|GOOGLE_|GCLOUD_|CLOUDSDK_|VERTEX_|ANTIGRAVITY_API_KEY$)/i.test(key)))
}

function executable() {
  const resolved = resolveCommand('agy')
  if (!resolved || resolved.viaShell) throw new Error('Install the Antigravity CLI and make agy available on PATH.')
  return resolved
}

async function query(workspace: WorkspaceExecutionContext, args: string[], signal?: AbortSignal): Promise<string | null> {
  const { command, prefixArgs } = executable()
  return new Promise((resolve, reject) => {
    const child = execFile(command, [...prefixArgs, ...args], {
      cwd: workspace.home, env: { ...antigravityWorkspaceEnvironment(workspace), NO_COLOR: '1' },
      windowsHide: true, timeout: 20_000, maxBuffer: 256_000, signal
    }, (error, stdout) => {
      if (!error) resolve(stdout)
      else if (args[0] === 'login' && error.code === 1) resolve(null)
      else reject(new Error('Antigravity CLI unavailable. Check your agy version and workspace sign-in.'))
    })
    child.stdin?.end()
  })
}

export async function readAntigravityAccount(workspace: WorkspaceExecutionContext, signal?: AbortSignal): Promise<AntigravityAccountStatus> {
  return { connected: await query(workspace, ['login', '--status'], signal) !== null }
}

export async function discoverAntigravityModels(_agent: AgentDefinition, workspace: WorkspaceExecutionContext, signal?: AbortSignal) {
  if (!antigravityEnabled(workspace) || !(await readAntigravityAccount(workspace, signal)).connected) {
    return { models: [], error: 'Antigravity is not signed in for this workspace. Connect Antigravity in workspace accounts, then try again.' }
  }
  const output = await query(workspace, ['models'], signal)
  const displayByModel: Record<string, { name: string }> = Object.create(null)
  for (const line of output?.split(/\r?\n/) ?? []) {
    const [slug, name] = line.trim().split('\t')
    if (/^[\w][\w./:-]*$/.test(slug)) displayByModel[slug] = { name: name?.trim() || slug }
  }
  return { models: Object.keys(displayByModel), displayByModel }
}

function usageOf(value: Record<string, unknown>): TaskUsage {
  const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0
  const inputTokens = count(value.input_tokens)
  const outputTokens = count(value.output_tokens)
  return { inputTokens, outputTokens, cachedTokens: count(value.cache_read_tokens),
    totalTokens: count(value.total_tokens) || inputTokens + outputTokens, costUsd: null }
}

export class AntigravityCliClient implements AgentExecutor {
  private readonly active = new Map<AbortController, Promise<TaskResult>>()
  private closed = false

  constructor(private readonly options: { workspace: WorkspaceExecutionContext }) {}

  async close(): Promise<void> {
    this.closed = true
    for (const controller of this.active.keys()) controller.abort()
    await Promise.allSettled(this.active.values())
  }

  async execute(input: TaskInput, emit: (event: TaskEvent) => void): Promise<TaskResult> {
    const controller = new AbortController()
    const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal
    const turn = this.run(input, emit, signal)
    this.active.set(controller, turn)
    try {
      return await turn
    } catch (error) {
      return {
        taskId: input.taskId, issueId: input.issueId, output: '', changedFiles: [],
        status: signal.aborted ? 'cancelled' : 'failed',
        error: signal.aborted ? undefined : error instanceof Error ? error.message : 'Antigravity CLI failed'
      }
    } finally {
      this.active.delete(controller)
    }
  }

  private async run(input: TaskInput, emit: (event: TaskEvent) => void, signal: AbortSignal): Promise<TaskResult> {
    const { workspace } = this.options
    const { taskId, issueId } = input
    const result: TaskResult = { taskId, issueId, status: 'failed', output: '', changedFiles: [] }
    if (this.closed || signal.aborted) return { ...result, status: 'cancelled' }
    if (workspace.workspaceId !== input.workspace.workspaceId || input.readOnly || input.images?.length ||
        input.mcpServers?.some(server => server.required) || input.compactOnly) {
      return { ...result, error: 'Antigravity CLI supports text tasks in the current workspace without required Anvil tools.' }
    }
    if (!antigravityEnabled(workspace) || !(await readAntigravityAccount(workspace, signal)).connected) {
      return { ...result, error: 'Connect Antigravity in this workspace before starting a task.' }
    }
    signal.throwIfAborted()
    const { command, prefixArgs } = executable()
    const args = [...prefixArgs, '--input-format', 'stream-json', '--output-format', 'stream-json']
    if (input.model) args.push('--model', input.model)
    if (input.reasoningEffort) args.push('--effort', input.reasoningEffort)
    if (input.resumeSessionId) args.push('--conversation', input.resumeSessionId)
    input.beforeDispatch?.()
    signal.throwIfAborted()
    const child = spawn(command, args, {
      cwd: input.cwd, env: antigravityWorkspaceEnvironment(input.workspace), windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'ignore']
    })
    const closed = new Promise<number | null>(resolve => child.once('close', resolve))
    let stopping: Promise<void> | undefined
    const stop = () => { stopping ??= closeAgentServer(child, closed.then(() => {})) }
    const output = new StreamingTextOutput(input, emit)
    const lines = createInterface({ input: child.stdout })
    const fail = () => {
      result.error = 'Antigravity CLI stream failed. Check that agy supports stream-json input and output.'
      stop()
    }
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    lines.on('error', fail)
    lines.on('line', line => {
      if (!line.trim() || stopping) return
      try {
        const frame = JSON.parse(line)
        const step = frame.event === 'step_update' ? frame.step_update : undefined
        const final = frame.event === 'result' ? frame.result : undefined
        const sessionId = step?.conversation_id || final?.conversation_id
        if (typeof sessionId === 'string' && sessionId && !result.sessionId) {
          result.sessionId = sessionId
          emit({ type: 'session', taskId, sessionId })
        }
        if (step?.step_type === 'agent_response' && typeof step.text_delta === 'string') {
          result.output += step.text_delta
          output.append('reply', step.text_delta, 'message')
        }
        if (step?.step_type === 'tool' && step.state === 'DONE' && typeof step.tool_name === 'string') {
          output.flush()
          output.append('tool', step.tool_name, 'tool_use')
          output.flush()
        }
        if (!final) return
        if (typeof final.response === 'string' && final.response) {
          if (final.response.startsWith(result.output)) output.append('reply', final.response.slice(result.output.length), 'message')
          result.output = final.response
        }
        if (final.usage) {
          result.usage = usageOf(final.usage)
          emit({ type: 'usage', taskId, usage: result.usage })
        }
        if (final.status === 'SUCCESS') result.status = 'succeeded'
        else result.error = typeof final.error === 'string' ? final.error : 'Antigravity did not complete the request.'
      } catch { fail() }
    })
    signal.addEventListener('abort', stop, { once: true })
    try {
      child.once('spawn', () => {
        if (signal.aborted) return
        try {
          child.stdin.end(JSON.stringify({ event: 'user', message: { content: input.prompt } }) + '\n')
          input.onStarted?.()
        } catch { fail() }
      })
      const code = await closed
      if (signal.aborted) return { ...result, status: 'cancelled' }
      if (code !== 0 || result.status !== 'succeeded' || result.error) {
        return { ...result, status: 'failed', error: result.error ?? 'Antigravity exited without a successful result.' }
      }
      return result
    } finally {
      signal.removeEventListener('abort', stop)
      if (child.exitCode === null && child.signalCode === null) stop()
      await stopping
      output.flush()
    }
  }
}
