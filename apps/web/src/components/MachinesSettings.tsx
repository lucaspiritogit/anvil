import { useState, type FormEvent, type JSX } from 'react'
import { serverAddress } from '@anvil/protocol/server-address'
import { FEATURE_ICON } from '../feature-icons'
import { THIS_COMPUTER, useMachineNames } from '../hooks/use-machine-names'
import { useUnreachableMachines } from '../hooks/use-unreachable-machines'
import { Icon } from '../icons'
import { btn, cn, field } from '../ui'
import { TailscaleMachines } from './TailscaleMachines'

function failure(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

function workspaceNote(label: string, workspace: string | undefined, others: string[] | undefined): string | undefined {
  if (!workspace || !others?.length) return undefined
  return `Showing tasks from the ${workspace} workspace. Tasks in ${others.join(', ')} are not shown here. Open ${label} in a browser to see them.`
}

export function MachinesSettings(): JSX.Element | null {
  const api = window.anvil.machines
  const { machines, homeLabel } = useMachineNames()
  const { isUnreachable } = useUnreachableMachines(machines, null)
  const [url, setUrl] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState('')
  if (!api) return null

  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (pending !== null) return
    let normalized: string
    try {
      normalized = serverAddress(url.trim())
    } catch (problem) {
      setError(failure(problem, 'Enter a valid Anvil server URL.'))
      return
    }
    setPending('add')
    setError('')
    try {
      await api.add(normalized)
      setUrl('')
    } catch (problem) {
      setError(failure(problem, 'Could not reach the Anvil server.'))
    } finally {
      setPending(null)
    }
  }

  const remove = async (id: string): Promise<void> => {
    setPending(id)
    setError('')
    try {
      await api.remove(id)
    } catch (problem) {
      setError(failure(problem, 'Could not remove the machine.'))
    } finally {
      setPending(null)
    }
  }

  return (
    <section aria-labelledby="machines-settings" className="mb-6 border border-line bg-raised">
      <h3 id="machines-settings" className="border-b border-line px-4 py-2.5 text-[13px] font-medium text-soft">Machines</h3>
      <p className="px-4 py-3 text-xs text-dim">Anvil always uses the server on this computer. Add other Anvil servers to run tasks on them and see their work in the sidebar.</p>
      <ul aria-label="Machines" className="divide-y divide-line border-y border-line">
        <li className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
          <span className="grid size-7 shrink-0 place-items-center border border-line-strong text-dim">
            <Icon icon={FEATURE_ICON.machine} size={15} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-[1_1_200px]">
            <span className="block truncate text-sm font-medium">{THIS_COMPUTER}</span>
            <span className="mt-0.5 block truncate text-xs text-dim">{homeLabel === 'Local' ? 'Built-in server' : `${homeLabel} · Built-in server`}</span>
          </span>
        </li>
        {machines.map(({ id, url: address, label, workspace, otherWorkspaces }) => {
          const offline = isUnreachable(id)
          const note = workspaceNote(label, workspace, otherWorkspaces)
          return (
            <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
              <span className={cn('grid size-7 shrink-0 place-items-center border', offline ? 'border-line text-faint' : 'border-line-strong text-accent')}>
                <Icon icon="server" size={15} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-[1_1_200px]">
                <span className={cn('block truncate text-sm font-medium', offline && 'text-faint')}>{label}</span>
                <code className={cn('mt-0.5 block break-all text-xs', offline ? 'text-faint' : 'text-dim')}>{address}</code>
                {note && <span className="mt-1.5 block text-xs text-dim">{note}</span>}
              </span>
              {offline && <span className="text-xs text-faint">Offline</span>}
              <button type="button" className={btn.ghost} aria-label={`Remove ${address}`} title="Hides its tasks here. Nothing is deleted on that machine."
                disabled={pending !== null} onClick={() => { void remove(id) }}>Remove</button>
            </li>
          )
        })}
      </ul>
      <TailscaleMachines api={api} machines={machines} disabled={pending !== null} onBusy={(busy) => setPending(busy ? 'tailscale' : null)} />
      <form noValidate className="px-4 py-3.5" onSubmit={(event) => { void add(event) }}>
        <label htmlFor="machine-url" className={field.label}>Add a machine by address</label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id="machine-url"
            className={cn(field.control, 'min-w-0 flex-[1_1_220px] px-3 py-1')}
            type="url"
            inputMode="url"
            placeholder="https://anvil.example.com"
            value={url}
            disabled={pending !== null}
            spellCheck={false}
            onChange={(event) => { setUrl(event.target.value); setError('') }}
          />
          <button className={btn.primary} type="submit" disabled={pending !== null || url.trim().length === 0}>{pending === 'add' ? 'Adding…' : 'Add'}</button>
        </div>
        <small className={field.hint}>The HTTP or HTTPS address of its Anvil server, without a path.</small>
        {pending === 'add' && <p role="status" className="mt-3 text-xs text-dim">Verifying the server…</p>}
        {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
      </form>
    </section>
  )
}
