import { useEffect, useRef, useState, type JSX } from 'react'
import type { AgentAccountTarget } from '@anvil/protocol/types'
import { btn, cn, field } from '../ui'

export function CodexCallbackInput({ workspaceId, workspaceName, sessionId, authUrl }: Pick<AgentAccountTarget, 'workspaceId'> & { workspaceName: string; sessionId: string; authUrl: string }): JSX.Element {
  const [address, setAddress] = useState('')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const send = async (): Promise<void> => {
    const value = address.trim()
    if (!value || sending) return
    setSending(true)
    setSent(false)
    setError(null)
    try {
      const result = await window.anvil.accounts.completeCodexCallback({ workspaceId, agentId: 'codex', sessionId, callbackUrl: value })
      if (!mounted.current) return
      if (result.error) setError(result.error)
      else setSent(true)
    } catch {
      if (mounted.current) setError('Could not reach Anvil. Your address is still here. Retry when ready.')
    } finally {
      if (mounted.current) setSending(false)
    }
  }

  return <form className="mt-3" onSubmit={(event) => { event.preventDefault(); void send() }}>
    <p className="text-xs text-dim">
      <a className="text-accent underline" href={authUrl} target="_blank" rel="noreferrer">Open the ChatGPT sign-in</a> if it did not open.
      If Anvil runs on another machine, the browser ends on a page that does not load. Copy that page's full address and paste it below.
    </p>
    <label className={cn(field.wrap, 'mt-3')}>
      <span className={field.label}>Browser address after sign-in</span>
      <input
        type="text"
        aria-label={`Codex sign-in address for ${workspaceName}`}
        className={cn(field.sized, 'font-mono text-xs')}
        placeholder="http://localhost:1455/auth/callback?code=…"
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="send"
        maxLength={8192}
        value={address}
        readOnly={sending}
        onChange={(event) => { setAddress(event.target.value); setSent(false); setError(null) }}
      />
    </label>
    <button type="submit" className={btn.primary} disabled={!address.trim() || sending}>Finish sign-in</button>
    {sent && <p role="status" className="mt-2 text-xs text-dim">Sent to Codex. Waiting for it to confirm the account.</p>}
    {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
  </form>
}
