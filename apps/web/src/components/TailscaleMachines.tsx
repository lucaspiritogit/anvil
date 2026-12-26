import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import type { DesktopMachine, TailscaleDiscovery } from '@anvil/protocol/desktop-requests'
import { Icon } from '../icons'
import { btn, cn } from '../ui'

const UNAVAILABLE: Record<Exclude<TailscaleDiscovery['status'], 'ready'>, string> = {
  missing: 'Tailscale is not installed on this computer. Install it and sign in, then refresh.',
  stopped: 'Tailscale is turned off on this computer. Connect it, then refresh.',
  'signed-out': 'Tailscale is signed out on this computer. Sign in, then refresh.',
  unapproved: 'This computer is waiting for approval in your Tailscale admin console. Approve it, then refresh.',
  unavailable: 'Tailscale did not respond. Open it on this computer, then refresh.'
}

const SHOWN_NAMES = 6

function nameList(devices: { name: string }[]): string {
  const names = devices.slice(0, SHOWN_NAMES).map(({ name }) => name)
  const hidden = devices.length - names.length
  return `${names.join(', ')}${hidden ? ` and ${hidden} more` : ''}`
}

export function TailscaleMachines({ api, machines, disabled, onBusy }: {
  api: NonNullable<typeof window.anvil.machines>
  machines: DesktopMachine[]
  disabled: boolean
  onBusy: (busy: boolean) => void
}): JSX.Element {
  const [discovery, setDiscovery] = useState<TailscaleDiscovery | null>(null)
  const [searching, setSearching] = useState(true)
  const [probes, setProbes] = useState<ReadonlyMap<string, string | null>>(new Map())
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const run = useRef(0)

  const discover = useCallback(async (): Promise<void> => {
    const current = ++run.current
    setSearching(true)
    setError('')
    const result = await api.tailscaleDevices().catch((): TailscaleDiscovery => ({ status: 'unavailable' }))
    if (current !== run.current) return
    setDiscovery(result)
    setProbes(new Map())
    setSearching(false)
    if (result.status !== 'ready') return
    for (const { dnsName, online } of result.devices) {
      if (!online) continue
      void api.probeTailscale(dnsName).catch(() => null).then((url) => {
        if (current === run.current) setProbes((previous) => new Map(previous).set(dnsName, url))
      })
    }
  }, [api])

  useEffect(() => {
    void discover()
    return () => { run.current += 1 }
  }, [discover])

  const addedHosts = new Set(machines.map(({ url }) => new URL(url).hostname))
  const devices = (discovery?.status === 'ready' ? discovery.devices : []).map((device) => ({
    ...device,
    url: probes.get(device.dnsName),
    added: device.hosts.some((host) => addedHosts.has(host))
  }))
  const listed = devices.filter(({ added, url }) => added || url)
  const chosen = devices.filter(({ added, url, dnsName }) => !added && url && selected.has(dnsName))
  const checking = devices.filter(({ added, online, url }) => !added && online && url === undefined)
  const notFound = devices.filter(({ added, online, url }) => !added && online && url === null)
  const offline = devices.filter(({ added, online }) => !added && !online)

  const toggle = (dnsName: string, checked: boolean): void => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (checked) next.add(dnsName)
      else next.delete(dnsName)
      return next
    })
  }

  const addChosen = async (): Promise<void> => {
    setAdding(true)
    onBusy(true)
    setError('')
    const failed: typeof chosen = []
    for (const device of chosen) {
      try {
        await api.add(device.url!)
        toggle(device.dnsName, false)
      } catch {
        failed.push(device)
      }
    }
    if (failed.length) setError(`Could not add ${nameList(failed)}. Check that Anvil is still running there, then try again.`)
    setAdding(false)
    onBusy(false)
  }

  return (
    <div role="group" aria-labelledby="tailscale-devices" className="border-b border-line">
      <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2">
        <h4 id="tailscale-devices" className="text-[13px] font-medium text-soft">Found on Tailscale</h4>
        <button type="button" className={btn.ghost} disabled={disabled || searching || checking.length > 0} onClick={() => { void discover() }}>Refresh</button>
      </div>
      {listed.length > 0 && (
        <ul aria-label="Tailscale devices" className="divide-y divide-line border-y border-line">
          {listed.map(({ dnsName, name, url, added }) => {
            const row = <>
              <span className="grid size-7 shrink-0 place-items-center">
                {added
                  ? <Icon icon="check" size={15} aria-hidden="true" className="text-dim" />
                  : <input type="checkbox" className="accent-accent" aria-label={name} checked={selected.has(dnsName)} disabled={disabled}
                      onChange={(event) => toggle(dnsName, event.target.checked)} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-sm font-medium', added && 'text-dim')}>{name}</span>
                <code className="mt-0.5 block break-all text-xs text-dim">{url ?? dnsName}</code>
              </span>
              {added && <span className="text-xs text-dim">Added</span>}
            </>
            return (
              <li key={dnsName}>
                {added
                  ? <div className="flex items-center gap-4 px-4 py-2.5">{row}</div>
                  : <label className="flex cursor-pointer items-center gap-4 px-4 py-2.5 hover:bg-hover">{row}</label>}
              </li>
            )
          })}
        </ul>
      )}
      <div className="space-y-2 px-4 pt-2 pb-3.5 text-xs text-dim">
        {listed.some(({ added }) => !added) && (
          <button type="button" className={cn(btn.primary, 'my-1 text-sm')} disabled={disabled || chosen.length === 0} onClick={() => { void addChosen() }}>
            {adding ? 'Adding…' : chosen.length > 1 ? `Add ${chosen.length} selected` : 'Add selected'}
          </button>
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
        {(searching || checking.length > 0) && (
          <p role="status">{searching ? 'Looking for Tailscale devices…' : `Checking ${nameList(checking)} for Anvil…`}</p>
        )}
        {!searching && discovery && discovery.status !== 'ready' && <p role="status">{UNAVAILABLE[discovery.status]} You can still add a machine by address below.</p>}
        {!searching && discovery?.status === 'ready' && devices.length === 0 && <p role="status">No other devices on your tailnet.</p>}
        {!searching && notFound.length > 0 && (
          <p>Anvil not found on {nameList(notFound)}. To add a device, run Anvil there and turn on Tailscale HTTPS in its Settings &gt; Connections. For a custom port, add its address below.</p>
        )}
        {!searching && offline.length > 0 && <p className="text-faint">Offline: {nameList(offline)}</p>}
      </div>
    </div>
  )
}
