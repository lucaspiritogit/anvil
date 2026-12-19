import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { ConnectionsStatus } from '@anvil/protocol/types'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { closeProcessTree } from './process-tree'

interface TailscaleStatus {
  BackendState?: string
  Self?: { DNSName?: string }
}

export interface ServeConfig {
  TCP?: Record<string, unknown>
  Foreground?: Record<string, ServeConfig>
}

function parseCommandJson(output: string, command: string): Record<string, unknown> | null {
  let value: unknown
  try {
    value = JSON.parse(output)
  } catch {
    // The macOS CLI can print a startup failure to stdout and still exit zero.
    const details = output.trim().slice(0, 2048) || 'Tailscale returned an empty response.'
    throw new Error(`Could not read Tailscale ${command}. ${details}`)
  }
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Could not read Tailscale ${command}: expected a JSON object.`)
  }
  return value as Record<string, unknown>
}

export const DEFAULT_TAILSCALE_HTTPS_PORT = 443

type EndpointCheck = NonNullable<ConnectionsStatus['tailscaleCheck']>

export async function checkTailscaleEndpoint(origin: string, endpointId: string, request = fetch): Promise<EndpointCheck> {
  try {
    const response = await request(`${origin}/health`, { redirect: 'error', signal: AbortSignal.timeout(5000) })
    await response.body?.cancel()
    const matches = response.headers.get('X-Anvil-Endpoint') === endpointId
    return { checkedAt: Date.now(), result: !response.ok ? 'httpError' : matches ? 'verified' : 'mismatch' }
  } catch {
    return { checkedAt: Date.now(), result: 'unreachable' }
  }
}

export interface TailscaleConnection {
  status(): Pick<ConnectionsStatus, 'tailscaleHttps' | 'tailscaleUrl' | 'tailscalePort' | 'tailscaleSetupUrl' | 'tailscaleCheck'>
  test(): Promise<void>
  configure(enabled: boolean, port?: number): Promise<void>
  onStopped(listener: (message: string) => void): () => void
  exposePort?(port: number, host?: string, stopped?: (message: string) => void): Promise<string>
  unexposePort?(port: number): Promise<void>
  close(): Promise<void>
}

function servesPort(config: ServeConfig | null, port: number): boolean {
  const key = String(port)
  return Boolean(config?.TCP?.[key] || Object.values(config?.Foreground ?? {}).some((entry) => entry.TCP?.[key]))
}

const FALLBACK_HTTPS_PORTS = [443, 8443, 10000, ...Array.from({ length: 20 }, (_, index) => 8444 + index)]

export function chooseTailscalePort(config: ServeConfig | null, preferred: number): number {
  const candidates = [...new Set([preferred, ...FALLBACK_HTTPS_PORTS])]
  const port = candidates.find((candidate) => !servesPort(config, candidate))
  if (port === undefined) {
    throw new Error(`Tailscale port ${preferred} and every fallback port are already serving other applications. Free a port or choose another one in Settings.`)
  }
  return port
}

function httpsUrl(hostname: string, port: number): string {
  return port === 443 ? `https://${hostname}` : `https://${hostname}:${port}`
}

interface ServeProcess {
  child: ChildProcess
  closed: Promise<void>
  ready: Promise<void>
}

function startServe(binary: string, args: string[], handlers: {
  setupUrl(url: string): void
  closed(message: string): void
}): ServeProcess {
  const serving = startCommand(binary, args)
  const closed = new Promise<void>((resolve) => serving.once('close', () => resolve()))
  let output = ''
  const ready = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Tailscale HTTPS setup did not finish. Enable HTTPS in your Tailscale admin console, then retry. ${output.trim()}`))
    }, 20_000)
    const collect = (chunk: Buffer): void => {
      output = (output + chunk.toString()).slice(-8192)
      const startupFailure = output.match(/The Tailscale (?:CLI|GUI) failed to start:[^\r\n]*(?:\r?\n)/)?.[0]
      if (startupFailure) {
        clearTimeout(timeout)
        reject(new Error(startupFailure.trim()))
        return
      }
      // Tailscale waits for browser approval even with --yes. Return that
      // step to the user instead of leaving the connection transition pending.
      const approvalLink = output.match(/https:\/\/(?:login|admin)\.tailscale\.com\/[^\s]+(?=\s)/)?.[0]
      if (approvalLink) {
        handlers.setupUrl(approvalLink)
        clearTimeout(timeout)
        reject(new Error('Tailscale needs HTTPS approval. Open the setup link below, complete setup, then enable Tailscale HTTPS again.'))
        return
      }
      if (output.includes('Press Ctrl+C to exit.')) {
        clearTimeout(timeout)
        resolve()
      }
    }
    serving.stdout?.on('data', collect)
    serving.stderr?.on('data', collect)
    serving.once('error', (error) => { clearTimeout(timeout); reject(error) })
    serving.once('close', () => {
      clearTimeout(timeout)
      const message = `Tailscale HTTPS stopped. ${output.trim()}`
      reject(new Error(message))
      handlers.closed(message)
    })
  })
  return { child: serving, closed, ready }
}

async function findTailscale(): Promise<string> {
  const executable = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'
  const candidates = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((directory) => join(directory, executable))
  if (process.platform === 'darwin') {
    // The macOS CLI shim can be a shell script that does not forward signals.
    candidates.unshift('/Applications/Tailscale.app/Contents/MacOS/Tailscale', join(homedir(), 'Applications/Tailscale.app/Contents/MacOS/Tailscale'))
  }
  if (process.platform === 'win32' && process.env.ProgramFiles) candidates.push(join(process.env.ProgramFiles, 'Tailscale', executable))
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch { /* Try the next installed location. */ }
  }
  throw new Error('Install Tailscale on this computer and sign in, then enable Tailscale HTTPS again.')
}

function startCommand(binary: string, args: string[]) {
  return spawn(binary, args, {
    // The macOS app chooses GUI mode when launched without terminal variables.
    // Force CLI mode for both status requests and the long-running Serve command.
    env: process.platform === 'darwin' ? { ...process.env, TAILSCALE_BE_CLI: '1' } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32'
  })
}

function stopCommand(child: ChildProcess, closed: Promise<void>): Promise<void> {
  return closeProcessTree(child.pid, closed, (force) => {
    if (!child.pid) return
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.on('error', () => { child.kill('SIGKILL') })
      return
    }
    try {
      // Signal the group even when a wrapper exited and its children hold the pipes.
      process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  })
}

async function runCommand(binary: string, args: string[]): Promise<string> {
  const child = startCommand(binary, args)
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  let output = ''
  let errors = ''
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Tailscale did not respond within 10 seconds.')), 10_000)
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString()
        if (output.length > 1024 * 1024) reject(new Error('Tailscale returned too much output.'))
      })
      child.stderr.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-8192) })
      child.once('error', reject)
      child.once('close', (code) => {
        if (code === 0) resolve(output)
        else reject(new Error(errors.trim() || output.trim().slice(0, 2048) || `Tailscale exited with code ${code}.`))
      })
    })
  } catch (error) {
    await stopCommand(child, closed)
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

/** Foreground Serve belongs to this process; stopping it removes only its own route. */
export function createTailscaleConnection(proxy: {
  start(origin: string, endpointId: string): Promise<string>
  stop(): Promise<void>
}): TailscaleConnection {
  let child: ChildProcess | undefined
  let childClosed: Promise<void> | undefined
  let url: string | undefined
  let endpointId: string | undefined
  let check: EndpointCheck | undefined
  let inFlight: Promise<void> | undefined
  const test = async (): Promise<void> => {
    if (!url || !endpointId) throw new Error('Tailscale HTTPS is disabled.')
    if (inFlight) return inFlight
    const id = endpointId
    inFlight = checkTailscaleEndpoint(url, id).then((result) => {
      if (id === endpointId) check = result
    }).finally(() => {
      if (id === endpointId) inFlight = undefined
    })
    return inFlight
  }
  let hostname: string | undefined
  let servingPort: number | undefined
  let requestedPort: number | undefined
  let setupUrl: string | undefined
  let disposed = false
  let tailscaleBinary: string | undefined
  const listeners = new Set<(message: string) => void>()
  const ports = new Map<number, ServeProcess & { stopped?: (message: string) => void }>()

  const stopPort = async (port: number, notify = false): Promise<void> => {
    const active = ports.get(port)
    ports.delete(port)
    if (!active) return
    if (notify) active.stopped?.('Tailscale HTTPS stopped.')
    await stopCommand(active.child, active.closed)
  }
  const stopPorts = async (): Promise<void> => {
    await Promise.all([...ports.keys()].map((port) => stopPort(port, true)))
  }

  const stop = async (): Promise<void> => {
    const active = child
    const closed = childClosed
    child = undefined
    childClosed = undefined
    url = undefined
    endpointId = undefined
    check = undefined
    inFlight = undefined
    hostname = undefined
    servingPort = undefined
    requestedPort = undefined
    // Close the loopback listener even if the Tailscale daemon is unavailable.
    await Promise.all([
      stopPorts(),
      proxy.stop(),
      active && closed ? stopCommand(active, closed) : Promise.resolve()
    ])
  }

  return {
    test,
    status: () => ({
      tailscaleHttps: url !== undefined,
      ...(url && check ? { tailscaleCheck: check } : {}),
      ...(url ? { tailscaleUrl: url } : {}),
      ...(url && servingPort ? { tailscalePort: servingPort } : {}),
      ...(setupUrl ? { tailscaleSetupUrl: setupUrl } : {})
    }),
    onStopped(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async close() {
      disposed = true
      await stop()
    },
    async exposePort(port, host = '127.0.0.1', stopped) {
      const origin = url
      const serveHost = hostname
      const binary = tailscaleBinary
      if (!origin || !serveHost || !binary || disposed) throw new Error('Enable Tailscale HTTPS in Settings to get a private URL.')
      if (port === servingPort) throw new Error(`Tailscale port ${port} serves Anvil itself.`)
      const privateUrl = `https://${serveHost}:${port}`
      if (ports.has(port)) {
        await ports.get(port)!.ready
        return privateUrl
      }
      const config = parseCommandJson(await runCommand(binary, ['serve', 'status', '--json']), 'Serve status') as ServeConfig | null
      if (servesPort(config, port)) throw new Error(`Tailscale port ${port} is already serving another application.`)
      if (ports.has(port) || url !== origin) throw new Error('Tailscale HTTPS changed while exposing the port.')
      const target = host.includes(':') ? `http://[${host}]:${port}` : `http://${host}:${port}`
      const serving: ServeProcess = startServe(binary, ['serve', `--https=${port}`, '--yes', target], {
        setupUrl: (link) => { setupUrl = link },
        closed: (message) => {
          if (ports.get(port)?.child !== serving.child) return
          ports.delete(port)
          stopped?.(message)
        }
      })
      ports.set(port, { ...serving, stopped })
      try {
        await serving.ready
      } catch (error) {
        await stopPort(port)
        throw error
      }
      if (ports.get(port)?.child !== serving.child) throw new Error('Tailscale stopped serving the port during setup.')
      return privateUrl
    },
    async unexposePort(port) {
      await stopPort(port)
    },
    async configure(enabled, port = DEFAULT_TAILSCALE_HTTPS_PORT) {
      setupUrl = undefined
      if (!enabled) return stop()
      if (disposed) throw new Error('Anvil server is closing.')
      if (url && requestedPort === port) return
      if (url) await stop()
      const binary = await findTailscale()
      const run = async (args: string[]): Promise<string> => {
        try {
          return await runCommand(binary, args)
        } catch (error) {
          const details = error instanceof Error ? error.message : 'The Tailscale command failed.'
          throw new Error(`Could not contact Tailscale. ${details}`)
        }
      }
      const status = parseCommandJson(await run(['status', '--json']), 'status') as TailscaleStatus | null
      if (!status || typeof status.BackendState !== 'string') {
        throw new Error('Tailscale returned status without a connection state.')
      }
      if (status.BackendState !== 'Running') throw new Error('Connect Tailscale on this computer, then enable Tailscale HTTPS again.')
      const dnsName = typeof status.Self?.DNSName === 'string' ? status.Self.DNSName.replace(/\.$/, '') : undefined
      if (!dnsName || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/i.test(dnsName)) {
        throw new Error('Tailscale has no HTTPS hostname. Enable MagicDNS and HTTPS certificates in your Tailscale admin console.')
      }
      const config = parseCommandJson(await run(['serve', 'status', '--json']), 'Serve status') as ServeConfig | null
      const chosenPort = chooseTailscalePort(config, port)
      const origin = httpsUrl(dnsName, chosenPort)
      if (disposed) throw new Error('Anvil server is closing.')
      try {
        const id = randomUUID()
        const target = await proxy.start(origin, id)
        if (disposed) throw new Error('Anvil server is closing.')
        const started = startServe(binary, ['serve', `--https=${chosenPort}`, '--yes', target], {
          setupUrl: (link) => { setupUrl = link },
          closed: (message) => {
            if (child !== serving) return
            const wasReady = url !== undefined
            child = undefined
            url = undefined
            endpointId = undefined
            check = undefined
            inFlight = undefined
            hostname = undefined
            servingPort = undefined
            requestedPort = undefined
            void stopPorts()
            void proxy.stop().catch((error) => console.error('Could not close Tailscale listener:', error))
            if (wasReady) for (const listener of listeners) listener(message)
          }
        })
        const serving = started.child
        child = serving
        childClosed = started.closed
        await started.ready
        if (disposed || child !== serving) throw new Error('Tailscale HTTPS stopped during setup.')
        url = origin
        hostname = dnsName
        servingPort = chosenPort
        requestedPort = port
        tailscaleBinary = binary
        endpointId = id
        await test()
        if (disposed || child !== serving) throw new Error('Tailscale HTTPS stopped during verification.')
      } catch (error) {
        await stop()
        throw error
      }
    }
  }
}
