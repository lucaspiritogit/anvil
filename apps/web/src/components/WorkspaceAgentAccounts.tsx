import { LazyGhosttyTerminal as GhosttyTerminal } from './LazyGhosttyTerminal'
import { TerminalAuthInput } from './TerminalAuthInput'
import { CodexCallbackInput } from './CodexCallbackInput'
import { Select } from './Select'
import { AgentIcon } from './AgentIcon'
import { SettingsPanel } from './settings-controls'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { AgentAccountConnect, AgentAccountTarget, WorkspaceAgentAccount } from '@anvil/protocol/types'
import { useStore } from '../state/store'
import { btn, cn, field } from '../ui'

function AccountRow({ workspaceId, workspaceName, agentId, version }: AgentAccountTarget & { workspaceName: string; version?: string | null }): JSX.Element {
  const [account, setAccount] = useState<WorkspaceAgentAccount | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [accountType, setAccountType] = useState<'apiKey' | 'chatgpt'>('chatgpt')
  const [chatgptSignInFlow, setChatgptSignInFlow] = useState<'browser' | 'deviceCode'>('browser')
  const [requesting, setRequesting] = useState(false)
  const [claudeLogin, setClaudeLogin] = useState<'native' | 'console'>('native')
  const [revealed, setRevealed] = useState(false)
  const mounted = useRef(true)
  const accountRef = useRef(account)
  accountRef.current = account
  const usesApiKey = agentId === 'openrouter' || (agentId === 'codex' && accountType === 'apiKey')
  const label = agentId === 'codex' ? 'Codex' : agentId === 'openrouter' ? 'OpenRouter' : agentId === 'claude' ? 'Claude' : 'Antigravity'
  const target = { workspaceId, agentId }
  const refresh = async (): Promise<void> => {
    try {
      const next = await window.anvil.accounts.status(target)
      if (mounted.current) setAccount(next)
    } catch {
      if (mounted.current) setAccount({ ...target, workspaceName, status: 'error', accounts: [], busy: false, message: 'Could not refresh account status. Retry when ready.' })
    }
  }
  useEffect(() => {
    mounted.current = true
    const off = window.anvil.accounts.onChanged((next) => {
      if (next.workspaceId === workspaceId && next.agentId === agentId) setAccount(next)
    })
    void refresh()
    const timer = setInterval(() => { if (accountRef.current?.busy) void refresh() }, 3000)
    return () => { mounted.current = false; clearInterval(timer); off() }
  }, [workspaceId, agentId])

  const run = async (operation: () => Promise<WorkspaceAgentAccount>): Promise<void> => {
    setRequesting(true)
    try {
      const next = await operation()
      if (mounted.current) setAccount(next)
    } catch {
      if (mounted.current) setAccount({ ...target, workspaceName, status: 'error', accounts: [], busy: false, message: 'Account operation failed. Retry when ready.' })
    } finally { if (mounted.current) setRequesting(false) }
  }
  const connect = (): void => {
    let method: AgentAccountConnect['method'] = agentId === 'claude' ? claudeLogin : 'native'
    if (usesApiKey) method = 'apiKey'
    if (agentId === 'codex' && accountType === 'chatgpt' && chatgptSignInFlow === 'browser') method = 'chatgpt'
    if (agentId === 'codex' && accountType === 'chatgpt' && chatgptSignInFlow === 'deviceCode') method = 'deviceAuth'
    const input: AgentAccountConnect = { ...target, method,
      ...(usesApiKey ? { apiKey } : {}) }
    setApiKey('')
    void run(() => window.anvil.accounts.connect(input))
  }
  const pending = account?.status === 'pending'
  const disabled = requesting || pending || account?.busy || !account
  return (
    <section className="px-4 py-3.5" aria-label={`${label} account for ${workspaceName}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-[120px] flex-1 items-center gap-2.5">
          <AgentIcon agentId={agentId} label={label} size={22} />
          <div className="min-w-0">
            <h3 className="flex items-baseline gap-2 text-sm font-medium">{label}{version && <span className="font-mono text-[11px] font-normal text-dim" aria-label={`${label} CLI version ${version}`}>v{version}</span>}</h3>
            <div role="status" className={cn('mt-0.5 flex min-w-0 items-baseline gap-1.5 break-words font-mono text-[11px] before:shrink-0', account?.status === 'connected' ? "text-ok-text before:content-['●']" : account ? "text-dim before:content-['○']" : 'text-dim')}>
              {!account
                ? <p>Reading account…</p>
                : account.status === 'connected'
                  ? agentId === 'codex' || agentId === 'claude'
                    ? <button type="button" aria-pressed={revealed} title={revealed ? 'Hide email' : 'Reveal email'}
                        className={cn('max-w-full cursor-pointer break-all text-left text-dim transition-[filter] duration-150 focus-visible:outline focus-visible:outline-accent', !revealed && 'select-none blur-[3px]')}
                        onClick={() => setRevealed((value) => !value)}>
                        {account.accounts.join(', ')}
                      </button>
                    : <p>{account.accounts.join(', ')}</p>
                  : <p>{account.status === 'signed-out' ? 'Signed out' : account.message}</p>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button className={cn(btn.primary, 'h-8 text-xs')} aria-label={`Connect ${label} for ${workspaceName}`}
            disabled={disabled || (usesApiKey && !apiKey.trim())} onClick={connect}>Connect</button>
          {account?.status === 'connected' && <button className={cn(btn.ghost, 'h-8 text-xs')} aria-label={`Disconnect ${label} for ${workspaceName}`}
            disabled={disabled} onClick={() => void run(() => window.anvil.accounts.disconnect(target))}>Disconnect</button>}
          <button className={cn(btn.ghost, 'h-8 text-xs')} aria-label={`Refresh ${label} for ${workspaceName}`}
            disabled={requesting || pending} onClick={() => void run(() => window.anvil.accounts.status(target))}>Refresh</button>
          {pending && account.sessionId && <button className={cn(btn.ghost, 'h-8 text-xs')} aria-label={`Cancel ${label} for ${workspaceName}`}
            onClick={() => void run(() => window.anvil.accounts.cancel({ ...target, sessionId: account.sessionId! }))}>Cancel</button>}
        </div>
      </div>
      {account?.busy && <p className="mt-2 text-xs text-dim">Active work in {workspaceName} must finish before changing accounts.</p>}
      {agentId === 'claude' && !pending && <label className="mt-3 block pl-8">
        <span className={field.label}>Sign-in method</span>
        <Select compact aria-label={`Claude sign-in method for ${workspaceName}`} value={claudeLogin} disabled={disabled}
          onChange={event => setClaudeLogin(event.target.value === 'console' ? 'console' : 'native')}>
          <option value="native">Claude Code default</option>
          <option value="console">Anthropic Console (API billing)</option>
        </Select>
      </label>}
      {agentId === 'codex' && !pending && <>
        <div className="mt-3 grid gap-2.5 pl-8 sm:grid-cols-2">
          <label>
            <span className={field.label}>Account type</span>
            <Select compact aria-label={`Codex account type for ${workspaceName}`} value={accountType} disabled={disabled} onChange={(event) => { setAccountType(event.target.value as typeof accountType); setApiKey('') }}>
              <option value="chatgpt">ChatGPT subscription</option>
              <option value="apiKey">API key</option>
            </Select>
          </label>
          {accountType === 'chatgpt' && <label>
            <span className={field.label}>Sign-in method</span>
            <Select compact aria-label={`ChatGPT sign-in flow for ${workspaceName}`} value={chatgptSignInFlow} disabled={disabled} onChange={(event) => setChatgptSignInFlow(event.target.value as typeof chatgptSignInFlow)}>
              <option value="browser">Browser sign-in</option>
              <option value="deviceCode">One-time device code</option>
            </Select>
          </label>}
          {accountType === 'apiKey' && <label>
            <span className={field.label}>API key</span>
            <input className={cn(field.control, 'h-8 px-2.5 text-xs')} aria-label={`Codex API key for ${workspaceName}`} type="password" autoComplete="off" spellCheck={false} value={apiKey}
              disabled={disabled} onChange={(event) => setApiKey(event.target.value)} />
          </label>}
        </div>
        {accountType === 'chatgpt' && chatgptSignInFlow === 'browser' && <p className="mt-2 text-xs text-dim">Sign in with ChatGPT in your browser. If Anvil runs on another machine, paste the browser's final address back here to finish.</p>}
        {accountType === 'chatgpt' && chatgptSignInFlow === 'deviceCode' && <p className="mt-2 text-xs text-dim">Open the verification link from any device and enter the one-time code in the terminal panel. This signs Codex in with your ChatGPT subscription.</p>}
      </>}
      {agentId === 'openrouter' && !pending && <>
        <label className="mt-3 block pl-8">
          <span className={field.label}>API key</span>
          <input className={cn(field.control, 'h-8 px-2.5 text-xs')} aria-label={`OpenRouter API key for ${workspaceName}`} type="password" autoComplete="off" spellCheck={false} value={apiKey}
            disabled={disabled} onChange={(event) => setApiKey(event.target.value)} />
        </label>
        <p className="mt-2 text-xs text-dim">Anvil calls OpenRouter directly, so no CLI is needed. Usage is billed to your OpenRouter account.</p>
      </>}
      {agentId === 'antigravity' && !pending && <p className="mt-2 text-xs text-dim">Connect lets this workspace use the current Antigravity CLI account on this machine. Switching the CLI account can affect other workspaces. Disconnect only removes access here.</p>}
      {agentId === 'antigravity' && pending && account.authAction === 'sign-in' && <p className="mt-2 text-xs text-dim">Open the link from the terminal panel, sign in with your account and enter the code below.</p>}
      {agentId === 'claude' && pending && account.authAction === 'sign-in' && <p className="mt-2 text-xs text-dim">Complete the browser sign-in, then paste, review, and send its code below when prompted.</p>}
      {pending && agentId !== 'codex' && agentId !== 'openrouter' && <p className="mt-3 text-xs text-dim">Complete sign-in or sign-out in the terminal panel. Cancelling stops the command.</p>}
      {pending && account.terminalSessionId && <GhosttyTerminal key={`${account.terminalSessionId}:terminal`} sessionId={account.terminalSessionId} className="mt-3 h-[180px]" />}
      {pending && agentId === 'codex' && account.authUrl && account.sessionId && <CodexCallbackInput key={account.sessionId} workspaceId={workspaceId} workspaceName={workspaceName} sessionId={account.sessionId} authUrl={account.authUrl} />}
      {pending && agentId === 'claude' && account.authAction === 'sign-in' && account.terminalSessionId && <TerminalAuthInput key={`${account.terminalSessionId}:input`} sessionId={account.terminalSessionId} />}
      {pending && agentId === 'antigravity' && account.authAction === 'sign-in' && account.terminalSessionId && <TerminalAuthInput key={`${account.terminalSessionId}:input`} sessionId={account.terminalSessionId} provider="Antigravity" recipient="Antigravity" />}
    </section>
  )
}

export function WorkspaceAgentAccounts(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const workspaceName = useStore((state) => state.workspaces.find((workspace) => workspace.id === workspaceId)?.name ?? 'Workspace')
  const [versions, setVersions] = useState<Record<string, string | null>>({})
  useEffect(() => {
    let active = true
    void window.anvil.agents.versions().then((next) => { if (active) setVersions(next) }).catch(() => {})
    const off = window.anvil.agents.updates.onChanged((states) => {
      if (!active) return
      setVersions((current) => ({ ...current, ...Object.fromEntries(states.filter((state) => state.currentVersion).map((state) => [state.agentId, state.currentVersion])) }))
    })
    return () => { active = false; off() }
  }, [])
  if (!workspaceId) return <p>Select a workspace to manage accounts.</p>
  return <SettingsPanel title={`Accounts · ${workspaceName}`} aside="Changes apply immediately. Credentials stay in each agent's workspace profile.">
    {(['codex', 'openrouter', 'claude', 'antigravity'] as const).map((agentId) => <AccountRow key={`${workspaceId}:${agentId}`} workspaceId={workspaceId} workspaceName={workspaceName} agentId={agentId} version={versions[agentId]} />)}
  </SettingsPanel>
}
