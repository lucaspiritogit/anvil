import { expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import { hostname, networkInterfaces } from 'node:os'
import { EventEmitter } from 'node:events'
import { createAnvilHttpServer, isLoopbackAddress, RPC_BODY_LIMIT } from '../apps/server/src/http'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { createCredentialEncryption } from '../apps/server/src/credential-encryption'
import { encodeRpcInput } from '@anvil/protocol/rpc-codec'
import { TASK_ATTACHMENT_LIMITS, TASK_IMAGE_LIMITS } from '@anvil/protocol/types'
import { registerTestIpc } from './test-ipc'
import { onTestCleanup } from './test-cleanup'
import { pngWithDimensions } from './image-fixtures'
import { testHome } from './issue-tracker-doubles'

async function serve(runtime = registerTestIpc()) {
  const http = createAnvilHttpServer(runtime, { version: 'test', rendererOrigin: 'http://localhost:5173' })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  const rpc = (channel: string, input?: unknown) => fetch(`${url}/rpc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, input })
  })
  return { url, rpc, http }
}

test('HTTP exposes health, snapshots and validated domain handlers on loopback', async () => {
  const { url, rpc } = await serve()
  expect(await (await fetch(`${url}/health`)).json()).toEqual({ ok: true, service: 'anvil', version: 'test', build: 'test', ready: true })
  expect(await (await rpc('app:machine-name')).json()).toBe(hostname().split('.')[0])
  expect(await (await rpc('workspaces:snapshot')).json()).toMatchObject({ workspaces: expect.any(Array) })
  const invalid = await rpc('workspaces:rename', { workspaceId: '../outside', name: 'invalid' })
  expect(invalid.status).toBe(400)
  expect(await invalid.json()).toMatchObject({ error: expect.stringContaining('Invalid IPC request') })
  expect((await rpc('__proto__')).status).toBe(400)
  const path = mkdtempSync(join(testHome, 'http-project-'))
  expect(await (await rpc('projects:browse', { path })).json()).toMatchObject({ path, directories: [] })
  const project = await (await rpc('projects:add', { path })).json() as { id: string; path: string }
  expect(project.path).toBe(path)
  expect(await (await rpc('projects:reveal', project.id)).json()).toBe(path)
  expect(await (await rpc('github:open-pr-url', 'https://github.com/o/r/pull/1')).json()).toBe('https://github.com/o/r/pull/1')
  expect((await rpc('projects:add')).status).toBe(400)
  const wallpaperPath = join(path, 'wallpaper.png')
  writeFileSync(wallpaperPath, pngWithDimensions(2, 3))
  const wallpaper = await (await rpc('wallpapers:import', { path: wallpaperPath, workspaceId: 'default' })).json() as { id: string }
  expect(wallpaper).toMatchObject({ width: 2, height: 3 })
  expect(await (await rpc('wallpapers:read', wallpaper.id)).json()).toEqual(expect.stringMatching(/^data:image\/png;base64,/))
  const uploaded = await (await rpc('wallpapers:upload', encodeRpcInput('wallpapers:upload', {
    filename: 'browser.png', mimeType: 'image/png', bytes: pngWithDimensions(3, 2), workspaceId: 'default'
  }))).json() as { id: string }
  expect(uploaded).toMatchObject({ id: 'browser.png', width: 3, height: 2 })
  expect(await (await rpc('wallpapers:read', uploaded.id)).json()).toEqual(expect.stringMatching(/^data:image\/png;base64,/))
})

test('HTTP rejects foreign origins, DNS rebinding, malformed JSON and oversized bodies', async () => {
  const { url } = await serve()
  expect((await fetch(`${url}/health`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403)
  const rebindingStatus = await new Promise<number | undefined>((resolve, reject) => {
    const probe = request(`${url}/health`, { headers: { Host: 'evil.example' } }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    })
    probe.on('error', reject)
    probe.end()
  })
  expect(rebindingStatus).toBe(403)
  for (const origin of ['null', 'http://localhost:5173']) {
    const response = await fetch(`${url}/rpc`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } })
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
  }
  expect((await fetch(`${url}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status).toBe(400)
  expect((await fetch(`${url}/rpc`, { method: 'POST', body: '{}' })).status).toBe(415)
  expect((await fetch(`${url}/rpc`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{' })).status).toBe(415)
  const oversized = await fetch(`${url}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ' '.repeat(RPC_BODY_LIMIT + 1) })
  expect(oversized.status).toBe(413)
  expect(await oversized.json()).toEqual({ error: 'RPC body too large' })
  expect(isLoopbackAddress('127.0.0.1')).toBe(true)
  expect(isLoopbackAddress('::1')).toBe(true)
  for (const address of ['0.0.0.0', '192.168.1.2', undefined]) expect(isLoopbackAddress(address)).toBe(false)
})

const lanAddress = Object.values(networkInterfaces()).flat().find((address) => address?.family === 'IPv4' && !address.internal)?.address

test.skipIf(!lanAddress)('LAN mode authenticates every non-loopback route and keeps loopback compatible', async () => {
  const http = createAnvilHttpServer(registerTestIpc(), {
    version: 'test',
    rendererOrigin: 'http://localhost:5173',
    auth: { verifyPassword: async (candidate) => candidate === 'secret' }
  })
  const loopbackUrl = await http.listen(0)
  onTestCleanup(() => http.close())
  await http.rebind(true)
  const port = new URL(loopbackUrl).port
  const remoteUrl = `http://${lanAddress}:${port}`
  const credentials = `Basic ${Buffer.from('anvil:secret').toString('base64')}`

  for (const [path, init] of [
    ['/health', undefined],
    ['/events', undefined],
    ['/rpc', { method: 'OPTIONS' }],
    ['/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
    ['/missing', undefined]
  ] as const) {
    const response = await fetch(`${remoteUrl}${path}`, init)
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('Basic realm="Anvil"')
  }
  expect((await fetch(`${remoteUrl}/health`, { headers: { Authorization: 'Basic broken' } })).status).toBe(401)
  expect((await fetch(`${remoteUrl}/health`, { headers: { Authorization: `Basic ${Buffer.from('other:secret').toString('base64')}` } })).status).toBe(401)
  expect((await fetch(`${remoteUrl}/health`, { headers: { Authorization: credentials } })).status).toBe(200)
  expect((await fetch(`${loopbackUrl}/health`)).status).toBe(200)

  const rejectedHost = await new Promise<number | undefined>((resolve, reject) => {
    const probe = request(`${remoteUrl}/health`, { headers: { Authorization: credentials, Host: 'evil.example' } }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    })
    probe.on('error', reject)
    probe.end()
  })
  expect(rejectedHost).toBe(403)
  const missing = await fetch(`${remoteUrl}/missing`, { headers: { Authorization: credentials } })
  expect(missing.status).toBe(404)
  const preflight = await fetch(`${remoteUrl}/rpc`, { method: 'OPTIONS', headers: { Authorization: credentials } })
  expect(preflight.status).toBe(204)
  expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization')

  const events = await fetch(`${remoteUrl}/events`, { headers: { Authorization: credentials } })
  expect(events.status).toBe(200)
  await events.body?.cancel()
  await http.rebind(false)
  await expect(fetch(`${remoteUrl}/health`)).rejects.toThrow()
  expect((await fetch(`${loopbackUrl}/health`)).status).toBe(200)
})

test('SSE receives runtime broadcasts and disconnects cleanly', async () => {
  const runtime = registerTestIpc()
  const { url, rpc } = await serve(runtime)
  const controller = new AbortController()
  onTestCleanup(() => controller.abort())
  const response = await fetch(`${url}/events`, { signal: controller.signal })
  expect(response.headers.get('content-type')).toBe('text/event-stream')
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  expect(decoder.decode((await reader.read()).value)).toContain(': connected')
  await rpc('workspaces:create', 'HTTP workspace')
  const event = decoder.decode((await reader.read()).value)
  expect(event).toContain('"channel":"workspaces:changed"')
  expect(event).toContain('HTTP workspace')
  await reader.cancel()
})

test('aborted SSE clients are cleaned up and the server keeps broadcasting', async () => {
  const runtime = registerTestIpc()
  const { url, rpc, http } = await serve(runtime)
  const controller = new AbortController()
  const aborted = await fetch(`${url}/events`, { signal: controller.signal })
  const abortedReader = aborted.body!.getReader()
  await abortedReader.read()
  controller.abort()
  await new Promise((resolve) => setTimeout(resolve, 50))
  const response = await fetch(`${url}/events`)
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  expect(decoder.decode((await reader.read()).value)).toContain(': connected')
  await rpc('workspaces:create', 'after abort')
  const event = decoder.decode((await reader.read()).value)
  expect(event).toContain('"channel":"workspaces:changed"')
  expect(event).toContain('after abort')
  await reader.cancel()
  await expect(http.close()).resolves.toBeUndefined()
})

test('HTTP keeps exact routes, JSON errors and empty RPC results', async () => {
  const http = createAnvilHttpServer({
    invoke: (channel) => {
      if (channel === 'projects:list') throw new Error('Database unavailable')
      if (channel === 'agents:list') throw 'Non-Error rejection'
      return undefined
    },
    subscribeAll: () => () => {},
    designFile: async () => undefined, designAuthorized: () => false
  }, { version: 'test' })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  for (const path of ['/missing', '/health/', '/health?query=1']) {
    const response = await fetch(`${url}${path}`)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Not found' })
    expect(response.headers.get('cache-control')).toBe('no-store')
  }
  expect((await fetch(`${url}/health`, { method: 'HEAD' })).status).toBe(404)
  const rpc = (body: unknown) => fetch(`${url}/rpc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  expect(await (await rpc({ channel: 'workspaces:snapshot' })).json()).toBeNull()
  const failed = await rpc({ channel: 'projects:list' })
  expect(failed.status).toBe(500)
  expect(await failed.json()).toEqual({ error: 'Database unavailable' })
  const rejected = await rpc({ channel: 'agents:list' })
  expect(rejected.status).toBe(500)
  expect(await rejected.json()).toEqual({ error: 'RPC failed' })
  for (const body of [null, [], {}, { channel: 1 }, { channel: 'projects:list', extra: true }]) {
    expect((await rpc(body)).status).toBe(400)
  }
})

test('HTTP enforces the body limit for chunked requests without Content-Length', async () => {
  const { url } = await serve()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const chunk = new Uint8Array(1024 * 1024).fill(32)
      for (let size = 0; size <= RPC_BODY_LIMIT; size += chunk.byteLength) controller.enqueue(chunk)
      controller.close()
    }
  })
  const response = await fetch(`${url}/rpc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, duplex: 'half'
  } as RequestInit)
  expect(response.status).toBe(413)
  expect(await response.json()).toEqual({ error: 'RPC body too large' })
})

test('HTTP shutdown closes active event streams and unsubscribes from runtime events', async () => {
  let unsubscribed = false
  const http = createAnvilHttpServer({
    invoke: () => undefined,
    subscribeAll: () => () => { unsubscribed = true },
    designFile: async () => undefined, designAuthorized: () => false
  }, { version: 'test' })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  const response = await fetch(`${url}/events`)
  const reader = response.body!.getReader()
  await reader.read()
  const closing = http.close()
  expect((await reader.read()).done).toBe(true)
  await closing
  expect(unsubscribed).toBe(true)
})

test('HTTP decodes base64 before validation, including the complete 20 MiB image budget', async () => {
  const registry = createHandlerRegistry()
  let received: Uint8Array[] = []
  registry.handle('tasks:start', (input) => { received = input.images!.map((image) => image.bytes); return { count: received.length } })
  const events = new EventEmitter()
  const http = createAnvilHttpServer({ invoke: registry.invoke, subscribeAll: (listener) => {
    events.on('event', listener)
    return () => { events.off('event', listener) }
  }, designFile: async () => undefined, designAuthorized: () => false }, { version: 'test' })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  const bytes = new Uint8Array(TASK_IMAGE_LIMITS.perImageBytes).fill(253)
  const input = { projectId: 'project', agentId: 'codex', prompt: 'Images', images: [
    { filename: 'one.png', mimeType: 'image/png', bytes }, { filename: 'two.png', mimeType: 'image/png', bytes }
  ] }
  const body = JSON.stringify({ channel: 'tasks:start', input: encodeRpcInput('tasks:start', input) })
  expect(body.length).toBeLessThan(RPC_BODY_LIMIT)
  const response = await fetch(`${url}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  expect(await response.json()).toEqual({ count: 2 })
  expect(received.every((image) => image instanceof Uint8Array && Buffer.from(image).equals(Buffer.from(bytes)))).toBe(true)
  input.images[0].bytes = new Uint8Array([1])
  const encoded = encodeRpcInput('tasks:start', input) as { images: { bytes: string }[] }
  encoded.images[0].bytes = '!invalid!'
  const invalid = await fetch(`${url}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'tasks:start', input: encoded }) })
  expect(invalid.status).toBe(400)
})

test('HTTP decodes base64 task file attachments up to the 20 MiB budget', async () => {
  const registry = createHandlerRegistry()
  let received: Array<{ filename: string; mimeType: string; bytes: Uint8Array }> = []
  registry.handle('tasks:start', (input) => {
    received = input.attachments ?? []
    return { count: received.length }
  })
  const events = new EventEmitter()
  const http = createAnvilHttpServer({ invoke: registry.invoke, subscribeAll: (listener) => {
    events.on('event', listener)
    return () => { events.off('event', listener) }
  }, designFile: async () => undefined, designAuthorized: () => false }, { version: 'test' })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  const largeBytes = new Uint8Array(TASK_ATTACHMENT_LIMITS.perFileBytes).fill(171)
  const input = {
    projectId: 'project',
    agentId: 'codex',
    prompt: '',
    attachments: [
      { filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: svgBytes },
      { filename: 'blob.bin', mimeType: '', bytes: largeBytes },
      { filename: 'empty.txt', mimeType: 'text/plain', bytes: new Uint8Array(0) }
    ]
  }
  const body = JSON.stringify({ channel: 'tasks:start', input: encodeRpcInput('tasks:start', input) })
  expect(body.length).toBeLessThan(RPC_BODY_LIMIT)
  const response = await fetch(`${url}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  expect(await response.json()).toEqual({ count: 3 })
  expect(received[0]).toMatchObject({ filename: 'icon.svg', mimeType: 'image/svg+xml' })
  expect(Buffer.from(received[0].bytes).equals(Buffer.from(svgBytes))).toBe(true)
  expect(received[1]).toMatchObject({ filename: 'blob.bin', mimeType: 'application/octet-stream' })
  expect(Buffer.from(received[1].bytes).equals(Buffer.from(largeBytes))).toBe(true)
  expect(received[2].bytes.byteLength).toBe(0)
})

test('server credential encryption persists a private key and authenticates ciphertext', () => {
  const path = join(mkdtempSync(join(testHome, 'encryption-')), 'credentials.key')
  const encryption = createCredentialEncryption(path)
  const ciphertext = encryption.encryptString('fixture-token')
  expect(ciphertext.includes(Buffer.from('fixture-token'))).toBe(false)
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(readFileSync(path)).toHaveLength(32)
  expect(createCredentialEncryption(path).decryptString(ciphertext)).toBe('fixture-token')
  ciphertext[ciphertext.length - 1] ^= 1
  expect(() => encryption.decryptString(ciphertext)).toThrow()
})

test.skipIf(!lanAddress)('remote clients get compressed responses and cacheable hashed assets', async () => {
  const rendererDirectory = mkdtempSync(join(testHome, 'renderer-'))
  const script = `export const value = ${JSON.stringify('x'.repeat(4096))}\n`
  writeFileSync(join(rendererDirectory, 'index.html'), '<!doctype html><title>Anvil</title>')
  mkdirSync(join(rendererDirectory, 'assets'))
  writeFileSync(join(rendererDirectory, 'assets', 'index-abc123.js'), script)
  const http = createAnvilHttpServer(registerTestIpc(), {
    version: 'test',
    rendererDirectory,
    auth: { verifyPassword: async (candidate) => candidate === 'secret' }
  })
  const loopbackUrl = await http.listen(0)
  onTestCleanup(() => http.close())
  await http.rebind(true)
  const remoteUrl = `http://${lanAddress}:${new URL(loopbackUrl).port}`
  const headers = { Authorization: `Basic ${Buffer.from('anvil:secret').toString('base64')}`, 'Accept-Encoding': 'gzip' }

  const remoteAsset = await fetch(`${remoteUrl}/assets/index-abc123.js`, { headers })
  expect(remoteAsset.status).toBe(200)
  expect(remoteAsset.headers.get('content-encoding')).toBe('gzip')
  expect(remoteAsset.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
  expect(await remoteAsset.text()).toBe(script)

  const missingAsset = await fetch(`${remoteUrl}/assets/missing.js`, { headers })
  expect(missingAsset.status).toBe(404)
  expect(missingAsset.headers.get('cache-control')).toBe('no-store')

  const remoteIndex = await fetch(`${remoteUrl}/`, { headers })
  expect(remoteIndex.headers.get('cache-control')).toBe('no-store')

  const remoteRpc = await fetch(`${remoteUrl}/rpc`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'workspaces:snapshot' })
  })
  expect(remoteRpc.status).toBe(200)
  expect(remoteRpc.headers.get('content-encoding')).toBe('gzip')
  expect(await remoteRpc.json()).toMatchObject({ workspaces: expect.any(Array) })

  const events = await fetch(`${remoteUrl}/events`, { headers })
  expect(events.headers.get('content-encoding')).toBeNull()
  await events.body?.cancel()

  const loopbackAsset = await fetch(`${loopbackUrl}/assets/index-abc123.js`, { headers: { 'Accept-Encoding': 'gzip' } })
  expect(loopbackAsset.headers.get('content-encoding')).toBeNull()
  expect(loopbackAsset.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
  expect(await loopbackAsset.text()).toBe(script)
})

test('loopback proxies with an external origin, such as Tailscale Serve, still get compressed responses', async () => {
  const rendererDirectory = mkdtempSync(join(testHome, 'renderer-'))
  const script = `export const value = ${JSON.stringify('y'.repeat(4096))}\n`
  writeFileSync(join(rendererDirectory, 'index.html'), '<!doctype html><title>Anvil</title>')
  mkdirSync(join(rendererDirectory, 'assets'))
  writeFileSync(join(rendererDirectory, 'assets', 'index-def456.js'), script)
  const http = createAnvilHttpServer(registerTestIpc(), {
    version: 'test', rendererDirectory, externalOrigin: 'https://anvil.tailnet.ts.net',
    auth: { verifyPassword: async (candidate) => candidate === 'secret' }
  })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  const encoding = await new Promise<string | undefined>((resolve, reject) => {
    const probe = request(`${url}/assets/index-def456.js`, { headers: {
      Host: 'anvil.tailnet.ts.net', 'Accept-Encoding': 'gzip',
      Authorization: `Basic ${Buffer.from('anvil:secret').toString('base64')}`
    } }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.headers['content-encoding']))
    })
    probe.on('error', reject)
    probe.end()
  })
  expect(encoding).toBe('gzip')
})
