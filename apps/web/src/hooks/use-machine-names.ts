import { useEffect, useState } from 'react'
import type { DesktopMachine } from '@anvil/protocol/desktop-requests'

export function useMachines(): DesktopMachine[] {
  const api = window.anvil.machines
  const [machines, setMachines] = useState<DesktopMachine[]>(() => api?.list() ?? [])
  useEffect(() => {
    if (!api) return
    setMachines(api.list())
    return api.onChanged(setMachines)
  }, [api])
  return machines
}

function browserServer(): string | null {
  const { hostname, origin } = window.location
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? null : origin
}

function useHomeServer(): string | null | undefined {
  const connection = window.anvil.serverConnection
  const [home, setHome] = useState<string | null | undefined>(() => connection ? undefined : browserServer())
  useEffect(() => {
    if (!connection) return
    let active = true
    void connection.get().then((state) => {
      if (active) setHome(state.target.mode === 'remote' ? state.url : null)
    }, () => { if (active) setHome(null) })
    const stop = connection.onChanged((state) => setHome(state.target.mode === 'remote' ? state.url : null))
    return () => { active = false; stop() }
  }, [connection])
  return home
}

const names = new Map<string, Promise<string>>()

function shortHost(url: string): string {
  const host = new URL(url).hostname
  return /^[0-9.]+$/.test(host) || host.includes(':') ? host : host.split('.')[0]
}

export function useMachineNames() {
  const machines = useMachines()
  const server = useHomeServer()
  const home = server ?? null
  const [resolved, setResolved] = useState(new Map<string, string>())
  const homeKey = server === undefined ? '' : server ?? 'home'
  useEffect(() => {
    let active = true
    const load = (key: string, id?: string): void => {
      let request = names.get(key)
      if (!request) {
        request = window.anvil.app.machineName(id)
        names.set(key, request)
      }
      void request.then((name) => {
        if (active && name) setResolved((previous) => previous.get(key) === name ? previous : new Map(previous).set(key, name))
      }, () => names.delete(key))
    }
    if (homeKey) load(homeKey)
    for (const machine of machines) load(machine.id, machine.id)
    return () => { active = false }
  }, [homeKey, machines])

  const homeLabel = resolved.get(homeKey) ?? (home ? shortHost(home) : 'Local')
  const labeled = machines.map((machine) => ({
    ...machine,
    label: resolved.get(machine.id) ?? (machine.local ? 'Local' : shortHost(machine.url))
  }))
  const machineName = (id?: string): string => id ? labeled.find((machine) => machine.id === id)?.label ?? 'Remote' : homeLabel
  return { home, homeLabel, machines: labeled, machineName }
}
