import { useEffect, useState } from 'react'
import type { DesktopMachine } from '@anvil/protocol/desktop-requests'
import { IS_MAC } from '../keys'

export const THIS_COMPUTER = IS_MAC ? 'This Mac' : 'This computer'

export interface MachineTag {
  label: string
  local: boolean
  offline: boolean
}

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

const NAMES_KEY = 'anvil.machine-names'
const names = new Map<string, Promise<string>>()

function savedNames(): Map<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(NAMES_KEY) ?? '{}')
    return new Map(value && typeof value === 'object' ? Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string') : [])
  } catch {
    return new Map()
  }
}

function saveName(key: string, name: string): void {
  const saved = savedNames()
  if (saved.get(key) === name) return
  try { localStorage.setItem(NAMES_KEY, JSON.stringify(Object.fromEntries(saved.set(key, name)))) } catch {}
}

function shortHost(url: string): string {
  const host = new URL(url).hostname
  return /^[0-9.]+$/.test(host) || host.includes(':') ? host : host.split('.')[0]
}

const tags = new Map<string, MachineTag>()

function stableTag(tag: MachineTag): MachineTag {
  const key = JSON.stringify(tag)
  const known = tags.get(key)
  if (known) return known
  tags.set(key, tag)
  return tag
}

export function useMachineNames() {
  const machines = useMachines()
  const home = window.anvil.machines ? null : browserServer()
  const [resolved, setResolved] = useState(savedNames)
  const homeKey = home ?? 'home'
  useEffect(() => {
    let active = true
    const load = (key: string, id?: string): void => {
      let request = names.get(key)
      if (!request) {
        request = window.anvil.app.machineName(id)
        names.set(key, request)
      }
      void request.then((name) => {
        if (name) saveName(key, name)
        if (active && name) setResolved((previous) => previous.get(key) === name ? previous : new Map(previous).set(key, name))
      }, () => names.delete(key))
    }
    load(homeKey)
    for (const machine of machines) load(machine.id, machine.id)
    return () => { active = false }
  }, [homeKey, machines])

  const homeLabel = resolved.get(homeKey) ?? (home ? shortHost(home) : 'Local')
  const labeled = machines.map((machine) => ({
    ...machine,
    label: resolved.get(machine.id) ?? (machine.local ? 'Local' : shortHost(machine.url))
  }))
  const machineName = (id?: string): string => id ? labeled.find((machine) => machine.id === id)?.label ?? 'Remote' : homeLabel
  const machineTag = (id: string | undefined, isUnreachable: (id: string) => boolean): MachineTag => stableTag(!id && !home
    ? { label: THIS_COMPUTER, local: true, offline: false }
    : { label: machineName(id), local: false, offline: id !== undefined && isUnreachable(id) })
  return { home, homeLabel, machines: labeled, machineName, machineTag }
}
