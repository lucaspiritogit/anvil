import { isIP } from 'node:net'
import type { TailscaleDevice, TailscaleDiscovery } from '@anvil/protocol/desktop-requests'
import { findTailscale, parseCommandJson, runCommand, tailscaleHostname, type TailscaleStatus } from '../../../server/src/tailscale-cli'

const PROBE_TIMEOUT_MS = 5_000
const MAX_HEALTH_BYTES = 16 * 1024
const PROBE_PORTS = [443, 8443, 10000]

interface Peer {
  DNSName?: unknown
  Online?: unknown
  TailscaleIPs?: unknown
}

function peerDevice(value: unknown): TailscaleDevice | undefined {
  if (!value || typeof value !== 'object') return undefined
  const peer = value as Peer
  const dnsName = tailscaleHostname(peer.DNSName)?.toLowerCase()
  if (!dnsName || dnsName.endsWith('.mullvad.ts.net')) return undefined
  const name = dnsName.split('.')[0]
  const addresses = (Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs : [])
    .flatMap((address) => typeof address !== 'string' ? [] : isIP(address) === 4 ? [address] : isIP(address) === 6 && !address.includes('%') ? [new URL(`http://[${address}]`).hostname] : [])
  return { dnsName, name, hosts: [dnsName, name, ...addresses], online: peer.Online === true }
}

async function readHealth(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_HEALTH_BYTES) {
      await reader.cancel()
      return undefined
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

export class TailscaleDiscoverer {
  private known = new Set<string>()

  constructor(private readonly options: {
    find?: () => Promise<string | undefined>
    request?: typeof fetch
    timeoutMs?: number
  } = {}) {}

  async devices(): Promise<TailscaleDiscovery> {
    const binary = await (this.options.find ?? findTailscale)()
    if (!binary) return { status: 'missing' }
    let status: TailscaleStatus | null
    try {
      status = parseCommandJson(await runCommand(binary, ['status', '--json']), 'status') as TailscaleStatus | null
    } catch (error) {
      console.warn('Could not list Tailscale devices:', error)
      return { status: 'unavailable' }
    }
    switch (status?.BackendState) {
      case 'Running': break
      case 'Stopped': return { status: 'stopped' }
      case 'NeedsLogin': return { status: 'signed-out' }
      case 'NeedsMachineAuth': return { status: 'unapproved' }
      default: return { status: 'unavailable' }
    }
    const self = tailscaleHostname(status.Self?.DNSName)?.toLowerCase()
    const devices = new Map<string, TailscaleDevice>()
    for (const peer of Object.values(status.Peer ?? {})) {
      const device = peerDevice(peer)
      if (device && device.dnsName !== self) devices.set(device.dnsName, device)
    }
    this.known = new Set([...devices.values()].filter((device) => device.online).map((device) => device.dnsName))
    return { status: 'ready', devices: [...devices.values()].sort((a, b) => a.name.localeCompare(b.name)) }
  }

  async probe(dnsName: string): Promise<string | null> {
    if (!this.known.has(dnsName)) return null
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? PROBE_TIMEOUT_MS)
    try {
      for (const port of PROBE_PORTS) {
        const origin = new URL(`https://${dnsName}:${port}`).origin
        const response = await (this.options.request ?? fetch)(`${origin}/health`, { redirect: 'manual', credentials: 'omit', signal })
        if (response.ok) {
          const health = await readHealth(response) as { service?: unknown; ok?: unknown } | null | undefined
          if (health?.service === 'anvil' && health.ok === true) return origin
        } else {
          await response.body?.cancel()
        }
      }
    } catch {}
    return null
  }
}
