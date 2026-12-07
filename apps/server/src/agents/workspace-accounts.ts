import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import type { Store } from '../store'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { TerminalSessionManager } from '../terminal-sessions'
import type { AgentAccountTarget, AgentAccountConnect, AgentRateLimitTarget, AgentRateLimitsByAgent, AntigravityRateLimits, CodexRateLimits, ClaudeRateLimits, WorkspaceAgentAccount } from '@anvil/protocol/types'
import { CodexAppServerConnection, type ConnectionHandlers } from './codex-app-server-connection'
import { codexRateLimits, type CodexAppServerProtocol, type CodexObject } from './codex-app-server-protocol'
import { resolveWorkspaceExecution, type WorkspaceExecutionContext } from './workspace-execution'
import { openCodeWorkspaceCommand } from './opencode-workspace'
import { resolveCommand } from './resolve'
import { ClaudeCodeConnection } from './claude-code-connection'
import { readNativeClaudeAccount, type ClaudeAccountStatus } from './claude-account'
import { parseClaudeRateLimits } from './claude-usage'
import { readAntigravityAccount, type AntigravityAccountStatus } from './antigravity-acp'
import { readNativeAntigravityRateLimits } from './antigravity-usage'

interface AccountConnection extends CodexAppServerProtocol {
  close(): Promise<void>
  failure: Promise<never>
}

interface ClaudeAccountConnection {
  initialize(): Promise<Record<string, unknown>>
  request(subtype: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
  close(): Promise<void>
  failure: Promise<never>
}

export interface AccountDependencies {
  acquire(workspaceId: string): () => void
  busy(workspaceId: string): boolean
  invalidate(workspaceId: string): Promise<void>
  openBrowser(url: string): Promise<void>
  connection?(workspace: WorkspaceExecutionContext, handlers: ConnectionHandlers): AccountConnection
  readOpenCode?(workspace: WorkspaceExecutionContext): Promise<string>
  readClaude?(workspace: WorkspaceExecutionContext): Promise<ClaudeAccountStatus>
  readAntigravity?(workspace: WorkspaceExecutionContext): Promise<AntigravityAccountStatus>
  readAntigravityUsage?(workspace: WorkspaceExecutionContext): Promise<AntigravityRateLimits>
  claudeConnection?(workspace: WorkspaceExecutionContext): ClaudeAccountConnection
  terminals: Pick<TerminalSessionManager, 'createOpenCodeAuth' | 'createCodexAuth' | 'createClaudeAuth' | 'createAntigravityAuth' | 'dispose'>
  changed?(state: WorkspaceAgentAccount): void
}

interface PendingAccount {
  target: AgentAccountTarget
  sessionId: string
  release(): void
  connection?: AccountConnection
  terminalSessionId?: string
  loginId?: string
  authUrl?: string
  callbackSubmission?: Promise<{ error?: string }>
  pollTimer?: ReturnType<typeof setTimeout>
  timer?: ReturnType<typeof setTimeout>
  finishing?: Promise<WorkspaceAgentAccount>
  earlyNotifications: CodexObject[]
}

const PROVIDERS = [
  ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['openrouter', 'OpenRouter'],
  ['opencode', 'OpenCode Zen'], ['opencode-go', 'OpenCode Go']
] as const

/** Return only recognized provider labels and credential kinds, never arbitrary CLI output. */
export function parseOpenCodeAccounts(output: string): string[] {
  const plain = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  const accounts: string[] = []
  for (const line of plain.split(/\r?\n/)) {
    for (const [id, label] of PROVIDERS) {
      if (line.includes(label + ' ') || line.includes(id + ' ')) {
        const method = /\b(oauth|api)\b/.exec(line)?.[1]
        if (method) accounts.push(`${label}: ${method === 'oauth' ? 'subscription' : 'API key'}`)
      }
    }
  }
  return [...new Set(accounts)]
}

function isHttpLoopbackUrl(url: URL): boolean {
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && !url.username && !url.password
}

export function codexCallbackForward(authUrl: string, callbackUrl: string): { url: string } | { error: string } {
  let redirect: URL
  let expectedState: string | null
  try {
    const auth = new URL(authUrl)
    redirect = new URL(auth.searchParams.get('redirect_uri') ?? '')
    expectedState = auth.searchParams.get('state')
  } catch { return { error: 'This sign-in cannot accept a pasted address. Use the one-time device code instead.' } }
  if (!isHttpLoopbackUrl(redirect) || !expectedState) {
    return { error: 'This sign-in cannot accept a pasted address. Use the one-time device code instead.' }
  }
  let pasted: URL
  try { pasted = new URL(callbackUrl.trim()) }
  catch { return { error: 'Paste the full address from the browser, starting with http://' } }
  if (!isHttpLoopbackUrl(pasted) || pasted.port !== redirect.port || pasted.pathname !== redirect.pathname) {
    return { error: `Paste the address that starts with ${redirect.origin}${redirect.pathname}` }
  }
  if (pasted.searchParams.get('state') !== expectedState) return { error: 'This address belongs to a different sign-in. Use the newest browser tab, or start the connection again.' }
  if (!pasted.searchParams.get('code')) return { error: 'The address has no sign-in code. Finish signing in, then copy the address again.' }
  return { url: `http://127.0.0.1:${redirect.port}${redirect.pathname}${pasted.search}` }
}

async function forwardLoopbackCallback(url: string): Promise<{ error?: string }> {
  const options: RequestInit = { redirect: 'manual', signal: AbortSignal.timeout(15_000) }
  const response = await fetch(url, options)
  if (response.status !== 302) {
    if (response.ok) {
      await response.body?.cancel()
      return {}
    }
    const body = await response.text().catch(() => '')
    const detail = body.replace(/\s+/g, ' ').trim().slice(0, 200)
    return { error: `Codex rejected the address${detail ? `: ${detail}` : ''}. Copy the full address from the browser and try again.` }
  }

  const location = response.headers.get('location')
  await response.body?.cancel()
  const callback = new URL(url)
  const success = location ? URL.parse(location, callback) : null
  if (!success || !isHttpLoopbackUrl(success) || success.port !== callback.port || success.pathname !== '/success') {
    return { error: 'Codex returned an unexpected sign-in redirect. Start the connection again.' }
  }

  const completed = await fetch(new URL('/success', callback), options)
  await completed.body?.cancel()
  return completed.ok ? {} : { error: 'Codex could not finish sign-in. Start the connection again.' }
}

function antigravityFailure(failure: unknown): string {
  const detail = failure instanceof Error ? failure.message
    : typeof (failure as { message?: unknown } | null)?.message === 'string' ? (failure as { message: string }).message : ''
  const summary = detail.replace(/\s+/g, ' ').trim().slice(0, 300)
  return summary ? `Could not read the Antigravity account: ${summary}` : 'Could not read the Antigravity account. Check that the Antigravity CLI is installed and retry.'
}

function readNativeOpenCode(workspace: WorkspaceExecutionContext): Promise<string> {
  const launch = openCodeWorkspaceCommand(workspace, ['auth', 'list'])
  const resolved = resolveCommand(launch.command)
  if (!resolved) return Promise.reject(new Error('OpenCode unavailable'))
  return new Promise((resolve, reject) => {
    execFile(resolved.command, [...resolved.prefixArgs, ...launch.args], {
      cwd: launch.cwd, env: { ...launch.environment, NO_COLOR: '1', FORCE_COLOR: '0' },
      shell: resolved.viaShell, timeout: 20_000, maxBuffer: 128_000, windowsHide: true
    }, (error, stdout) => {
      if (error) reject(new Error('OpenCode account status unavailable'))
      else resolve(stdout)
    })
  })
}

/** Owns native authentication lifetimes independently of the selected renderer workspace. */
export class WorkspaceAccounts {
  private readonly states = new Map<string, WorkspaceAgentAccount>()
  private readonly pending = new Map<string, PendingAccount>()
  private readonly revisions = new Map<string, number>()
  private closed = false
  private closing?: Promise<void>
  private readonly reads = new Map<string, Promise<WorkspaceAgentAccount>>()
  private readonly rateLimitReads = new Map<string, Promise<CodexRateLimits | ClaudeRateLimits | AntigravityRateLimits>>()
  private readonly paused = new Set<string>()

  async pauseWorkspace(workspaceId: string): Promise<() => void> {
    this.paused.add(workspaceId)
    const reads = [...this.reads, ...this.rateLimitReads]
      .filter(([key]) => JSON.parse(key)[0] === workspaceId).map(([, read]) => read)
    await Promise.allSettled(reads)
    return () => { this.paused.delete(workspaceId) }
  }

  constructor(private readonly store: Pick<Store, 'getWorkspaceDirectory' | 'getWorkspaces'>, private readonly dependencies: AccountDependencies) {}

  private key(target: AgentAccountTarget): string { return JSON.stringify([target.workspaceId, target.agentId]) }

  private workspace(target: AgentAccountTarget): WorkspaceExecutionContext {
    if (this.closed) throw new Error('Account management is shutting down')
    if (this.paused.has(target.workspaceId)) throw new Error('Workspace is being renamed. Retry shortly.')
    if (!this.store.getWorkspaces().some((workspace) => workspace.id === target.workspaceId)) throw new Error('Workspace not found')
    return resolveWorkspaceExecution(this.store, target.workspaceId)
  }

  private state(target: AgentAccountTarget, patch: Partial<WorkspaceAgentAccount> = {}): WorkspaceAgentAccount {
    const workspaceName = this.store.getWorkspaces().find((workspace) => workspace.id === target.workspaceId)?.name ?? target.workspaceId
    return { ...target, workspaceName, status: 'signed-out', accounts: [], busy: this.dependencies.busy(target.workspaceId), ...patch }
  }

  private publish(state: WorkspaceAgentAccount): WorkspaceAgentAccount {
    this.states.set(this.key(state), state)
    this.dependencies.changed?.(state)
    return state
  }

  private connectCodex(workspace: WorkspaceExecutionContext, notification: ConnectionHandlers['notification'] = () => {}): AccountConnection {
    const handlers: ConnectionHandlers = { notification, diagnostic: () => {}, serverRequest: () => { throw new Error('Unsupported account server request') } }
    return this.dependencies.connection?.(workspace, handlers) ?? new CodexAppServerConnection(workspace.home, { workspace }, handlers)
  }

  private async initialize(connection: AccountConnection): Promise<void> {
    await connection.request('initialize', { clientInfo: { name: 'anvil_accounts', title: 'Anvil workspace accounts', version: '1.0.0' } })
    connection.initialized()
    const { config } = await connection.request('config/read', { includeLayers: false })
    if (config.cli_auth_credentials_store !== 'file') throw new Error('Codex did not confirm workspace file credential storage')
  }

  private async read(target: AgentAccountTarget): Promise<WorkspaceAgentAccount> {
    const workspace = this.workspace(target)
    if (target.agentId === 'opencode') {
      const accounts = parseOpenCodeAccounts(await (this.dependencies.readOpenCode ?? readNativeOpenCode)(workspace))
      return this.state(target, { status: accounts.length ? 'connected' : 'signed-out', accounts })
    }
    if (target.agentId === 'claude') {
      const account = await (this.dependencies.readClaude ?? readNativeClaudeAccount)(workspace)
      const accounts = account.subscription
        ? [`Claude${account.email ? `: ${account.email}` : ''}${account.subscriptionType ? ` (${account.subscriptionType})` : ''}`]
        : []
      return this.state(target, { status: account.subscription ? 'connected' : 'signed-out', accounts })
    }
    if (target.agentId === 'antigravity') {
      let account: AntigravityAccountStatus
      try { account = await (this.dependencies.readAntigravity ?? readAntigravityAccount)(workspace) }
      catch (failure) { return this.state(target, { status: 'error', message: antigravityFailure(failure) }) }
      return this.state(target, { status: account.connected ? 'connected' : 'signed-out', accounts: account.connected ? ['Google account'] : [] })
    }
    const connection = this.connectCodex(workspace)
    try {
      await this.initialize(connection)
      const { account } = await connection.request('account/read', { refreshToken: false })
      const accounts = account === null ? [] : account.type === 'apiKey' ? ['API key'] : account.type === 'chatgpt'
        ? [`ChatGPT${account.email ? `: ${account.email}` : ''} (${account.planType})`] : ['Amazon Bedrock']
      return this.state(target, { status: account ? 'connected' : 'signed-out', accounts })
    } finally { await connection.close() }
  }

  rateLimits<K extends keyof AgentRateLimitsByAgent>(target: AgentRateLimitTarget<K>): Promise<AgentRateLimitsByAgent[K]>
  rateLimits(target: AgentAccountTarget): Promise<CodexRateLimits | ClaudeRateLimits | AntigravityRateLimits>
  async rateLimits(target: AgentAccountTarget): Promise<CodexRateLimits | ClaudeRateLimits | AntigravityRateLimits> {
    if (target.agentId !== 'codex' && target.agentId !== 'claude' && target.agentId !== 'antigravity') {
      throw new Error('Rate limits are only available for Codex, Claude, and Antigravity')
    }
    this.workspace(target)
    const key = this.key(target)
    const existing = this.rateLimitReads.get(key)
    if (existing) return existing
    const read = this.readRateLimits(target).finally(() => this.rateLimitReads.delete(key))
    this.rateLimitReads.set(key, read)
    return read
  }

  private async readRateLimits(target: AgentAccountTarget): Promise<CodexRateLimits | ClaudeRateLimits | AntigravityRateLimits> {
    if (target.agentId === 'antigravity') {
      const workspace = this.workspace(target)
      const account = await (this.dependencies.readAntigravity ?? readAntigravityAccount)(workspace)
      if (!account.connected) throw new Error('Antigravity rate limits require a connected Antigravity account')
      return (this.dependencies.readAntigravityUsage ?? readNativeAntigravityRateLimits)(workspace)
    }
    if (target.agentId === 'claude') {
      const workspace = this.workspace(target)
      const account = await (this.dependencies.readClaude ?? readNativeClaudeAccount)(workspace)
      if (!account.subscription) throw new Error('Claude rate limits require a Claude subscription account')
      const connection = this.dependencies.claudeConnection?.(workspace) ?? new ClaudeCodeConnection({
        workspace, cwd: workspace.home, noSessionPersistence: true, safeMode: true, readOnly: true, requestTimeoutMs: 30_000
      }, { message: () => {} })
      try {
        await connection.initialize()
        return parseClaudeRateLimits(await connection.request('get_usage', { skip_behaviors: true }))
      } finally {
        await connection.close()
      }
    }
    const connection = this.connectCodex(this.workspace(target))
    try {
      await this.initialize(connection)
      const { account } = await connection.request('account/read', { refreshToken: false })
      if (account?.type !== 'chatgpt') throw new Error('Codex rate limits require a ChatGPT account')
      return codexRateLimits(await connection.request('account/rateLimits/read', {}))
    } finally {
      await connection.close()
    }
  }

  status(target: AgentAccountTarget): Promise<WorkspaceAgentAccount> {
    this.workspace(target)
    const key = this.key(target)
    if (this.pending.has(key)) return Promise.resolve(this.states.get(key)!)
    const existing = this.reads.get(key)
    if (existing) return existing
    const read = this.refreshStatus(target).finally(() => this.reads.delete(key))
    this.reads.set(key, read)
    return read
  }

  private async refreshStatus(target: AgentAccountTarget): Promise<WorkspaceAgentAccount> {
    this.workspace(target)
    const key = this.key(target)
    if (this.pending.has(key)) return this.states.get(key)!
    const revision = this.revisions.get(key)
    let state: WorkspaceAgentAccount
    try { state = await this.read(target) }
    catch { state = this.state(target, { status: 'error', message: 'Could not read the native account. Check that the supported agent CLI is installed and retry.' }) }
    if (revision !== this.revisions.get(key)) return this.states.get(key)!
    return this.publish(state)
  }

  async connect(input: AgentAccountConnect): Promise<WorkspaceAgentAccount> {
    return this.change(input, false)
  }

  async disconnect(target: AgentAccountTarget): Promise<WorkspaceAgentAccount> {
    return this.change(target, true)
  }

  private async change(input: AgentAccountTarget & Partial<AgentAccountConnect>, logout: boolean): Promise<WorkspaceAgentAccount> {
    const workspace = this.workspace(input)
    const target: AgentAccountTarget = { workspaceId: input.workspaceId, agentId: input.agentId }
    const key = this.key(target)
    if (target.agentId === 'codex' && !logout && !['apiKey', 'chatgpt', 'deviceAuth'].includes(input.method ?? '')) throw new Error('Unsupported Codex login method')
    if (target.agentId === 'opencode' && !logout && input.method !== 'native') throw new Error('Use native OpenCode login')
    if (target.agentId === 'claude' && !logout && input.method !== 'native') throw new Error('Use native Claude subscription login')
    if (target.agentId === 'antigravity' && !logout && input.method !== 'native') throw new Error('Use native Antigravity login')
    let release: () => void
    try { release = this.dependencies.acquire(target.workspaceId) }
    catch { return this.state(target, { status: 'busy', busy: true, message: 'Wait for active work or the pending account change in this workspace to finish.' }) }
    const operation: PendingAccount = { target, sessionId: randomUUID(), release, earlyNotifications: [] }
    this.pending.set(key, operation)
    this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1)
    this.publish(this.state(target, { status: 'pending', sessionId: operation.sessionId, message: logout ? 'Disconnecting account…' : 'Complete the native sign-in. New work in this workspace waits until it finishes or is cancelled.' }))
    operation.timer = setTimeout(() => { void this.finish(operation, 'Account connection timed out. Retry when ready.') }, 10 * 60_000)
    try {
      await this.dependencies.invalidate(target.workspaceId)
      if (operation.finishing) return operation.finishing
      if (target.agentId === 'codex') {
        if (input.method === 'deviceAuth') {
          if (operation.finishing) return operation.finishing
          const revision = await this.codexAuthRevision(workspace)
          if (operation.finishing) return operation.finishing
          const terminal = this.dependencies.terminals.createCodexAuth(workspace, (exitCode) => {
            if (!operation.finishing) void this.finish(operation, exitCode === 0 ? undefined : 'Codex authentication stopped. Retry the connection.')
          })
          operation.terminalSessionId = terminal.sessionId
          if (operation.finishing) {
            await this.dependencies.terminals.dispose(terminal.sessionId)
            return operation.finishing
          }
          this.publish(this.state(target, { status: 'pending', sessionId: operation.sessionId,
            terminalSessionId: terminal.sessionId,
            message: 'Complete Codex sign-in in the terminal panel: open the link and enter the one-time code.' }))
          this.pollCodex(operation, workspace, revision)
        } else {
          operation.connection = this.connectCodex(workspace, (method, params) => {
            if (method !== 'account/login/completed' || this.pending.get(key) !== operation || operation.finishing) return
            if (!operation.loginId) { if (operation.earlyNotifications.length < 10) operation.earlyNotifications.push(params); return }
            if (params.loginId === operation.loginId) void this.finish(operation, params.success === true ? undefined : 'Sign-in failed or was cancelled. Retry the connection.')
          })
          void operation.connection.failure.catch(() => {
            if (!operation.finishing) void this.finish(operation, 'Native account connection stopped. Retry the connection.')
          })
          await this.initialize(operation.connection)
          if (operation.finishing) return operation.finishing
          if (logout) {
            await operation.connection.request('account/logout', {})
            return this.finish(operation)
          }
          const response = await operation.connection.request('account/login/start', input.method === 'apiKey'
            ? { type: 'apiKey', apiKey: input.apiKey ?? '' } : { type: 'chatgpt' })
          if (response.type === 'apiKey') return this.finish(operation)
          operation.loginId = response.loginId
          operation.authUrl = response.authUrl
          if (operation.finishing) return operation.finishing
          this.publish(this.state(target, { status: 'pending', sessionId: operation.sessionId, authUrl: response.authUrl,
            message: 'Complete the ChatGPT sign-in in your browser. New work in this workspace waits until it finishes or is cancelled.' }))
          await this.dependencies.openBrowser(response.authUrl)
          const early = operation.earlyNotifications.find((item) => item.loginId === response.loginId)
          if (early) return this.finish(operation, early.success === true ? undefined : 'Sign-in failed or was cancelled. Retry the connection.')
          operation.earlyNotifications = []
        }
      } else if (target.agentId === 'claude') {
        const before = await (this.dependencies.readClaude ?? readNativeClaudeAccount)(workspace)
        const revision = await this.claudeAuthRevision(workspace)
        if (operation.finishing) return operation.finishing
        if (logout && !before.loggedIn) return this.finish(operation)
        const terminal = this.dependencies.terminals.createClaudeAuth(workspace, logout, (exitCode) => {
          if (!operation.finishing) void this.finish(operation, exitCode === 0 ? undefined : 'Claude authentication stopped. Retry the connection.')
        })
        operation.terminalSessionId = terminal.sessionId
        if (operation.finishing) {
          await this.dependencies.terminals.dispose(terminal.sessionId)
          return operation.finishing
        }
        this.publish(this.state(target, { status: 'pending', sessionId: operation.sessionId,
          terminalSessionId: terminal.sessionId,
          authAction: logout ? 'sign-out' : 'sign-in',
          message: `Complete Claude ${logout ? 'sign-out' : 'subscription sign-in'} in the terminal panel. Anvil checks account status every 3 seconds.` }))
        this.pollClaude(operation, workspace, before, revision, logout)
      } else if (target.agentId === 'antigravity') {
        if (logout) {
          const before = await (this.dependencies.readAntigravity ?? readAntigravityAccount)(workspace).catch(() => undefined)
          if (operation.finishing) return operation.finishing
          if (before && !before.connected) return this.finish(operation)
        }
        const terminal = this.dependencies.terminals.createAntigravityAuth(workspace, logout, (exitCode) => {
          if (!operation.finishing) void this.finish(operation, logout || exitCode === 0 ? undefined : 'Antigravity authentication stopped. Retry the connection.')
        })
        operation.terminalSessionId = terminal.sessionId
        if (operation.finishing) {
          await this.dependencies.terminals.dispose(terminal.sessionId)
          return operation.finishing
        }
        this.publish(this.state(target, { status: 'pending', sessionId: operation.sessionId,
          terminalSessionId: terminal.sessionId,
          authAction: logout ? 'sign-out' : 'sign-in',
          message: logout
            ? 'Antigravity has no sign-out command. Type /logout in the Antigravity CLI in the terminal panel, then exit the CLI. Anvil checks account status when it closes.'
            : 'Complete Antigravity sign-in in the terminal panel: open the link and paste the code. Anvil checks account status when the sign-in exits.' }))
      } else {
        const before = parseOpenCodeAccounts(await (this.dependencies.readOpenCode ?? readNativeOpenCode)(workspace))
        const revision = await this.openCodeAuthRevision(workspace)
        if (operation.finishing) return operation.finishing
        if (logout && !before.length) return this.finish(operation)
        const terminal = this.dependencies.terminals.createOpenCodeAuth(workspace, logout, (exitCode) => {
          if (!operation.finishing) void this.finish(operation, exitCode === 0 ? undefined : 'OpenCode authentication stopped. Retry the connection.')
        })
        operation.terminalSessionId = terminal.sessionId
        if (operation.finishing) {
          await this.dependencies.terminals.dispose(terminal.sessionId)
          return operation.finishing
        }
        this.publish(this.state(target, { status: 'pending', sessionId: operation.sessionId,
          terminalSessionId: terminal.sessionId,
          message: `Complete ${logout ? 'sign-out' : 'sign-in'} in the terminal panel. Anvil checks account status every 3 seconds.` }))
        this.pollOpenCode(operation, workspace, before, revision, logout)
      }
      return this.states.get(key)!
    } catch {
      return this.finish(operation, 'Account operation failed. Check the native agent installation and retry.')
    }
  }

  private async openCodeAuthRevision(workspace: WorkspaceExecutionContext): Promise<string> {
    try {
      const file = await stat(join(workspace.directory, 'data', 'opencode', 'auth.json'), { bigint: true })
      return `${file.ino}:${file.mtimeNs}:${file.ctimeNs}:${file.size}`
    } catch { return '' }
  }

  private async claudeAuthRevision(workspace: WorkspaceExecutionContext): Promise<string> {
    try {
      const file = await stat(join(workspace.claudeHome, '.credentials.json'), { bigint: true })
      return `${file.ino}:${file.mtimeNs}:${file.ctimeNs}:${file.size}`
    } catch {
      return ''
    }
  }

  private pollClaude(operation: PendingAccount, workspace: WorkspaceExecutionContext, before: ClaudeAccountStatus, revision: string, logout: boolean): void {
    const active = (): boolean => this.pending.get(this.key(operation.target)) === operation && !operation.finishing
    operation.pollTimer = setTimeout(() => {
      void (async () => {
        if (!active()) return
        try {
          const account = await (this.dependencies.readClaude ?? readNativeClaudeAccount)(workspace)
          const currentRevision = await this.claudeAuthRevision(workspace)
          if (!active()) return
          const changed = currentRevision !== revision || account.email !== before.email || account.subscriptionType !== before.subscriptionType
          const complete = logout ? before.loggedIn && !account.loggedIn : account.subscription && (!before.subscription || changed)
          if (complete) { void this.finish(operation); return }
        } catch {}
        if (active()) this.pollClaude(operation, workspace, before, revision, logout)
      })()
    }, 3000)
  }

  private pollOpenCode(operation: PendingAccount, workspace: WorkspaceExecutionContext, before: string[], revision: string, logout: boolean): void {
    const active = (): boolean => this.pending.get(this.key(operation.target)) === operation && !operation.finishing
    operation.pollTimer = setTimeout(() => {
      void (async () => {
        if (!active()) return
        try {
          const accounts = parseOpenCodeAccounts(await (this.dependencies.readOpenCode ?? readNativeOpenCode)(workspace))
          const changed = await this.openCodeAuthRevision(workspace) !== revision
          if (!active()) return
          // Existing credentials alone do not complete a new login. File metadata
          // also detects signing in again with the same provider and method.
          const complete = logout ? before.some((account) => !accounts.includes(account))
            : accounts.length > 0 && (changed || accounts.some((account) => !before.includes(account)))
          if (complete) { void this.finish(operation); return }
        } catch { /* The CLI can briefly fail while credentials are being written. */ }
        if (active()) this.pollOpenCode(operation, workspace, before, revision, logout)
      })()
    }, 3000)
  }

  private async codexAuthRevision(workspace: WorkspaceExecutionContext): Promise<string> {
    try {
      const file = await stat(join(workspace.codexHome, 'auth.json'), { bigint: true })
      return `${file.ino}:${file.mtimeNs}:${file.ctimeNs}:${file.size}`
    } catch { return '' }
  }

  private pollCodex(operation: PendingAccount, workspace: WorkspaceExecutionContext, revision: string): void {
    const active = (): boolean => this.pending.get(this.key(operation.target)) === operation && !operation.finishing
    operation.pollTimer = setTimeout(() => {
      void (async () => {
        if (!active()) return
        try {
          const current = await this.codexAuthRevision(workspace)
          if (!active()) return
          // The CLI clears existing auth before device login, so only a fresh
          // credential write (a metadata revision that exists after the captured one) completes.
          if (current !== '' && current !== revision) { void this.finish(operation); return }
        } catch { /* The CLI can briefly fail while credentials are being written. */ }
        if (active()) this.pollCodex(operation, workspace, revision)
      })()
    }, 3000)
  }

  private finish(operation: PendingAccount, message?: string): Promise<WorkspaceAgentAccount> {
    if (operation.finishing) return operation.finishing
    operation.finishing = Promise.resolve().then(async () => {
      clearTimeout(operation.timer)
      clearTimeout(operation.pollTimer)
      const key = this.key(operation.target)
      const current = this.states.get(key)
      if (operation.terminalSessionId && current?.sessionId === operation.sessionId) {
        const detached = { ...current }
        delete detached.terminalSessionId
        this.publish(detached)
      }
      let cleanedUp = false
      try {
        if (operation.terminalSessionId) await this.dependencies.terminals.dispose(operation.terminalSessionId)
        if (operation.connection) {
          if (message && operation.loginId) {
            try { await operation.connection.request('account/login/cancel', { loginId: operation.loginId }) } catch { /* Close below also terminates the native callback server. */ }
          }
          await operation.connection.close()
        }
        await this.dependencies.invalidate(operation.target.workspaceId)
        cleanedUp = true
        let result: WorkspaceAgentAccount
        try { result = await this.read(operation.target) }
        catch { result = this.state(operation.target, { status: 'error', message: 'Could not refresh the native account. Retry status refresh.' }) }
        if (message) result = { ...result, status: message === 'Connection cancelled.' ? 'cancelled' : 'error', message }
        return this.publish(result)
      } catch {
        return this.publish(this.state(operation.target, { status: 'error', message: 'Could not finish account cleanup. Restart Anvil before retrying.' }))
      } finally {
        this.pending.delete(key)
        // Failed process teardown must keep dispatch blocked until application restart.
        if (cleanedUp) operation.release()
      }
    })
    return operation.finishing
  }

  async cancel(target: AgentAccountTarget, sessionId: string): Promise<WorkspaceAgentAccount> {
    this.workspace(target)
    const operation = this.pending.get(this.key(target))
    if (!operation || operation.sessionId !== sessionId) return this.status(target)
    return this.finish(operation, 'Connection cancelled.')
  }

  async completeCodexCallback(target: AgentAccountTarget, sessionId: string, callbackUrl: string): Promise<{ error?: string }> {
    this.workspace(target)
    const operation = this.pending.get(this.key(target))
    if (target.agentId !== 'codex' || !operation || operation.sessionId !== sessionId || operation.finishing || !operation.authUrl) {
      return { error: 'This sign-in is no longer waiting for a browser address. Start the connection again.' }
    }
    const forward = codexCallbackForward(operation.authUrl, callbackUrl)
    if ('error' in forward) return forward
    if (operation.callbackSubmission) return operation.callbackSubmission
    operation.callbackSubmission = forwardLoopbackCallback(forward.url)
      .catch(() => ({ error: 'Could not reach Codex to finish sign-in. Start the connection again.' }))
    const result = await operation.callbackSubmission
    if (result.error) delete operation.callbackSubmission
    return result
  }

  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    this.closing = Promise.resolve().then(async () => {
      const operations = [...this.pending.values()].map((operation) => this.finish(operation, 'Connection cancelled.'))
      await Promise.allSettled(operations)
      await Promise.allSettled([...this.reads.values(), ...this.rateLimitReads.values()])
    })
    return this.closing
  }
}
