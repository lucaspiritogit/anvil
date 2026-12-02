import { expect, test } from 'vitest'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import type { Design, DesignCanvas, DesignLibrary } from '@anvil/protocol/design'
import { createAnvilHttpServer } from '../apps/server/src/http'
import { dtcgToTokens, tokensToDtcg } from '../apps/server/src/design/dtcg'
import { registerTestIpc } from './test-ipc'
import { onTestCleanup } from './test-cleanup'
import { testHome } from './issue-tracker-doubles'

const designsDirectory = join(testHome, '.anvil-composer', 'workspaces', 'Default', 'designs')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const CANVAS: DesignCanvas = {
  pages: [{ id: 'page-1', name: 'Marketing' }, { id: 'page-2', name: 'App' }],
  frames: [
    { id: 'home', name: 'Home', page: 'page-1', file: 'frames/home.html', width: 1280, height: 900, x: 40, y: -120 },
    { id: 'logo', name: 'Reference · logo', page: 'page-1', file: 'frames/logo.html', width: 320, height: 200, x: 1400, y: 0, locked: true },
    { id: 'settings', name: 'Settings', page: 'page-2', file: 'frames/app/settings.html', width: 390, height: 844, x: 12.5, y: 300 }
  ]
}
const TOKENS = {
  tokens: {
    'color-primary': { type: 'color', value: '#3b5bdb', description: 'Brand' },
    'color-accent': { type: 'color', value: '{color-primary}' },
    'space-4': { type: 'spacing', value: '16px' },
    'font-body': { type: 'font', value: 'Inter, sans-serif' }
  },
  themes: { dark: { 'color-primary': '#91a7ff' } }
}

async function serve() {
  const runtime = registerTestIpc()
  const http = createAnvilHttpServer(runtime, { version: 'test', auth: { verifyPassword: async () => false } })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())
  const invoke = async <T>(channel: string, input?: unknown): Promise<T> => runtime.invoke(channel, input) as Promise<T>
  return { url, invoke }
}

async function seededDesign(invoke: <T>(channel: string, input?: unknown) => Promise<T>): Promise<Design> {
  const design = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Landing' })
  const directory = join(designsDirectory, design.id)
  mkdirSync(join(directory, 'frames', 'app'), { recursive: true })
  mkdirSync(join(directory, 'components'), { recursive: true })
  mkdirSync(join(directory, 'references'), { recursive: true })
  writeFileSync(join(directory, 'canvas.json'), `${JSON.stringify(CANVAS, null, 2)}\n`)
  writeFileSync(join(directory, 'frames', 'home.html'), '<!doctype html><html><body><h1 style="color:var(--color-primary)">Home</h1><anvil-use component="card"></anvil-use></body></html>\n')
  writeFileSync(join(directory, 'frames', 'logo.html'), '<!doctype html><html><body><img src="../references/logo.png" alt=""></body></html>\n')
  writeFileSync(join(directory, 'frames', 'app', 'settings.html'), '<!doctype html><html><body><p>Settings</p></body></html>\n')
  writeFileSync(join(directory, 'components', 'card.html'), '<!-- A card -->\n<div class="card"><slot name="title">Title</slot></div>\n')
  writeFileSync(join(directory, 'references', 'logo.png'), PNG)
  writeFileSync(join(directory, 'tokens.json'), `${JSON.stringify(TOKENS, null, 2)}\n`)
  writeFileSync(join(directory, '.DS_Store'), 'junk')
  return design
}

async function download(url: string, designId: string): Promise<{ bytes: Uint8Array; disposition: string | null }> {
  const response = await fetch(`${url}/design-export/default/${designId}`)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/zip')
  return { bytes: new Uint8Array(await response.arrayBuffer()), disposition: response.headers.get('content-disposition') }
}

async function upload(url: string, bytes: Uint8Array, name?: string): Promise<Response> {
  return fetch(`${url}/design-import/default`, {
    method: 'POST', headers: { 'Content-Type': 'application/zip', ...(name ? { 'X-Design-Name': encodeURIComponent(name) } : {}) }, body: new Uint8Array(bytes).buffer
  })
}

const manifest = (overrides: Record<string, unknown> = {}): Uint8Array =>
  strToU8(JSON.stringify({ format: 'anvil-design', version: 1, name: 'Crafted', exportedAt: '2026-01-01T00:00:00.000Z', anvilVersion: 'test', ...overrides }))

function craftedBundle(extra: Zippable = {}, overrides: Record<string, unknown> = {}): Uint8Array {
  return zipSync({
    'manifest.json': manifest(overrides),
    'canvas.json': strToU8(JSON.stringify({ pages: [{ id: 'page-1', name: 'Page 1' }], frames: [{ id: 'a', name: 'A', page: 'page-1', file: 'frames/a.html', width: 100, height: 100, x: 0, y: 0 }] })),
    'frames/a.html': strToU8('<p>A</p>'),
    ...extra
  })
}

test('a design exports to a standard zip and imports back with pages, frames, tokens, components and references', async () => {
  const { url, invoke } = await serve()
  const source = await seededDesign(invoke)
  const { bytes, disposition } = await download(url, source.id)
  expect(disposition).toContain('filename="Landing.anvil-design"')

  const archive = unzipSync(bytes)
  expect(Object.keys(archive).sort()).toEqual([
    'canvas.json', 'components/card.html', 'frames/app/settings.html', 'frames/home.html', 'frames/logo.html',
    'index.html', 'manifest.json', 'references/logo.png', 'tokens.dtcg.json', 'tokens.json'
  ])
  expect(JSON.parse(strFromU8(archive['manifest.json']))).toMatchObject({ format: 'anvil-design', version: 1, name: 'Landing' })
  expect(JSON.parse(strFromU8(archive['canvas.json']))).toEqual(CANVAS)
  expect(JSON.parse(strFromU8(archive['tokens.dtcg.json']))).toMatchObject({
    'color-primary': { $type: 'color', $value: '#3b5bdb', $description: 'Brand' },
    'color-accent': { $type: 'color', $value: '{color-primary}' },
    'space-4': { $type: 'dimension', $value: '16px' },
    'font-body': { $type: 'fontFamily', $value: 'Inter, sans-serif' },
    themes: { dark: { 'color-primary': { $type: 'color', $value: '#91a7ff' } } }
  })
  expect(strFromU8(archive['index.html'])).toContain('<a href="frames/app/settings.html">Settings</a>')
  expect(Buffer.from(archive['references/logo.png']).equals(PNG)).toBe(true)

  const response = await upload(url, bytes)
  expect(response.status).toBe(200)
  const imported = await response.json() as Design
  expect(imported.id).not.toBe(source.id)
  expect(imported.name).toBe('Landing (imported)')
  expect(await invoke<DesignCanvas>('designs:canvas', { workspaceId: 'default', designId: imported.id })).toEqual(CANVAS)
  const before = await invoke<DesignLibrary>('designs:library', { workspaceId: 'default', designId: source.id })
  const after = await invoke<DesignLibrary>('designs:library', { workspaceId: 'default', designId: imported.id })
  expect(after).toEqual(before)
  expect(after.tokens).toEqual(TOKENS)
  expect(after.components.map((component) => component.name)).toEqual(['card'])
  const directory = join(designsDirectory, imported.id)
  expect(readFileSync(join(directory, 'references', 'logo.png')).equals(PNG)).toBe(true)
  expect(readFileSync(join(directory, 'frames', 'app', 'settings.html'), 'utf8')).toContain('<p>Settings</p>')
  expect(existsSync(join(directory, 'manifest.json'))).toBe(false)
  expect(existsSync(join(directory, 'index.html'))).toBe(false)

  const again = await (await upload(url, bytes)).json() as Design
  expect(again.name).toBe('Landing (imported 2)')
  const named = await (await upload(url, bytes, 'Client copy')).json() as Design
  expect(named.name).toBe('Client copy')
})

test('a bundle with only DTCG tokens imports them as Anvil tokens', async () => {
  const { url, invoke } = await serve()
  const source = await seededDesign(invoke)
  const archive = unzipSync((await download(url, source.id)).bytes)
  delete archive['tokens.json']
  const response = await upload(url, zipSync(archive))
  expect(response.status).toBe(200)
  const imported = await response.json() as Design
  expect((await invoke<DesignLibrary>('designs:library', { workspaceId: 'default', designId: imported.id })).tokens).toEqual(TOKENS)
})

test('DTCG conversion reads nested groups, inherited types, aliases and structured values', () => {
  expect(dtcgToTokens({
    color: { $type: 'color', brand: { primary: { $value: { colorSpace: 'srgb', components: [0, 0, 1], hex: '#0000ff' } }, link: { $value: '{color.brand.primary}' } } },
    spacing: { $type: 'dimension', small: { $value: { value: 4, unit: 'px' } } },
    font: { body: { $type: 'fontFamily', $value: ['Inter', 'sans-serif'] }, weight: { $type: 'fontWeight', $value: 600 } }
  })).toEqual({
    tokens: {
      'color-brand-primary': { type: 'color', value: '#0000ff' },
      'color-brand-link': { type: 'color', value: '{color-brand-primary}' },
      'spacing-small': { type: 'size', value: '4px' },
      'font-body': { type: 'font', value: 'Inter, sans-serif' },
      'font-weight': { type: 'font-weight', value: '600' }
    },
    themes: {}
  })
  expect(dtcgToTokens(tokensToDtcg(TOKENS as never))).toEqual(TOKENS)
})

test('imports reject bad manifests, unsafe paths, symlinks and oversized archives without leaving a design behind', async () => {
  const { url, invoke } = await serve()
  const designs = await invoke<Design[]>('designs:list', 'default')
  const folders = existsSync(designsDirectory) ? readdirSync(designsDirectory).sort() : []
  const rejected = async (bytes: Uint8Array, message: string): Promise<void> => {
    const response = await upload(url, bytes)
    expect(response.status).toBe(400)
    expect((await response.json() as { error: string }).error).toContain(message)
  }
  await rejected(zipSync({ 'canvas.json': strToU8('{"frames":[]}') }), 'manifest.json is missing')
  await rejected(craftedBundle({}, { format: 'figma' }), 'wrong format')
  await rejected(craftedBundle({}, { version: 2 }), 'format version 2')
  await rejected(strToU8('not a zip'), 'not a zip archive')
  await rejected(craftedBundle({ '../escape.html': strToU8('x') }), 'unsafe path')
  await rejected(craftedBundle({ 'frames/../../escape.html': strToU8('x') }), 'unsafe path')
  await rejected(craftedBundle({ '/etc/escape': strToU8('x') }), 'unsafe path')
  await rejected(craftedBundle({ 'frames\\..\\escape.html': strToU8('x') }), 'unsafe path')
  await rejected(craftedBundle({ 'frames/link.html': [strToU8('/etc/passwd'), { os: 3, attrs: (0o120777 << 16) >>> 0 }] }), 'symbolic links')
  await rejected(craftedBundle(Object.fromEntries(Array.from({ length: 5_001 }, (_, index) => [`assets/${index}.txt`, strToU8('x')]))), 'at most 5000 files')

  const bomb = craftedBundle({ 'assets/big.bin': strToU8('x') })
  const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.byteLength)
  for (let offset = 0; offset < bomb.length - 4; offset++) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue
    const length = view.getUint16(offset + 28, true)
    if (strFromU8(bomb.subarray(offset + 46, offset + 46 + length)) === 'assets/big.bin') view.setUint32(offset + 24, 300 * 1024 * 1024, true)
  }
  await rejected(bomb, 'expand to at most 200 MB')

  await rejected(zipSync({ 'manifest.json': manifest(), 'canvas.json': strToU8('{"frames":[{"file":"frames/missing.html","width":1,"height":1,"x":0,"y":0}]}') }), 'missing frames/missing.html')
  await rejected(zipSync({ 'manifest.json': manifest(), 'canvas.json': strToU8('nope') }), 'canvas.json is not valid JSON')

  expect(await invoke<Design[]>('designs:list', 'default')).toEqual(designs)
  expect(existsSync(designsDirectory) ? readdirSync(designsDirectory).sort() : []).toEqual(folders)

  const ok = await upload(url, craftedBundle())
  expect(ok.status).toBe(200)
  expect((await ok.json() as Design).name).toBe('Crafted')
})
