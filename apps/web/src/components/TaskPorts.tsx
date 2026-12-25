import type { CSSProperties, FormEvent, JSX } from 'react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PortForward } from '@anvil/protocol/ports'
import { confirmPublish, openPortOnThisComputer, TAILSCALE_HINT, usePortForwards } from '../state/ports'
import { cn, toolbar } from '../ui'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'

function message(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(error)
}

function PortRow({ forward, taskId, onOpenBrowser, onError }: {
  forward: PortForward
  taskId: string
  onOpenBrowser?: (url: string) => void
  onError: (message: string) => void
}): JSX.Element {
  const desktop = window.anvil.ports.desktop
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [localPort, setLocalPort] = useState<number | undefined>()
  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    onError('')
    try {
      await action()
    } catch (error) {
      onError(message(error))
    } finally {
      setBusy(false)
    }
  }
  const openHere = (): Promise<void> => run(async () => {
    if (desktop) {
      const grant = await window.anvil.ports.expose({ port: forward.port, createdBy: 'user', taskId })
      const opened = await desktop.openExternal({ port: forward.port, token: grant.token }, taskId)
      setLocalPort(opened.localPort)
      return
    }
    await openPortOnThisComputer(forward.port, { taskId })
  })
  const copy = (): Promise<void> => run(async () => {
    if (!forward.privateUrl) return
    await navigator.clipboard.writeText(forward.privateUrl)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1200)
  })
  const publish = (): Promise<void> => run(async () => {
    if (!confirmPublish(forward.port)) return
    const grant = await window.anvil.ports.expose({ port: forward.port, createdBy: 'user', taskId, publish: true })
    if (!grant.privateUrl) throw new Error(grant.privateUrlError ?? TAILSCALE_HINT)
  })
  return <li className="flex flex-col gap-1.5 border-t border-line py-2 first:border-t-0">
    <div className="flex items-baseline gap-2">
      <span className="font-mono text-xs text-fg">{forward.port}</span>
      {localPort !== undefined && localPort !== forward.port && <span className="font-mono text-[11px] text-dim">→ localhost:{localPort}</span>}
      {forward.label && <span className="min-w-0 truncate text-xs text-dim" title={forward.label}>{forward.label}</span>}
      <span className="ml-auto font-mono text-[10px] uppercase text-faint">{forward.preview ? 'preview' : forward.createdBy}</span>
    </div>
    {forward.privateUrl && <p className="truncate font-mono text-[11px] text-soft" title={forward.privateUrl}>{forward.privateUrl}</p>}
    <div className="flex flex-wrap gap-1.5">
      {onOpenBrowser && <button type="button" className={toolbar.action} disabled={busy}
        onClick={() => onOpenBrowser(`http://localhost:${forward.port}/`)}>Open in task browser</button>}
      <button type="button" className={toolbar.action} disabled={busy}
        onClick={() => void openHere()}>Open on this computer</button>
      {forward.privateUrl
        ? <button type="button" className={toolbar.action} disabled={busy}
          onClick={() => void copy()}>{copied ? 'Copied' : 'Copy private URL'}</button>
        : <button type="button" className={toolbar.action} disabled={busy}
          onClick={() => void publish()}>Create private URL</button>}
      <button type="button" className={toolbar.action} disabled={busy}
        title={forward.preview ? 'Stop the preview server and its port' : 'Stop forwarding this port. The server keeps running.'}
        onClick={() => void run(() => window.anvil.ports.stop(forward.port, taskId))}>{forward.preview ? 'Stop preview' : 'Stop'}</button>
    </div>
    {forward.privateUrl && <p className="text-[11px] text-faint">Anyone on your tailnet can open this.</p>}
    {!forward.privateUrl && forward.privateUrlError && <p className="text-[11px] text-dim">{forward.privateUrlError}</p>}
    {!forward.privateUrl && !forward.privateUrlError && !desktop && <p className="text-[11px] text-dim">A private URL needs Tailscale HTTPS and is visible to your whole tailnet.</p>}
  </li>
}

export function TaskPorts({ taskId, onOpenBrowser, className }: { taskId: string; onOpenBrowser?: (url: string) => void; className?: string }): JSX.Element | null {
  const ports = usePortForwards(taskId)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<CSSProperties>({})
  const [port, setPort] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const remote = window.anvil.ports.remote(taskId)

  useEffect(() => {
    if (!open) return
    const place = (): void => {
      const rect = buttonRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(380, window.innerWidth - 32)
      const left = Math.max(16, Math.min(rect.right - width, window.innerWidth - 16 - width))
      setPosition({ position: 'fixed', top: rect.bottom + 6, left, width })
    }
    place()
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false)
        buttonRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', place)
    }
  }, [open])

  if (!remote && !ports.length) return null

  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const value = Number(port)
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      setError('Enter a port between 1 and 65535.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await window.anvil.ports.expose({ port: value, taskId, createdBy: 'user' })
      setPort('')
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  const taskPorts = ports.filter((forward) => !forward.taskId || forward.taskId === taskId)
  const openBrowser = onOpenBrowser ? (url: string): void => {
    onOpenBrowser(url)
    setOpen(false)
  } : undefined

  return <div ref={rootRef} className={cn('inline-flex shrink-0', className)}>
    <button
      ref={buttonRef}
      type="button"
      className={cn(toolbar.action, 'h-7 rounded-ui-md! px-1.5 aria-expanded:bg-hover aria-expanded:text-fg')}
      aria-label={taskPorts.length ? `Ports: ${taskPorts.length}` : 'Ports'}
      aria-haspopup="dialog"
      aria-expanded={open}
      title="Ports forwarded from the Anvil server"
      onClick={() => setOpen((value) => !value)}
    >
      <Icon icon={FEATURE_ICON.ports} size={16} aria-hidden="true" />
      {taskPorts.length > 0 && <span className="tabular-nums">{taskPorts.length}</span>}
    </button>
    {open && createPortal(<div
      ref={popoverRef}
      role="dialog"
      aria-label="Forwarded ports"
      style={position}
      className="z-40 flex flex-col gap-2 rounded-ui-lg border border-line-strong bg-overlay p-3 text-fg shadow-[0_12px_32px_var(--float-shadow)]"
    >
      {taskPorts.length
        ? <ul className="flex flex-col">
          {taskPorts.map((forward) => <PortRow key={forward.port} forward={forward} taskId={taskId} onOpenBrowser={openBrowser} onError={setError} />)}
        </ul>
        : <p className="text-xs text-dim">No ports forwarded yet. Previews the agent starts appear here, or add a port below.</p>}
      <form className="flex gap-1.5" onSubmit={(event) => void add(event)}>
        <input
          aria-label="Port to forward"
          inputMode="numeric"
          placeholder="Port, e.g. 5173"
          className="min-w-0 flex-1 rounded-md border border-line-strong bg-canvas px-2 py-1 font-mono text-xs text-fg focus-visible:outline-2 focus-visible:outline-accent"
          value={port}
          onChange={(event) => setPort(event.target.value.replace(/[^0-9]/g, '').slice(0, 5))}
        />
        <button type="submit" className={cn(toolbar.action, 'self-center bg-hover')} disabled={busy || !port}>{busy ? 'Forwarding…' : 'Forward'}</button>
      </form>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>, document.body)}
  </div>
}
