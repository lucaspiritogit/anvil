import { useState, type JSX, type ReactNode } from 'react'
import { useMachineNames } from '../hooks/use-machine-names'
import { useUnreachableMachines } from '../hooks/use-unreachable-machines'
import { Icon } from '../icons'
import { btn, cn } from '../ui'

export function SavedServers({ homeUrl, disabled, onConnect, children }: {
  homeUrl: string | null
  disabled: boolean
  onConnect: (url: string) => void
  children?: ReactNode
}): JSX.Element | null {
  const api = window.anvil.machines
  const { machines, homeLabel } = useMachineNames()
  const { homeUnreachable, isUnreachable } = useUnreachableMachines(machines, homeUrl)
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState('')
  if (!api) return null

  const servers = [
    ...(homeUrl ? [{ id: null, url: homeUrl, label: homeLabel, offline: homeUnreachable }] : []),
    ...machines
      .filter((machine) => !machine.local && machine.url !== homeUrl)
      .map((machine) => ({ id: machine.id, url: machine.url, label: machine.label, offline: isUnreachable(machine.id) }))
  ]

  const remove = async (id: string): Promise<void> => {
    setRemoving(id)
    setError('')
    try {
      await api.remove(id)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not remove the server.')
    } finally {
      setRemoving(null)
    }
  }

  return (
    <section aria-labelledby="saved-servers" className="mb-6 border border-line bg-raised">
      <h3 id="saved-servers" className="border-b border-line px-4 py-2.5 text-[13px] font-medium text-soft">Saved servers</h3>
      {servers.length === 0
        ? <p className="px-4 py-3.5 text-xs text-dim">Remote servers you connect to are saved here.</p>
        : (
          <ul aria-label="Saved servers" className="divide-y divide-line">
            {servers.map(({ id, url, label, offline }) => (
              <li key={url} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
                <span className={cn('grid size-7 shrink-0 place-items-center border', offline ? 'border-line text-faint' : 'border-line-strong text-accent')}>
                  <Icon icon="server" size={15} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-[1_1_200px]">
                  <span className={cn('block truncate text-sm font-medium', offline && 'text-faint')}>{label}</span>
                  <code className={cn('mt-0.5 block break-all text-xs', offline ? 'text-faint' : 'text-dim')}>{url}</code>
                </span>
                {(offline || id === null) && <span className={cn('text-xs', offline ? 'text-faint' : 'text-ok')}>{offline ? 'Not reachable' : 'In use'}</span>}
                {id !== null && (
                  <span className="flex shrink-0 items-center gap-2">
                    <button type="button" className={btn.ghost} aria-label={`Connect to ${url}`} disabled={disabled || removing !== null} onClick={() => onConnect(url)}>Connect</button>
                    <button type="button" className={btn.ghost} aria-label={`Remove ${url}`} disabled={disabled || removing !== null} onClick={() => { void remove(id) }}>Remove</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      <div className="px-4 pb-3.5 empty:hidden">
        {children}
        {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
      </div>
    </section>
  )
}
