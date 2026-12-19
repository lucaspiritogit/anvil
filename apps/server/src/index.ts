import { join } from 'node:path'
import { homedir } from 'node:os'
import { createAnvilRuntime } from './runtime'
import { createAnvilHttpServer } from './http'
import { resolveAppDataDirectory } from '@anvil/app-data'
import { restoreShellPath } from './shell-path'
import { version } from '../package.json'
import { createTailscaleConnection } from './tailscale'
import type { HttpPortForwards, HttpRuntime } from './http'
import type { HeadlessAccessMode } from '@anvil/protocol/types'
import { BrowserHostClient } from './browser-host-client'
import { createArchiveInstaller } from './server-update'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

async function main(): Promise<void> {
  const serverArguments = process.argv.slice(2)
  for (const argument of serverArguments) {
    if (argument !== '--headless' && argument !== '--tailscale') {
      throw new Error(`Unknown server argument: ${argument}`)
    }
  }
  const tailscaleOnly = serverArguments.includes('--tailscale')
  const headlessAccess: HeadlessAccessMode | undefined = tailscaleOnly
    ? 'tailscale'
    : serverArguments.includes('--headless') ? 'local' : undefined
  const port = Number(process.env.ANVIL_SERVER_PORT ?? 4780)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ANVIL_SERVER_PORT must be between 1 and 65535')
  await restoreShellPath()
  const dataDirectory = resolveAppDataDirectory(homedir(), process.env.ANVIL_PACKAGED === '1', process.env.ANVIL_DATA_DIR)
  const browserTools = process.env.ANVIL_BROWSER_HOST === '1' && process.send ? new BrowserHostClient(process) : undefined
  let runtime: ReturnType<typeof createAnvilRuntime> | undefined
  const listeners = new Set<(channel: string, payload: unknown) => void>()
  const httpRuntime: HttpRuntime = {
    invoke: (channel, input, context) => {
      if (!runtime) throw new Error('Anvil server is starting')
      return runtime.invoke(channel, input, context)
    },
    taskMedia: (token, taskId, mediaId) => runtime ? runtime.taskMedia(token, taskId, mediaId) : 'unauthorized',
    subscribeAll: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
  }
  const portForwards: HttpPortForwards = {
    verify: (forwardPort, token) => runtime?.portForwards.verify(forwardPort, token),
    has: (forwardPort) => runtime?.portForwards.has(forwardPort) ?? false,
    track: (forwardPort, ...sockets) => runtime?.portForwards.track(forwardPort, ...sockets) ?? false
  }
  let tailscalePort: number | undefined
  let build: string | undefined
  try {
    build = createHash('sha256').update(version).update(readFileSync(join(__dirname, 'public', 'index.html'))).digest('hex').slice(0, 16)
  } catch {
    build = undefined
  }
  const httpOptions = {
    version,
    build,
    rendererOrigin: process.env.ANVIL_RENDERER_ORIGIN ?? 'http://localhost:5173',
    rendererDirectory: join(__dirname, 'public'),
    portForwards,
    isReady: () => runtime !== undefined
  }
  const http = createAnvilHttpServer(httpRuntime, httpOptions)
  let tailscaleHttp: ReturnType<typeof createAnvilHttpServer> | undefined
  const tailscale = createTailscaleConnection({
    async start(origin, endpointId) {
      tailscaleHttp = createAnvilHttpServer(httpRuntime, {
        ...httpOptions,
        // Tailscale connects to this loopback listener after enforcing tailnet access.
        externalOrigin: origin,
        endpointId
      })
      const target = await tailscaleHttp.listen(0)
      tailscalePort = Number(new URL(target).port)
      return target
    },
    async stop() {
      const active = tailscaleHttp
      tailscaleHttp = undefined
      tailscalePort = undefined
      await active?.close()
    }
  })
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => {
    closing ??= (async () => {
      const deadline = setTimeout(() => process.exit(1), 8_000)
      try {
        const results = await Promise.allSettled([http.close(), runtime ? runtime.close() : tailscale.close()])
        const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason)
        if (errors.length) throw new AggregateError(errors, 'Could not stop Anvil server')
      } finally {
        clearTimeout(deadline)
      }
    })()
    return closing
  }
  const exitAfterCleanup = (code: number): void => {
    void close().then(() => process.exit(code), (error) => {
      console.error(error)
      process.exit(1)
    })
  }
  const stop = (): void => { exitAfterCleanup(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  process.on('SIGHUP', stop)
  process.on('disconnect', stop)
  if (tailscaleOnly) {
    tailscale.onStopped((message) => {
      console.error(message)
      exitAfterCleanup(1)
    })
  }
  try {
    const url = await http.listen(port)
    // Reserve the port before opening storage. A second server must never recover
    // tasks in a live server's database merely because its bind will fail later.
    runtime = createAnvilRuntime({
      dataDirectory,
      migrationsDirectory: join(__dirname, 'db', 'migrations'),
      tailscale,
      headlessAccess,
      browserTools,
      reservedPorts: () => [Number(new URL(url).port), ...(tailscalePort ? [tailscalePort] : [])],
      serverInstaller: headlessAccess && !process.send && process.env.ANVIL_PACKAGED === '1'
        ? createArchiveInstaller({ entry: process.argv[1], arguments: serverArguments, close })
        : undefined
    })
    runtime.subscribeAll((channel, payload) => {
      for (const listener of listeners) listener(channel, payload)
    })
    if (headlessAccess) {
      const status = await runtime.initializeConnections()
      if (status.tailscaleSetupUrl) console.error(`Complete Tailscale HTTPS setup: ${status.tailscaleSetupUrl}`)
      if (status.error) throw new Error(status.error)
      if (headlessAccess === 'tailscale') {
        if (!status.tailscaleUrl) throw new Error('Tailscale HTTPS did not start.')
        console.log(`Anvil Tailscale URL: ${status.tailscaleUrl}`)
        if (status.tailscaleCheck && status.tailscaleCheck.result !== 'verified') console.warn(`Tailscale endpoint check: ${status.tailscaleCheck.result}. Check Connections in Settings.`)
        console.log('Access is managed by Tailscale. No Anvil username or password is required.')
      }
    } else {
      // HTTPS setup can wait on Tailscale. Keep the desktop available while it runs.
      void runtime.initializeConnections().catch((error) => console.error('Could not initialize connection settings:', error))
    }
    console.log(`Anvil server listening at ${url}`)
    process.send?.({ type: 'anvil-server-ready', url })
  } catch (error) {
    await close()
    throw error
  }
}

void main().catch((error) => { console.error('Could not start Anvil server:', error); process.exitCode = 1 })
