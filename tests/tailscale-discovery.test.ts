import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { TailscaleDiscoverer } from '../apps/desktop/src/main/tailscale-discovery'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

async function fakeCli(output: string, exitCode = 0): Promise<() => Promise<string>> {
  const directory = await mkdtemp(join(tmpdir(), 'anvil tailscale '))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const binary = join(directory, 'tailscale')
  await writeFile(join(directory, 'output'), output)
  await writeFile(binary, `#!/bin/sh\n[ "$*" = "status --json" ] || exit 9\ncat "$(dirname "$0")/output"\nexit ${exitCode}\n`)
  await chmod(binary, 0o755)
  return async () => binary
}

async function healthServer(listener: RequestListener): Promise<string> {
  const server = createServer(listener)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const peer = (name: string, extra: object = {}) => ({ HostName: name, DNSName: `${name}.example.ts.net.`, OS: 'linux', Online: true, ...extra })
const running = (...peers: unknown[]) => JSON.stringify({
  BackendState: 'Running', Self: { DNSName: 'this-mac.example.ts.net.' }, Peer: Object.fromEntries(peers.map((value, index) => [`key${index}`, value]))
})
const anvil: RequestListener = (_request, response) => { response.end(JSON.stringify({ ok: true, service: 'anvil', version: '1', ready: true })) }

function route(servers: Record<string, string>) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const target = servers[url.host]
    if (!target) throw new TypeError('fetch failed')
    return fetch(target + url.pathname, init)
  })
}

test('lists peers by DNS name without this computer, exit nodes or malformed names', async () => {
  const find = await fakeCli(running(
    peer('Studio', { TailscaleIPs: ['100.64.0.2', 'fd7a:115c:a1e0::2', 'evil.example', 7] }),
    peer('laptop', { Online: false }),
    peer('this-mac'),
    peer('nope', { DNSName: 'evil.example/@x.ts.net' }),
    peer('nope', { DNSName: 'evil.example.com.' }),
    peer('nope', { DNSName: 'us-nyc-wg-301.mullvad.ts.net.' }),
    peer('nope', { DNSName: 4 }),
    null
  ))
  expect(await new TailscaleDiscoverer({ find }).devices()).toEqual({ status: 'ready', devices: [
    { dnsName: 'laptop.example.ts.net', name: 'laptop', hosts: ['laptop.example.ts.net', 'laptop'], online: false },
    { dnsName: 'studio.example.ts.net', name: 'studio', hosts: ['studio.example.ts.net', 'studio', '100.64.0.2', '[fd7a:115c:a1e0::2]'], online: true }
  ] })
})

test('finds Anvil and rejects other, malformed, redirecting and slow servers', async () => {
  let redirected = false
  const headers: unknown[] = []
  const servers = {
    'found.example.ts.net': await healthServer((request, response) => { headers.push(request.headers); anvil(request, response) }),
    'moved.example.ts.net': await healthServer((_request, response) => { response.writeHead(404).end() }),
    'moved.example.ts.net:8443': await healthServer(anvil),
    'other.example.ts.net': await healthServer((_request, response) => { response.end(JSON.stringify({ ok: true, service: 'other' })) }),
    'broken.example.ts.net': await healthServer((_request, response) => { response.end('{"service":"anvil"') }),
    'null.example.ts.net': await healthServer((_request, response) => { response.end('null') }),
    'huge.example.ts.net': await healthServer((_request, response) => { response.end(JSON.stringify({ ok: true, service: 'anvil', padding: 'x'.repeat(100_000) })) }),
    'redirect.example.ts.net': await healthServer((request, response) => {
      if (request.url === '/health') response.writeHead(302, { location: '/elsewhere' }).end()
      else { redirected = true; anvil(request, response) }
    }),
    'slow.example.ts.net': await healthServer(() => {}),
    'stalled.example.ts.net': await healthServer((_request, response) => { response.write('{') })
  }
  const names = [...new Set(Object.keys(servers).map((host) => host.split('.')[0])), 'closed']
  const request = route(servers)
  const discoverer = new TailscaleDiscoverer({ find: await fakeCli(running(...names.map((name) => peer(name)), peer('offline', { Online: false }))), request, timeoutMs: 1_000 })
  await discoverer.devices()
  const results = Object.fromEntries(await Promise.all([...names, 'offline', 'unlisted'].map(async (name) => [name, await discoverer.probe(`${name}.example.ts.net`)])))
  expect(results).toEqual({
    ...Object.fromEntries([...names, 'offline', 'unlisted'].map((name) => [name, null])),
    found: 'https://found.example.ts.net',
    moved: 'https://moved.example.ts.net:8443'
  })
  expect(redirected).toBe(false)
  expect(headers).toHaveLength(1)
  expect(headers[0]).not.toHaveProperty('cookie')
  expect(headers[0]).not.toHaveProperty('authorization')
  const urls = request.mock.calls.map(([url]) => String(url))
  expect(urls.filter((url) => /offline|unlisted/.test(url))).toEqual([])
  expect(urls.filter((url) => url.includes('closed'))).toEqual(['https://closed.example.ts.net/health'])
})

test('reports why Tailscale is unavailable', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const status = async (output: string, exitCode = 0) => (await new TailscaleDiscoverer({ find: await fakeCli(output, exitCode) }).devices()).status
  expect(await new TailscaleDiscoverer({ find: async () => undefined }).devices()).toEqual({ status: 'missing' })
  expect(await status('{"BackendState":"Stopped"}')).toBe('stopped')
  expect(await status('{"BackendState":"NeedsLogin"}')).toBe('signed-out')
  expect(await status('{"BackendState":"NeedsMachineAuth"}')).toBe('unapproved')
  expect(await status('{"BackendState":"Starting"}')).toBe('unavailable')
  expect(await status('null')).toBe('unavailable')
  expect(await status('The Tailscale GUI failed to start: not running')).toBe('unavailable')
  expect(await status('failed to connect to local tailscaled', 1)).toBe('unavailable')
})
