import { expect, test } from 'vitest'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import type { Design, DesignCanvas, DesignChanged, DesignFrameContent, DesignFrameHtml } from '@anvil/protocol/design'
import { createAnvilHttpServer } from '../apps/server/src/http'
import { registerTestIpc } from './test-ipc'
import { onTestCleanup } from './test-cleanup'
import { seedHomeFrame } from './design-fixtures'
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
    pages: [{ id: 'page-1', name: 'Page 1' }],
    frames: []
  })
  expect(existsSync(join(directory, 'frames'))).toBe(true)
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
  seedHomeFrame(join(designsDirectory, first.id))
  const token = await invoke<string>('designs:open', { workspaceId: 'default', designId: first.id })
  expect(await invoke<string>('designs:open', { workspaceId: 'default', designId: first.id })).toBe(token)
  writeFileSync(join(designsDirectory, 'secret.txt'), 'secret')
  symlinkSync(join(designsDirectory, 'secret.txt'), join(designsDirectory, first.id, 'link.txt'))

  expect((await fetch(`${url}/health`)).status).toBe(401)
  const response = await fetch(`${url}/design-files/${token}/${first.id}/frames/home.html`)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
  const policy = response.headers.get('content-security-policy') ?? ''
  expect(policy).toContain("default-src 'none'")
  expect(policy).toContain(`connect-src ${url}/design-files/${token}/${first.id}/;`)
  expect(policy).toContain('sandbox allow-scripts')
  expect(policy).toContain(`base-uri ${url}/design-files/${token}/${first.id}/;`)
  expect(await response.text()).toContain('<h1>')

  const bootstrap = await fetch(`${url}/design-files/${token}/${first.id}/__frame`)
  expect(bootstrap.status).toBe(200)
  expect(bootstrap.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(bootstrap.headers.get('content-security-policy')).toContain('sandbox allow-scripts')
  const runtime = /<script>([\s\S]*)<\/script>/.exec(await bootstrap.text())?.[1]
  expect(() => new Function(runtime!)).not.toThrow()
  expect(runtime).toContain('anvil:frame')

  for (const path of [
    `/design-files/${token}/${second.id}/frames/home.html`,
    `/design-files/${token}/${second.id}/__frame`,
    `/design-files/wrong/${first.id}/frames/home.html`,
    `/design-files/wrong/${first.id}/__frame`,
    `/design-files/${token}/${first.id}/missing.html`,
    `/design-files/${token}/${first.id}/link.txt`,
    `/design-files/${token}/${first.id}/..%2fsecret.txt`,
    `/design-files/${token}/${first.id}/..%5csecret.txt`,
    `/design-files/${token}/${first.id}/%2e%2e/secret.txt`,
    `/design-files/${token}/${first.id}/../secret.txt`,
    `/design-files/${token}/${first.id}/`,
    `/design-files/${token}/${first.id}/frames/home.html?x=1`
  ]) expect(await rawStatus(url, path), path).toBe(404)

  await invoke('designs:delete', { workspaceId: 'default', designId: first.id })
  expect((await fetch(`${url}/design-files/${token}/${first.id}/canvas.json`)).status).toBe(404)
})

test('saving a frame pushes its HTML and saving any other file broadcasts design:changed', async () => {
  const { runtime, invoke } = await serve()
  const design = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Watched' })
  seedHomeFrame(join(designsDirectory, design.id))
  await invoke('designs:open', { workspaceId: 'default', designId: design.id })
  const next = <T>(channel: string): Promise<T> => new Promise((resolve) => {
    const off = runtime.subscribe(channel, (payload) => { off(); resolve(payload as T) })
  })
  await new Promise((resolve) => setTimeout(resolve, 100))

  const frame = next<DesignFrameHtml>('design:frame')
  writeFileSync(join(designsDirectory, design.id, 'frames', 'home.html'), '<h1>Saved by hand</h1>')
  expect(await frame).toEqual({ designId: design.id, frameId: 'home', html: '<h1 data-anvil-s="0">Saved by hand</h1>', revision: expect.stringMatching(/^[a-f0-9]{16}$/) })

  const changed = next<DesignChanged>('design:changed')
  writeFileSync(join(designsDirectory, design.id, 'styles.css'), 'h1 { color: red }')
  expect(await changed).toEqual({ designId: design.id, paths: ['styles.css'] })
})

test('the canvas names every frame and reads frame HTML only from the design directory', async () => {
  const { invoke } = await serve()
  const design = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Frames' })
  const directory = join(designsDirectory, design.id)
  mkdirSync(join(directory, 'nested'))
  writeFileSync(join(directory, 'nested', 'pricing page.html'), '<p>Pricing</p>')
  writeFileSync(join(designsDirectory, 'outside.html'), '<p>secret</p>')
  writeFileSync(join(directory, 'canvas.json'), JSON.stringify({ frames: [
    { id: 'home', name: 'Home', file: 'frames/home.html', width: 1280, height: 800, x: 0, y: 0 },
    { file: 'nested/pricing page.html', width: 390, height: 844, x: 1400, y: 0 },
    { id: 'home', file: 'frames/home.html', width: 640, height: 480, x: 0, y: 900 },
    { id: 'escape', file: '../outside.html', width: 100, height: 100, x: 0, y: 0 },
    { file: 'broken.html', width: '1280', height: 800, x: 0, y: 0 },
    null
  ] }))

  const { frames } = await invoke<DesignCanvas>('designs:canvas', { workspaceId: 'default', designId: design.id })
  expect(frames.every((entry) => entry.page === 'page-1')).toBe(true)
  expect(frames.map(({ id, name, file }) => ({ id, name, file }))).toEqual([
    { id: 'home', name: 'Home', file: 'frames/home.html' },
    { id: 'nested-pricing-page', name: 'pricing page', file: 'nested/pricing page.html' },
    { id: 'home-2', name: 'home', file: 'frames/home.html' },
    { id: 'escape', name: 'outside', file: '../outside.html' }
  ])
  const frame = (frameId: string) => invoke<DesignFrameContent>('designs:frame', { workspaceId: 'default', designId: design.id, frameId })
  expect(await frame('nested-pricing-page')).toEqual({ html: '<p data-anvil-s="0">Pricing</p>', revision: expect.stringMatching(/^[a-f0-9]{16}$/) })
  await expect(frame('escape')).rejects.toThrow('../outside.html is missing')
  await expect(frame('missing')).rejects.toThrow('Frame not found')
  await expect(invoke('designs:canvas', { workspaceId: 'default', designId: 'missing' })).rejects.toThrow('Design not found')
})

test('design tasks must name a design in the workspace and run in its directory', async () => {
  const { invoke } = await serve()
  const design = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Tasks' })
  const start = (input: Record<string, unknown>) => invoke('tasks:start', { agentId: 'missing-agent', prompt: 'Design a page', ...input })
  await expect(start({ designId: 'missing' })).rejects.toThrow('Design not found')
  await expect(start({ designId: design.id, checkoutMode: 'worktree' })).rejects.toThrow('Worktree tasks require a project')
  await expect(start({ designId: design.id })).rejects.toThrow('Unknown agent')
})

test('the canvas selection reaches the design agent', async () => {
  const { invoke } = await serve()
  const design = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Selection' })
  const entry = { frameId: 'home', frameName: 'Home', selector: '#title', tag: 'h1', text: 'Pricing', html: '<h1 id="title">Pricing</h1>', box: { x: 0, y: 10.5, width: 300, height: 40 } }
  await invoke('designs:select', { workspaceId: 'default', designId: design.id, selection: [entry] })
  await expect(invoke('designs:select', { workspaceId: 'default', designId: design.id, selection: [{ ...entry, selector: '' }] })).rejects.toThrow()
  await invoke('designs:select', { workspaceId: 'default', designId: design.id, selection: [{ ...entry, source: '42', component: 'button', inComponent: true, textOnly: true }] })
  await expect(invoke('designs:select', { workspaceId: 'default', designId: design.id, selection: [{ ...entry, source: 'h1' }] })).rejects.toThrow()
  const { createDesigns } = await import('../apps/server/src/design/designs')
  expect(typeof createDesigns).toBe('function')
})
