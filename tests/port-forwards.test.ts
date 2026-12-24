import { connect, createServer, type Server } from 'node:net'
import { request } from 'node:http'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createAnvilHttpServer } from '../apps/server/src/http'
import { MAX_PORT_FORWARDS, PortForwardManager } from '../apps/server/src/port-forwards'
import { PortTunnels } from '../apps/desktop/src/main/port-tunnels'
import { portToolArguments, portToolResult, previewToolArguments } from '../apps/server/src/port-tools/server'

async function echoServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((socket) => socket.pipe(socket))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Echo server did not bind')
  return { server, port: address.port }
}

function manager(options: Partial<ConstructorParameters<typeof PortForwardManager>[0]> = {}) {
  const broadcast = vi.fn()
  const ports = new PortForwardManager({ broadcast, probe: async (_port, host) => host === '127.0.0.1', ...options })
  onTestFinished(() => ports.close())
  return { ports, broadcast }
}

test('validates, reserves and caps forwarded ports', async () => {
  const { ports } = manager({ reservedPorts: () => [4780] })
  for (const port of [0, 70_000, 1.5]) await expect(ports.expose(port, { createdBy: 'user' })).rejects.toThrow('between 1 and 65535')
  await expect(ports.expose(4780, { createdBy: 'user' })).rejects.toThrow('belongs to Anvil')
  for (let index = 0; index < MAX_PORT_FORWARDS; index++) await ports.expose(10_000 + index, { createdBy: 'agent' })
  await expect(ports.expose(20_000, { createdBy: 'agent' })).rejects.toThrow(`at most ${MAX_PORT_FORWARDS}`)
})

test('refuses a port with no listener', async () => {
  const { ports } = manager({ probe: async () => false })
  await expect(ports.expose(5173, { createdBy: 'user' })).rejects.toThrow('Nothing is listening on port 5173 on the server.')
  expect(ports.list()).toEqual([])
})

test('exposes idempotently, verifies tokens and revokes on stop', async () => {
  const { ports, broadcast } = manager()
  const first = await ports.expose(5173, { createdBy: 'agent', taskId: 'task-a', label: 'Vite' })
  const second = await ports.expose(5173, { createdBy: 'user' })
  expect(second.token).toBe(first.token)
  expect(first.token).toMatch(/^[a-f0-9]{64}$/)
  expect(ports.list()).toEqual([{ port: 5173, createdBy: 'agent', taskId: 'task-a', label: 'Vite' }])
  expect(JSON.stringify(broadcast.mock.calls)).not.toContain(first.token)
  expect(ports.verify(5173, first.token)).toBe('127.0.0.1')
  expect(ports.verify(5173, 'a'.repeat(64))).toBeUndefined()
  expect(ports.verify(3000, first.token)).toBeUndefined()
  await ports.stop(5173)
  expect(ports.verify(5173, first.token)).toBeUndefined()
  expect(broadcast).toHaveBeenLastCalledWith('ports:changed', [])
  await ports.expose(3000, { createdBy: 'agent', taskId: 'task-b' })
  await ports.expose(3001, { createdBy: 'agent', taskId: 'task-c' })
  await ports.stopTask('task-b')
  expect(ports.list().map((forward) => forward.port)).toEqual([3001])
})

test('publishes a private Tailscale URL only when the user asks and keeps the tunnel when publishing fails', async () => {
  const stopped = new Map<number, () => void>()
  const exposePort = vi.fn(async (port: number, _host?: string, onStopped?: (message: string) => void) => {
    if (port === 3000) throw new Error('Tailscale port 3000 is already serving another application.')
    stopped.set(port, () => onStopped?.('stopped'))
    return `https://box.tail1.ts.net:${port}`
  })
  const unexposePort = vi.fn(async () => {})
  const { ports } = manager({ tailscale: { status: () => ({ tailscaleHttps: true, tailscaleUrl: 'https://box.tail1.ts.net' }), exposePort, unexposePort } })
  expect((await ports.expose(5173, { createdBy: 'agent' })).privateUrl).toBeUndefined()
  expect((await ports.expose(5173, { createdBy: 'browser', publish: true })).privateUrl).toBeUndefined()
  expect((await ports.expose(5173, { createdBy: 'user' })).privateUrl).toBeUndefined()
  expect(exposePort).not.toHaveBeenCalled()
  expect(await ports.expose(5173, { createdBy: 'user', publish: true })).toMatchObject({ privateUrl: 'https://box.tail1.ts.net:5173' })
  expect(exposePort).toHaveBeenCalledWith(5173, '127.0.0.1', expect.any(Function))
  stopped.get(5173)?.()
  expect(ports.list()[0]).toMatchObject({ port: 5173, privateUrlError: 'Tailscale stopped serving this port.' })
  expect(ports.list()[0].privateUrl).toBeUndefined()
  expect(await ports.expose(5173, { createdBy: 'user', publish: true })).toMatchObject({ privateUrl: 'https://box.tail1.ts.net:5173' })
  const failed = await ports.expose(3000, { createdBy: 'user', publish: true })
  expect(failed.privateUrl).toBeUndefined()
  expect(failed.privateUrlError).toContain('already serving')
  expect(ports.verify(3000, failed.token)).toBe('127.0.0.1')
  await ports.stop(5173)
  expect(unexposePort).toHaveBeenCalledWith(5173)
})

test('stops serving a port that was removed while its private URL was being published', async () => {
  let release: (url: string) => void = () => {}
  const exposePort = vi.fn(() => new Promise<string>((resolve) => { release = resolve }))
  const unexposePort = vi.fn(async () => {})
  const { ports } = manager({ tailscale: { status: () => ({ tailscaleHttps: true }), exposePort, unexposePort } })
  await ports.expose(5173, { createdBy: 'user' })
  const publishing = ports.expose(5173, { createdBy: 'user', publish: true })
  await vi.waitFor(() => expect(exposePort).toHaveBeenCalled())
  await ports.stop(5173)
  unexposePort.mockClear()
  release('https://box.tail1.ts.net:5173')
  await expect(publishing).rejects.toThrow('stopped forwarding')
  expect(unexposePort).toHaveBeenCalledWith(5173)
  expect(ports.list()).toEqual([])
})

test('parses and describes the port tools', () => {
  expect(portToolArguments({ port: 5173, label: ' Vite ' })).toEqual({ port: 5173, label: 'Vite' })
  expect(() => portToolArguments({ port: 0 })).toThrow('port must be')
  expect(() => portToolArguments({ port: 80, extra: true })).toThrow('Unsupported argument')
  expect(previewToolArguments({ command: ' npx vite ', port: 5173 })).toEqual({ command: 'npx vite', port: 5173 })
  expect(() => previewToolArguments({ command: ' ', port: 5173 })).toThrow('command must be')
  expect(() => previewToolArguments({ command: 'npx vite', port: 5173, cwd: '/' })).toThrow('Unsupported argument')
  expect(portToolResult({ port: 5173, createdBy: 'agent' }).note).toContain('use start_preview')
  expect(portToolResult({ port: 5173, createdBy: 'agent', preview: true }).note).toContain('after your turn ends')
  expect(portToolResult({ port: 5173, createdBy: 'agent', privateUrl: 'https://box.tail1.ts.net:5173' })).toMatchObject({
    localUrl: 'http://localhost:5173', privateUrl: 'https://box.tail1.ts.net:5173', note: expect.stringContaining('box.tail1.ts.net')
  })
})

async function anvilServer(ports: PortForwardManager): Promise<string> {
  const http = createAnvilHttpServer({
    invoke: () => null,
    subscribeAll: () => () => {},

  }, { version: 'test', portForwards: ports })
  onTestFinished(() => http.close())
  return http.listen(0)
}

function upgradeStatus(url: string, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const outgoing = request(`${url}${path}`, { headers: { Connection: 'Upgrade', Upgrade: 'anvil-tcp', ...headers } })
    outgoing.once('upgrade', (_response, socket) => {
      socket.destroy()
      resolve(101)
    })
    outgoing.once('response', (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    outgoing.once('error', reject)
    outgoing.end()
  })
}

test('accepts only authorized tunnel upgrades from non-browser clients', async () => {
  const echo = await echoServer()
  const { ports } = manager({ probe: undefined })
  const url = await anvilServer(ports)
  const grant = await ports.expose(echo.port, { createdBy: 'user' })
  const path = `/port-forward/${echo.port}`
  expect(await upgradeStatus(url, path, { Authorization: `Bearer ${grant.token}` })).toBe(101)
  expect(await upgradeStatus(url, path, { Authorization: `Bearer ${'0'.repeat(64)}` })).toBe(401)
  expect(await upgradeStatus(url, '/port-forward/1', { Authorization: `Bearer ${grant.token}` })).toBe(404)
  expect(await upgradeStatus(url, path, { Authorization: `Bearer ${grant.token}`, Host: 'evil.test' })).toBe(403)
  expect(await upgradeStatus(url, path, { Authorization: `Bearer ${grant.token}`, Origin: url })).toBe(403)
  await expect(upgradeStatus(url, `${path}?x=1`, { Authorization: `Bearer ${grant.token}` })).rejects.toThrow()
})

test('tunnels bytes from a desktop localhost port to the server loopback port', async () => {
  const echo = await echoServer()
  const { ports } = manager({ probe: undefined })
  const url = await anvilServer(ports)
  const grant = await ports.expose(echo.port, { createdBy: 'browser' })
  const tunnels = new PortTunnels()
  onTestFinished(() => tunnels.closeAll())
  expect(await tunnels.forward(echo.port, grant.token)).toBe(echo.port)
  tunnels.setServer(url)
  const localPort = await tunnels.forward(echo.port, grant.token)
  expect(localPort).not.toBe(echo.port)
  expect(await tunnels.forward(echo.port, grant.token)).toBe(localPort)
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(localPort, '127.0.0.1', () => socket.write('ping'))
    socket.once('data', (data) => {
      resolve(data.toString())
      socket.destroy()
    })
    socket.once('error', reject)
  })
  expect(reply).toBe('ping')
  await ports.stop(echo.port)
  tunnels.retain([])
  expect(tunnels.localPort(echo.port)).toBeUndefined()
})
