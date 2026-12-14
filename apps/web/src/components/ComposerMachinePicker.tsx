import { useEffect, useRef, useState, type JSX, type RefObject } from 'react'
import type { DesktopServerConnectionState } from '@anvil/protocol/desktop-requests'
import { serverAddress, type ServerTarget } from '@anvil/protocol/server-address'
import { Icon } from '../icons'
import { cn } from '../ui'
import { PickerDialog } from './PickerDialog'

function hostLabel(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function failure(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function ComposerMachinePicker({ disabled = false }: { disabled?: boolean }): JSX.Element | null {
  const serverConnection = window.anvil.serverConnection
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [connection, setConnection] = useState<DesktopServerConnectionState | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!serverConnection) return
    let active = true
    void serverConnection.get().then((state) => { if (active) setConnection(state) }, () => {})
    return () => { active = false }
  }, [serverConnection])

  if (!serverConnection) return null

  const target = connection?.target
  const label = !target ? 'Machine' : target.mode === 'local' ? 'Local' : hostLabel(target.url)

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Machine"
        aria-description={target?.mode === 'remote' ? `Remote server ${target.url}` : 'This computer'}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={target?.mode === 'remote' ? `Running on ${target.url}` : 'Running on this computer'}
        className="inline-flex min-w-0 max-w-56 items-center gap-1.5 px-2 py-1.5 font-mono text-[13px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-wait disabled:opacity-45"
        disabled={disabled || !connection}
        onClick={() => setOpen(true)}
      >
        <Icon icon="pc-case" size={15} className={cn('shrink-0', target?.mode === 'remote' && 'text-accent')} aria-hidden="true" />
        <span className="truncate">{label}</span>
        <Icon icon="chevron-down" size={12} className="shrink-0" aria-hidden="true" />
      </button>
      <span aria-hidden="true" className="text-sm text-faint">/</span>
      {open && connection && <MachinePickerDialog
        anchorRef={triggerRef}
        connection={connection}
        connect={serverConnection.set}
        onConnected={setConnection}
        onClose={() => setOpen(false)}
      />}
    </>
  )
}

function MachinePickerDialog({ anchorRef, connection, connect, onConnected, onClose }: {
  anchorRef: RefObject<HTMLButtonElement | null>
  connection: DesktopServerConnectionState
  connect: (target: ServerTarget) => Promise<DesktopServerConnectionState>
  onConnected: (state: DesktopServerConnectionState) => void
  onClose: () => void
}): JSX.Element {
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [error, setError] = useState('')
  const urlRef = useRef<HTMLInputElement>(null)
  const current = connection.target
  const remotes = connection.remotes ?? (current.mode === 'remote' ? [current.url] : [])

  useEffect(() => { if (adding) urlRef.current?.focus() }, [adding])

  const choose = async (target: ServerTarget): Promise<void> => {
    if (pending) return
    let normalized = target
    if (target.mode === 'remote') {
      try {
        normalized = { mode: 'remote', url: serverAddress(target.url.trim()) }
      } catch (problem) {
        setError(failure(problem, 'Enter a valid Anvil server URL.'))
        return
      }
    }
    if (normalized.mode === current.mode && (normalized.mode === 'local' || (current.mode === 'remote' && normalized.url === current.url))) {
      onClose()
      return
    }
    setPending(normalized.mode === 'local' ? 'local' : normalized.url)
    setError('')
    try {
      const next = await connect(normalized)
      onConnected(next)
      setReconnecting(true)
    } catch (problem) {
      setError(failure(problem, 'Could not connect to the Anvil server.'))
    } finally {
      setPending(null)
    }
  }

  const row = (key: string, selected: boolean, icon: 'pc-case' | 'server', title: string, detail: string, target: ServerTarget): JSX.Element => (
    <li key={key}>
      <button
        type="button"
        aria-pressed={selected}
        disabled={!!pending || reconnecting}
        className={cn('flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:cursor-wait', selected && 'row-selected')}
        onClick={() => { void choose(target) }}
      >
        <span className={cn('grid size-7 shrink-0 place-items-center border', selected ? 'border-accent text-accent' : 'border-line-strong text-dim')}>
          <Icon icon={icon} size={15} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] text-fg">{title}</span>
          <span className="block truncate font-mono text-[11px] text-dim">{detail}</span>
        </span>
        {pending === key && <span className="font-mono text-[10px] text-dim uppercase">Connecting…</span>}
        {selected && pending !== key && <Icon icon="check" size={14} className="shrink-0 text-accent" aria-hidden="true" />}
      </button>
    </li>
  )

  return (
    <PickerDialog anchorRef={anchorRef} label="Choose machine" onClose={onClose}>
      <div className="flex h-full flex-col">
        <header className="border-b border-line px-3 py-2.5">
          <h2 className="font-mono text-[11px] font-medium tracking-[0.12em] text-dim uppercase">Machine</h2>
          <p className="mt-0.5 text-xs text-faint">Where Anvil runs tasks. Switching reloads Anvil on that server.</p>
        </header>
        <ul aria-label="Machines" className="min-h-0 flex-1 overflow-y-auto py-1">
          {row('local', current.mode === 'local', 'pc-case', 'This computer', 'Built-in local server', { mode: 'local' })}
          {remotes.map((remote) => row(remote, current.mode === 'remote' && current.url === remote, 'server', hostLabel(remote), remote, { mode: 'remote', url: remote }))}
        </ul>
        <div className="border-t border-line p-2">
          {adding ? (
            <div
              role="group"
              aria-label="Add remote server"
              className="flex items-center gap-1.5"
            >
              <input
                ref={urlRef}
                aria-label="Remote server URL"
                type="url"
                inputMode="url"
                spellCheck={false}
                placeholder="https://anvil.example.com"
                value={url}
                disabled={!!pending || reconnecting}
                className="h-8 min-w-0 flex-1 border border-line-strong bg-canvas px-2 font-mono text-xs text-fg placeholder:text-faint focus:border-accent focus:outline-none"
                onChange={(event) => { setUrl(event.target.value); setError('') }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void choose({ mode: 'remote', url })
                  }
                }}
              />
              <button
                type="button"
                disabled={!!pending || reconnecting || url.trim().length === 0}
                onClick={() => { void choose({ mode: 'remote', url }) }}
                className="h-8 shrink-0 bg-accent px-2.5 text-xs font-semibold text-canvas enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:bg-overlay disabled:text-faint"
              >
                Connect
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={!!pending || reconnecting}
              className="flex h-8 w-full items-center gap-2 px-1.5 text-left text-[13px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => { setAdding(true); setError('') }}
            >
              <span className="grid size-4 place-items-center bg-accent text-canvas"><Icon icon="plus" size={12} aria-hidden="true" /></span>
              Add remote server
            </button>
          )}
          {pending && <p role="status" className="mt-2 px-1.5 text-xs text-dim">Verifying the server before reconnecting…</p>}
          {reconnecting && <p role="status" className="mt-2 px-1.5 text-xs text-ok">Server ready. Reloading Anvil…</p>}
          {error && <p role="alert" className="mt-2 px-1.5 text-xs text-danger">{error}</p>}
        </div>
      </div>
    </PickerDialog>
  )
}
