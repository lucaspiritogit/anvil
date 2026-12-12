import { useEffect } from 'react'
import { create } from 'zustand'
import type { PortForward } from '@anvil/protocol/ports'

export const TAILSCALE_HINT = 'Enable Tailscale HTTPS in Settings to get a private URL.'

const usePorts = create<{ ports: PortForward[] }>(() => ({ ports: [] }))
let listening = false

export function refreshPortForwards(): Promise<void> {
  return window.anvil.ports.list().then((ports) => { usePorts.setState({ ports }) }, () => undefined)
}

function listen(): void {
  if (listening) return
  listening = true
  window.anvil.ports.onChanged((ports) => { usePorts.setState({ ports }) })
  window.anvil.app.onReady(() => { void refreshPortForwards() })
  void refreshPortForwards()
}

export function usePortForwards(): PortForward[] {
  useEffect(listen, [])
  return usePorts((state) => state.ports)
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
  const published = !desktop && usePorts.getState().ports.some((forward) => forward.port === port && forward.privateUrl)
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
      await desktop.openExternal({ port, token: grant.token, ...(path !== '/' ? { path } : {}) })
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
