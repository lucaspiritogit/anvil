import { test, expect } from 'vitest'
import { join } from 'node:path'
import { machineId, machinePath, RendererProtocol, rewriteDesignPolicy, staticFilePath } from '../apps/desktop/src/main/renderer-protocol'

test('static files stay inside the renderer directory', () => {
  const root = join('/tmp', 'renderer')
  expect(staticFilePath(root, '/')).toBe(join(root, 'index.html'))
  expect(staticFilePath(root, '/assets/app.js')).toBe(join(root, 'assets', 'app.js'))
  expect(staticFilePath(root, '/assets/..%2F..%2Fsecret')).toBeUndefined()
  expect(staticFilePath(root, '/package.json')).toBeUndefined()
})

test('machine paths need a known sixteen character id', () => {
  const id = machineId('https://builder.example')
  expect(id).toMatch(/^[a-f0-9]{16}$/)
  expect(machinePath(`/machines/${id}/rpc`)).toEqual({ id, path: '/rpc' })
  expect(machinePath('/machines/zz/rpc')).toBeUndefined()
})

test('design policies point at the proxied origin', () => {
  expect(rewriteDesignPolicy("frame-src http://127.0.0.1:4780/design-files/t/d/", 'http://127.0.0.1:4780'))
    .toBe('frame-src anvil://app/design-files/t/d/')
})

test('the protocol routes home and machine requests to their servers', async () => {
  const calls: string[] = []
  const remote = 'https://builder.example'
  const protocol = new RendererProtocol({
    rendererDirectory: '/tmp/renderer',
    fetch: async (input) => { calls.push(input); return new Response('{}', { status: 200 }) },
    machineUrl: (id) => id === machineId(remote) ? remote : undefined
  })
  expect((await protocol.handle(new Request('anvil://app/rpc', { method: 'POST', body: '{}' }))).status).toBe(503)
  protocol.setServer('http://127.0.0.1:4780')
  await protocol.handle(new Request('anvil://app/health'))
  await protocol.handle(new Request(`anvil://app/machines/${machineId(remote)}/events`))
  expect((await protocol.handle(new Request('anvil://app/machines/0000000000000000/rpc'))).status).toBe(404)
  expect((await protocol.handle(new Request(`anvil://app/machines/${machineId(remote)}/assets/app.js`))).status).toBe(404)
  protocol.setServer('https://other.example')
  await protocol.handle(new Request('anvil://app/health'))
  expect(calls).toEqual(['http://127.0.0.1:4780/health', `${remote}/events`, 'https://other.example/health'])
})
