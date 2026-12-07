import { isAbsolute } from 'node:path'
import type { Client, SessionConfigOption } from '@agentclientprotocol/sdk'
import type { AgentClientProtocol, TaskEvent, TaskInput, TaskResult } from './agent-client-protocol'
import type { TaskSteeringInput } from './agent-executor'
import { AcpOutput } from './acp-output'
import { AcpConnection, type AcpOptions } from './acp-connection'
import type { AcpProfile } from './acp-profile'
import { LazyAgentServer } from './lazy-agent-server'
import { retryableAgentFailure } from './agent-failure'
import { acpConfigOption, acpLegacyModels, acpSelectValues, isAcpAuthenticationRequired, type AcpLegacyModels } from './acp-session-options'

interface AcpExecution {
  taskId: string
  server(): AcpConnection | undefined
  session(): string | undefined
  steer(input: TaskSteeringInput): Promise<void>
  client: Client
  diagnostic(text: string): void
}

function acpErrorText(failure: unknown): string {
  if (failure instanceof Error) return failure.message
  if (failure && typeof failure === 'object') {
    const record = failure as { message?: unknown; data?: { message?: unknown } }
    if (typeof record.message === 'string') return record.message
    if (typeof record.data?.message === 'string') return record.data.message
  }
  return String(failure)
}

function isStaleWorkerStartFailure(failure: unknown): boolean {
  return /starting worker:.*(?:no such file or directory|executable file not found)|fork\/exec.*no such file or directory/i.test(acpErrorText(failure))
}

/** One lazy ACP server, with separate sessions and output routing for each turn. */
export class AcpClient implements AgentClientProtocol {
  private readonly server = new LazyAgentServer<AcpConnection>()
  private readonly executions = new Set<AcpExecution>()
  private readonly detached = new Set<AcpConnection>()
  private closing?: Promise<void>
  private startingConnection?: AcpConnection

  constructor(private readonly profile: AcpProfile, private readonly options: AcpOptions = {}) {}

  close(): Promise<void> {
    if (this.closing) return this.closing
    const detached = [...this.detached]
    this.detached.clear()
    this.closing = Promise.all([this.server.close(), ...detached.map((conn) => conn.close())]).then(() => {})
    return this.closing
  }

  compact(input: TaskInput, onEvent: (event: TaskEvent) => void): Promise<TaskResult> {
    if ([...this.executions].some((entry) => entry.session() === input.resumeSessionId)) throw new Error('This session already has an active turn')
    if (!input.resumeSessionId) throw new Error('Compaction requires a saved session')
    if (!this.profile.compactionPrompt) throw new Error(`${this.profile.label} does not support context compaction`)
    return this.execute({ ...input, compactOnly: true, resumeFallbackPrompt: undefined, images: undefined }, onEvent)
  }

  async steer(input: TaskSteeringInput): Promise<void> {
    if (!input.message.trim()) throw new Error('A steering message needs some text')
    const execution = [...this.executions].find((entry) => entry.taskId === input.taskId)
    if (!execution) throw new Error(`This task has no active ${this.profile.label} turn`)
    await execution.steer(input)
  }

  async execute(input: TaskInput, onEvent: (event: TaskEvent) => void): Promise<TaskResult> {
    const { label } = this.profile
    const output = new AcpOutput(input, onEvent)
    let sessionId = input.resumeSessionId
    let status: TaskResult['status'] = 'failed'
    let stopReason: string | undefined
    let error: string | undefined
    let retry: TaskResult['retry']
    let connection: AcpConnection | undefined
    let startupTimer: ReturnType<typeof setTimeout> | undefined
    let cancelTimer: ReturnType<typeof setTimeout> | undefined
    let acceptingUpdates = false
    let sessionReady = false
    let rejectExecution: (error: Error) => void = () => {}
    const interrupted = new Promise<never>((_, reject) => { rejectExecution = reject })
    void interrupted.catch(() => {})
    const cancel = (): void => {
      if (connection && sessionId && acceptingUpdates) {
        void connection.rpc.cancel({ sessionId }).catch(() => {})
        // An unresponsive turn may still be executing tools. Retire the server
        // rather than report cancellation while leaving those tools running.
        cancelTimer = setTimeout(() => connection?.fail(new Error(`${label} did not acknowledge cancellation`)), this.options.cancelTimeoutMs ?? 2_000)
      } else {
        rejectExecution(new Error('Task cancelled.'))
      }
    }
    const execution: AcpExecution = {
      taskId: input.taskId,
      server: () => connection,
      session: () => sessionId,
      diagnostic: (text) => output.line(text, 'error', 'stderr'),
      steer: async (steering) => {
        if (input.compactOnly || !acceptingUpdates || !connection || !sessionId || input.signal?.aborted) {
          throw new Error(`${label} is not ready for steering. Wait for an active turn and try again.`)
        }
        if (steering.sessionId !== sessionId) throw new Error('The task session changed. Try sending again.')
        // ACP answers session/prompt only once the session goes idle, so
        // awaiting the response would block steering for the rest of the
        // turn. The agent queues the message into the running turn and its
        // updates stream through this execution's session routing.
        void connection.rpc.prompt({ sessionId, prompt: [{ type: 'text', text: steering.message }] }).catch((failure) => {
          if (acceptingUpdates) output.line(`Steering message failed: ${failure instanceof Error ? failure.message : String(failure)}`, 'error', 'system')
        })
      },
      client: {
        sessionUpdate: async (notification) => {
          if (acceptingUpdates && notification.sessionId === sessionId) {
            input.onStarted?.()
            output.update(notification.update)
          }
        },
        requestPermission: async (request) => {
          if (input.readOnly || input.signal?.aborted || !acceptingUpdates) {
            return { outcome: { outcome: 'cancelled' } }
          }
          const option = request.options.find((option) => option.kind === 'allow_once')
          output.line(`${option ? 'Allowed' : 'Cancelled'} tool permission: ${request.toolCall.title ?? request.toolCall.toolCallId}`, 'system', 'system')
          return option
            ? { outcome: { outcome: 'selected', optionId: option.optionId } }
            : { outcome: { outcome: 'cancelled' } }
        }
      }
    }
    this.executions.add(execution)
    try {
      input.signal?.throwIfAborted()
      if (this.closing) throw new Error(`${label} server is shutting down`)
      if (!isAbsolute(input.cwd)) throw new Error('ACP requires an absolute working directory')
      input.signal?.addEventListener('abort', cancel, { once: true })
      if (this.options.workspace) {
        if (input.workspace.workspaceId !== this.options.workspace.workspaceId) throw new Error(`${label} task belongs to a different workspace`)
        this.profile.requireWorkspaceModel(input.model)
      }
      const acquireConnection = async (): Promise<AcpConnection> => {
        const ready = this.server.get(() => {
          const command = this.options.command ?? this.profile.command
          output.line(`$ ${command} ${(this.options.args ?? this.profile.args).join(' ')}`, 'system', 'system')
          const server: AcpConnection = new AcpConnection(this.options.workspace?.home ?? this.options.serverCwd ?? input.cwd, this.profile, this.options, {
            sessionUpdate: async (notification) => {
              for (const active of this.executions) {
                if (active.server() === server && active.session() === notification.sessionId) {
                  await active.client.sessionUpdate(notification)
                }
              }
            },
            requestPermission: async (request) => {
              const active = [...this.executions].find((entry) => entry.server() === server && entry.session() === request.sessionId)
                ?? [...this.executions].reverse().find((entry) => entry.server() === server)
              return active ? active.client.requestPermission(request) : { outcome: { outcome: 'cancelled' } }
            }
          }, (text) => {
            for (const active of this.executions) if (active.server() === server) active.diagnostic(text)
          })
          connection = server
          this.startingConnection = server
          return server
        }, async (server) => {
          try {
            await server.initialize()
          } finally {
            if (this.startingConnection === server) this.startingConnection = undefined
          }
        })
        const resolved = await Promise.race([ready, interrupted])
        connection = resolved
        return resolved
      }
      const request = <Response>(promise: Promise<Response>): Promise<Response> => Promise.race([promise, connection!.failure, interrupted])
      const mcpServers = (input.mcpServers ?? []).map((server) => ({
        type: 'http' as const, name: server.name, url: server.url,
        headers: Object.entries(server.headers).map(([name, value]) => ({ name, value }))
      }))
      let configOptions: SessionConfigOption[] = []
      let legacyModels: AcpLegacyModels | undefined
      let activeConnection!: AcpConnection
      let activeSessionId!: string
      for (let attempt = 0; attempt < 2; attempt += 1) {
        activeConnection = await acquireConnection()
        input.signal?.throwIfAborted()
        if (input.images?.length) {
          if (!activeConnection.supportsImages) throw new Error(`This ${label} server does not support image prompts. Update ${label} or remove the images.`)
          if (this.profile.requireImageModel) {
            if (!this.options.catalogue) throw new Error(`${label} model capability discovery is unavailable.`)
            const catalogue = await Promise.race([this.options.catalogue(), interrupted])
            this.profile.requireImageModel(catalogue, input.model)
          }
        }
        if (attempt === 0) output.line(`cwd: ${input.cwd}`, 'system', 'system')
        startupTimer = setTimeout(() => connection?.fail(new Error(`${label} ACP session startup timed out.`)), this.options.startupTimeoutMs ?? 60_000)
        if (mcpServers.length && !activeConnection.supportsHttpMcp) throw new Error(`${label} must support HTTP MCP servers to use Anvil task tools. Update ${label}.`)
        try {
          if (input.resumeSessionId) {
            if (!activeConnection.supportsLoadSession) throw new Error(`${label} does not support loading sessions`)
            sessionId = input.resumeSessionId
            activeSessionId = sessionId
            const session = await request(activeConnection.rpc.loadSession({ sessionId: activeSessionId, cwd: input.cwd, mcpServers }))
            configOptions = session.configOptions ?? []
            legacyModels = acpLegacyModels(session)
          } else {
            const session = await request(activeConnection.rpc.newSession({ cwd: input.cwd, mcpServers }))
            sessionId = session.sessionId
            activeSessionId = sessionId
            configOptions = session.configOptions ?? []
            legacyModels = acpLegacyModels(session)
            const readOnly = this.profile.readOnly
            if (input.readOnly && readOnly.kind === 'session-mode') {
              const mode = configOptions.find((option) => option.category === 'mode' || option.id === 'mode')
              if (mode && acpSelectValues(mode).some((option) => option.value === readOnly.mode)) {
                const selection = await request(activeConnection.rpc.setSessionConfigOption({ sessionId: activeSessionId, configId: mode.id, value: readOnly.mode }))
                configOptions = selection.configOptions
              } else if (readOnly.fallback !== 'deny-permissions') {
                throw new Error(`This ${label} server does not offer read-only ${readOnly.mode} mode for PR drafting.`)
              } else if (session.modes?.availableModes.some((available) => available.id === readOnly.mode)) {
                await request(activeConnection.rpc.setSessionMode({ sessionId: activeSessionId, modeId: readOnly.mode }))
              }
            }
          }
          break
        } catch (failure) {
          if (attempt === 0 && !input.signal?.aborted && isStaleWorkerStartFailure(failure)) {
            clearTimeout(startupTimer)
            startupTimer = undefined
            const stale = activeConnection
            const shared = [...this.executions].some((entry) => entry !== execution && entry.server() === stale)
            connection = undefined
            if (shared) {
              this.detached.add(stale)
              this.server.detach(stale)
            } else {
              await this.server.retire(stale)
            }
            output.line(`${label} binary changed; restarting ACP server.`, 'system', 'system')
            continue
          }
          throw failure
        }
      }
      input.signal?.throwIfAborted()
      onEvent({ type: 'session', taskId: input.taskId, sessionId: activeSessionId })
      if (input.model) {
        const configId = acpConfigOption(configOptions, 'model')?.id ?? this.profile.modelConfigId
        if (configId) {
          const selection = await request(activeConnection.rpc.setSessionConfigOption({ sessionId: activeSessionId, configId, value: input.model }))
          configOptions = selection.configOptions
        } else if (legacyModels?.available.some((model) => model.value === input.model)) {
          await request(activeConnection.rpc.extMethod('session/set_model', { sessionId: activeSessionId, modelId: input.model }))
        } else {
          throw new Error(`${label} does not offer model ${input.model}. Available models: ${legacyModels?.available.map((model) => model.value).join(', ') || 'none advertised'}`)
        }
      }
      if (input.reasoningEffort !== undefined) {
        const effort = configOptions.find((option) => option.category === 'thought_level')
          ?? configOptions.find((option) => option.id === 'effort')
        const availableEfforts = acpSelectValues(effort).map((option) => option.value)
        if (!effort || !availableEfforts.includes(input.reasoningEffort)) {
          throw new Error(`${label} does not advertise reasoning effort ${input.reasoningEffort} for this model. Available efforts: ${availableEfforts.join(', ') || 'none advertised'}`)
        }
        await request(activeConnection.rpc.setSessionConfigOption({ sessionId: activeSessionId, configId: effort.id, value: input.reasoningEffort }).catch((failure) => {
          throw new Error(`${label} rejected reasoning effort ${input.reasoningEffort}: ${failure instanceof Error ? failure.message : String(failure)}`)
        }))
      }
      clearTimeout(startupTimer)
      input.signal?.throwIfAborted()
      input.beforeDispatch?.()
      sessionReady = true
      acceptingUpdates = true
      const response = await request(activeConnection.rpc.prompt({ sessionId: activeSessionId, prompt: [
        { type: 'text', text: input.compactOnly && this.profile.compactionPrompt ? this.profile.compactionPrompt : input.prompt },
        ...(input.images ?? []).map((image) => ({ type: 'image' as const, mimeType: image.mimeType, data: Buffer.from(image.bytes).toString('base64') }))
      ] }))
      input.onStarted?.()
      output.finishUsage(response.usage)
      stopReason = response.stopReason
      status = input.signal?.aborted || stopReason === 'cancelled' ? 'cancelled' : stopReason === 'end_turn' ? 'succeeded' : 'failed'
      if (status === 'failed') error = `${label} stopped with reason: ${stopReason}`
    } catch (failure) {
      status = input.signal?.aborted ? 'cancelled' : 'failed'
      if (status === 'failed') {
        error = this.profile.authenticationRequired && isAcpAuthenticationRequired(failure)
          ? this.profile.authenticationRequired
          : acpErrorText(failure)
        if (connection?.failureReason) {
          try {
            const reason = connection.failureReason
            await connection.close()
            retry = retryableAgentFailure(reason)
          } catch {
            error += ' Could not stop the failed agent server.'
          }
        } else if (acceptingUpdates) {
          retry = retryableAgentFailure(failure)
        }
      }
    } finally {
      acceptingUpdates = false
      clearTimeout(startupTimer)
      clearTimeout(cancelTimer)
      input.signal?.removeEventListener('abort', cancel)
      connection?.flushDiagnostic()
      await connection?.drainDiagnostic()
      this.executions.delete(execution)
      if (connection && this.detached.has(connection) && ![...this.executions].some((entry) => entry.server() === connection)) {
        this.detached.delete(connection)
        void this.server.retire(connection)
      }
      if (input.signal?.aborted && this.executions.size === 0 && !sessionReady) {
        const abandoned = connection ?? this.startingConnection
        abandoned?.fail(new Error(`${label} startup cancelled`))
        await abandoned?.close()
      }
      output.flush()
    }
    if (error) output.line(error, 'error', 'system')
    output.line(status === 'cancelled' ? 'Task cancelled.' : `ACP turn ${status}.`, 'system', 'system')
    return {
      taskId: input.taskId, issueId: input.issueId, status, sessionId, stopReason, error, retry,
      output: output.output, changedFiles: [...output.changedFiles], usage: output.usage
    }
  }
}
