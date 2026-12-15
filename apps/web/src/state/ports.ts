import { useEffect } from 'react'
import { create } from 'zustand'
import type { PortForward } from '@anvil/protocol/ports'

export const TAILSCALE_HINT = 'Enable Tailscale HTTPS in Settings to get a private URL.'

const HOME = ''
const EMPTY: PortForward[] = []
const usePorts = create<{ ports: Record<string, PortForward[]> }>(() => ({ ports: {} }))
let listening = false
const machineListeners = new Map<string, number>()
const machineStops = new Map<string, () => void>()

function setPorts(machine: string, ports: PortForward[]): void {
  usePorts.setState((state) => ({ ports: { ...state.ports, [machine]: ports } }))
}

export function refreshPortForwards(taskId?: string): Promise<void> {
  const machine = window.anvil.ports.machine(taskId) ?? HOME
  return window.anvil.ports.list(machine === HOME ? undefined : taskId).then((ports) => { setPorts(machine, ports) }, () => undefined)
}

function listen(): void {
  if (listening) return
  listening = true
  window.anvil.ports.onChanged((ports) => { setPorts(HOME, ports) })
  window.anvil.app.onReady(() => { void refreshPortForwards() })
  void refreshPortForwards()
}

function listenMachine(machine: string, taskId: string): () => void {
  machineListeners.set(machine, (machineListeners.get(machine) ?? 0) + 1)
  if (!machineStops.has(machine)) {
    machineStops.set(machine, window.anvil.ports.onChanged((ports) => { setPorts(machine, ports) }, taskId))
    void refreshPortForwards(taskId)
  }
  return () => {
    const count = (machineListeners.get(machine) ?? 1) - 1
    if (count > 0) { machineListeners.set(machine, count); return }
    machineListeners.delete(machine)
    machineStops.get(machine)?.()
    machineStops.delete(machine)
  }
}

export function usePortForwards(taskId?: string): PortForward[] {
  const machine = window.anvil.ports.machine(taskId) ?? HOME
  useEffect(() => {
    listen()
    return machine === HOME || !taskId ? undefined : listenMachine(machine, taskId)
  }, [machine, taskId])
  return usePorts((state) => state.ports[machine] ?? EMPTY)
}

function openBrowserWindow(): Window | null {
  const popup = window.open('about:blank', '_blank')
  if (popup) popup.opener = null
  return popup
}

export function confirmPublish(port: number): boolean {
  return window.confirm(`Publish port ${port} as a private URL? Anyone on your tailnet can open it until you stop the forward.`)
}

export async function openPortOnThisComputer(port: number, options: { taskId?: string; label?: string; path?: string } = {}): Promise<void> {
  const path = options.path ?? '/'
  const desktop = window.anvil.ports.desktop
  const machine = window.anvil.ports.machine(options.taskId) ?? HOME
  const published = !desktop && (usePorts.getState().ports[machine] ?? EMPTY).some((forward) => forward.port === port && forward.privateUrl)
  if (!desktop && !published && !confirmPublish(port)) return
  const popup = desktop ? null : openBrowserWindow()
  try {
    const grant = await window.anvil.ports.expose({
      port,
      createdBy: 'user',
      ...(desktop ? {} : { publish: true }),
      ...(options.taskId ? { taskId: options.taskId } : {}),
      ...(options.label ? { label: options.label } : {})
    })
    if (desktop) {
      await desktop.openExternal({ port, token: grant.token, ...(path !== '/' ? { path } : {}) }, options.taskId)
      return
    }
    if (!grant.privateUrl) throw new Error(grant.privateUrlError ?? TAILSCALE_HINT)
    const target = `${grant.privateUrl}${path}`
    if (popup) popup.location.href = target
    else window.open(target, '_blank', 'noopener,noreferrer')
  } catch (error) {
    popup?.close()
    throw error
  }
}

export function localhostLink(href: string): { port: number; path: string } | undefined {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) return undefined
  const port = url.port ? Number(url.port) : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
  return { port, path: `${url.pathname}${url.search}${url.hash}` }
}
