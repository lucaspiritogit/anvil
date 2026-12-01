import { expect, test } from 'vitest'
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import type { Design, DesignChanged } from '@anvil/protocol/design'
import { createAnvilHttpServer } from '../apps/server/src/http'
import { registerTestIpc } from './test-ipc'
import { onTestCleanup } from './test-cleanup'
import { testHome } from './issue-tracker-doubles'

const designsDirectory = join(testHome, '.anvil-composer', 'workspaces', 'Default', 'designs')

async function serve(requireAuthentication = false) {
  const runtime = registerTestIpc()
  const http = createAnvilHttpServer(runtime, {
    version: 'test', requireAuthentication, auth: { verifyPassword: async () => false }
  })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  const invoke = async <T>(channel: string, input?: unknown): Promise<T> => runtime.invoke(channel, input) as Promise<T>
  return { url, runtime, invoke }
}

function rawStatus(url: string, path: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const probe = request(url, { path }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    })
    probe.on('error', reject)
    probe.end()
  })
}

test('creating a design writes its starter files and deleting it removes the directory', async () => {
  const { invoke } = await serve()
  const design = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Landing' })
  const directory = join(designsDirectory, design.id)
  expect(JSON.parse(readFileSync(join(directory, 'canvas.json'), 'utf8'))).toEqual({
    frames: [{ file: 'index.html', width: 1280, height: 800, x: 0, y: 0 }]
  })
  expect(readFileSync(join(directory, 'index.html'), 'utf8')).toContain('<html')
  expect(await invoke<Design[]>('designs:list', 'default')).toEqual([design])
  expect(await invoke<Design>('designs:rename', { workspaceId: 'default', designId: design.id, name: 'Pricing' }))
    .toMatchObject({ id: design.id, name: 'Pricing' })
  await invoke('designs:delete', { workspaceId: 'default', designId: design.id })
  expect(existsSync(directory)).toBe(false)
  expect(await invoke<Design[]>('designs:list', 'default')).toEqual([])
  await expect(invoke('designs:delete', { workspaceId: 'default', designId: design.id })).rejects.toThrow('Design not found')
})

test('design files are served only with that design token and only from its directory', async () => {
  const { url, invoke } = await serve(true)
  const first = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'First' })
  const second = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Second' })
  const token = await invoke<string>('designs:open', { workspaceId: 'default', designId: first.id })
  expect(await invoke<string>('designs:open', { workspaceId: 'default', designId: first.id })).toBe(token)
  writeFileSync(join(designsDirectory, 'secret.txt'), 'secret')
  symlinkSync(join(designsDirectory, 'secret.txt'), join(designsDirectory, first.id, 'link.txt'))

  expect((await fetch(`${url}/health`)).status).toBe(401)
  const response = await fetch(`${url}/design-files/${token}/${first.id}/index.html`)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
  const policy = response.headers.get('content-security-policy') ?? ''
  expect(policy).toContain("default-src 'none'")
  expect(policy).toContain(`connect-src ${url}/design-files/${token}/${first.id}/;`)
  expect(policy).toContain('sandbox allow-scripts')
  expect(await response.text()).toContain('<h1>')

  for (const path of [
    `/design-files/${token}/${second.id}/index.html`,
    `/design-files/wrong/${first.id}/index.html`,
    `/design-files/${token}/${first.id}/missing.html`,
    `/design-files/${token}/${first.id}/link.txt`,
    `/design-files/${token}/${first.id}/..%2fsecret.txt`,
    `/design-files/${token}/${first.id}/..%5csecret.txt`,
    `/design-files/${token}/${first.id}/%2e%2e/secret.txt`,
    `/design-files/${token}/${first.id}/../secret.txt`,
    `/design-files/${token}/${first.id}/`,
    `/design-files/${token}/${first.id}/index.html?x=1`
  ]) expect(await rawStatus(url, path), path).toBe(404)

  await invoke('designs:delete', { workspaceId: 'default', designId: first.id })
  expect((await fetch(`${url}/design-files/${token}/${first.id}/canvas.json`)).status).toBe(404)
})

test('saving a file in an opened design broadcasts design:changed', async () => {
  const { runtime, invoke } = await serve()
  const design = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Watched' })
  await invoke('designs:open', { workspaceId: 'default', designId: design.id })
  const changed = new Promise<DesignChanged>((resolve) => {
    const off = runtime.subscribe('design:changed', (payload) => { off(); resolve(payload as DesignChanged) })
  })
  await new Promise((resolve) => setTimeout(resolve, 100))
  writeFileSync(join(designsDirectory, design.id, 'index.html'), '<h1>Saved by hand</h1>')
  expect(await changed).toEqual({ designId: design.id, paths: expect.arrayContaining(['index.html']) })
})
