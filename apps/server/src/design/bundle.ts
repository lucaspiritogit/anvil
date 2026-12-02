import { lstat, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import {
  DESIGN_BUNDLE_EXTENSION, DESIGN_BUNDLE_FORMAT, DESIGN_BUNDLE_MAX_BYTES, DESIGN_BUNDLE_MAX_ENTRIES, DESIGN_BUNDLE_VERSION,
  type Design, type DesignBundleExport, type DesignBundleManifest, type DesignCanvas, type DesignTokens
} from '@anvil/protocol/design'
import { version } from '../../package.json'
import type { createDesigns } from './designs'
import { dtcgToTokens, tokensToDtcg } from './dtcg'
import { parseTokens } from './library'

type Designs = Pick<ReturnType<typeof createDesigns>, 'list' | 'directory' | 'create' | 'remove' | 'canvas' | 'library'>

const GENERATED = new Set(['manifest.json', 'index.html', 'tokens.dtcg.json'])
const NAME_LIMIT = 80

const json = (value: unknown): Uint8Array => strToU8(`${JSON.stringify(value, null, 2)}\n`)
const escape = (value: string): string => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)

async function walk(root: string, folder: string, files: Map<string, Uint8Array>): Promise<void> {
  for (const entry of (await readdir(folder)).sort()) {
    if (entry.startsWith('.')) continue
    const path = join(folder, entry)
    const stats = await lstat(path)
    const name = relative(root, path).split(sep).join('/')
    if (stats.isDirectory()) await walk(root, path, files)
    else if (stats.isFile() && !GENERATED.has(name)) {
      if (files.size >= DESIGN_BUNDLE_MAX_ENTRIES) throw new Error(`Designs over ${DESIGN_BUNDLE_MAX_ENTRIES} files cannot be exported`)
      files.set(name, new Uint8Array(await readFile(path)))
    }
  }
}

function overview(name: string, canvas: DesignCanvas): string {
  const pages = canvas.pages.map((page) => {
    const frames = canvas.frames.filter((frame) => frame.page === page.id).map((frame) =>
      `      <li><a href="${escape(encodeURI(frame.file))}">${escape(frame.name)}</a> <span>${Math.round(frame.width)} × ${Math.round(frame.height)}</span></li>`)
    return `  <section>\n    <h2>${escape(page.name)}</h2>\n    <ul>\n${frames.join('\n') || '      <li><em>No frames</em></li>'}\n    </ul>\n  </section>`
  })
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escape(name)}</title>
  <style>body{font:15px/1.5 system-ui,sans-serif;margin:40px;color:#1f2328}h2{margin-top:32px}span{color:#59636e;font-size:13px}</style>
</head>
<body>
  <h1>${escape(name)}</h1>
  <p>Exported from Anvil. Import this file in Anvil design mode to keep editing it.</p>
${pages.join('\n')}
</body>
</html>
`
}

function zipEntries(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 22 - 65_535); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      end = offset
      break
    }
  }
  if (end < 0) throw new Error('This file is not a zip archive')
  const count = view.getUint16(end + 10, true)
  if (count > DESIGN_BUNDLE_MAX_ENTRIES) throw new Error(`Design bundles can hold at most ${DESIGN_BUNDLE_MAX_ENTRIES} files`)
  const names: string[] = []
  let offset = view.getUint32(end + 16, true)
  for (let index = 0; index < count; index++) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw new Error('The zip directory is damaged')
    const host = view.getUint16(offset + 4, true) >> 8
    const mode = view.getUint32(offset + 38, true) >>> 16
    const length = view.getUint16(offset + 28, true)
    const name = strFromU8(bytes.subarray(offset + 46, offset + 46 + length))
    if (host === 3 && (mode & 0o170000) === 0o120000) throw new Error(`Design bundles cannot contain symbolic links (${name})`)
    names.push(name)
    offset += 46 + length + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true)
  }
  return names
}

function safePath(name: string): boolean {
  if (!name || name.length > 1024 || name.startsWith('/') || /[\\\0:]/.test(name) || /[\x00-\x1f\x7f]/.test(name)) return false
  const parts = name.replace(/\/$/, '').split('/')
  return parts.every((part) => part && part !== '.' && part !== '..')
}

function readManifest(file: Uint8Array | undefined): DesignBundleManifest {
  if (!file) throw new Error('This is not an Anvil design bundle: manifest.json is missing')
  let manifest: Partial<DesignBundleManifest>
  try {
    manifest = JSON.parse(strFromU8(file)) as Partial<DesignBundleManifest>
  } catch {
    throw new Error('manifest.json is not valid JSON')
  }
  if (!manifest || manifest.format !== DESIGN_BUNDLE_FORMAT) throw new Error('This is not an Anvil design bundle: manifest.json has the wrong format')
  if (!Number.isInteger(manifest.version) || manifest.version! < 1) throw new Error('manifest.json has an invalid version')
  if (manifest.version! > DESIGN_BUNDLE_VERSION) throw new Error(`This design bundle uses format version ${manifest.version}, but this Anvil supports up to version ${DESIGN_BUNDLE_VERSION}. Update Anvil to import it.`)
  return manifest as DesignBundleManifest
}

function designName(requested: string | undefined, taken: Design[]): string {
  const base = (requested ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, NAME_LIMIT) || 'Imported design'
  const names = new Set(taken.map((design) => design.name))
  if (!names.has(base)) return base
  for (let suffix = 1; ; suffix++) {
    const label = suffix === 1 ? ' (imported)' : ` (imported ${suffix})`
    const name = `${base.slice(0, NAME_LIMIT - label.length).trimEnd()}${label}`
    if (!names.has(name)) return name
  }
}

export function bundleFilename(name: string): string {
  return `${name.replace(/[^A-Za-z0-9 ._-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'design'}${DESIGN_BUNDLE_EXTENSION}`
}

export function createDesignBundles(designs: Designs, now: () => number = Date.now) {
  return {
    async exportBundle(workspaceId: string, designId: string): Promise<DesignBundleExport> {
      const design = designs.list(workspaceId).find((entry) => entry.id === designId)
      if (!design) throw new Error('Design not found')
      const root = await realpath(designs.directory(workspaceId, designId))
      const canvas = await designs.canvas(workspaceId, designId)
      const { tokens } = await designs.library(workspaceId, designId)
      const files = new Map<string, Uint8Array>()
      await walk(root, root, files)
      if (!files.has('tokens.json')) files.set('tokens.json', json(tokens))
      const exportedAt = new Date(now())
      const manifest: DesignBundleManifest = {
        format: DESIGN_BUNDLE_FORMAT, version: DESIGN_BUNDLE_VERSION, name: design.name, exportedAt: exportedAt.toISOString(), anvilVersion: version
      }
      const entries: Zippable = {
        'manifest.json': json(manifest),
        'index.html': strToU8(overview(design.name, canvas)),
        'tokens.dtcg.json': json(tokensToDtcg(tokens))
      }
      for (const [name, bytes] of files) entries[name] = bytes
      const bytes = zipSync(entries, { level: 6, mtime: exportedAt })
      if (bytes.byteLength > DESIGN_BUNDLE_MAX_BYTES) throw new Error('This design is too large to export')
      return { filename: bundleFilename(design.name), bytes }
    },

    async importBundle(workspaceId: string, bytes: Uint8Array, name?: string): Promise<Design> {
      if (bytes.byteLength > DESIGN_BUNDLE_MAX_BYTES) throw new Error('Design bundles can be at most 200 MB')
      const names = zipEntries(bytes)
      const unsafe = names.find((entry) => !safePath(entry))
      if (unsafe !== undefined) throw new Error(`Design bundle contains an unsafe path: ${JSON.stringify(unsafe)}`)
      let expanded = 0
      let archive: Record<string, Uint8Array>
      try {
        archive = unzipSync(bytes, {
          filter: (file) => {
            expanded += file.originalSize
            if (expanded > DESIGN_BUNDLE_MAX_BYTES) throw new Error('Design bundles can expand to at most 200 MB')
            return !file.name.endsWith('/')
          }
        })
      } catch (error) {
        throw new Error(error instanceof Error && error.message.startsWith('Design bundles') ? error.message : 'The design bundle could not be unzipped')
      }
      if (Object.values(archive).reduce((total, file) => total + file.byteLength, 0) > DESIGN_BUNDLE_MAX_BYTES) throw new Error('Design bundles can expand to at most 200 MB')
      const manifest = readManifest(archive['manifest.json'])
      if (!archive['canvas.json']) throw new Error('The design bundle has no canvas.json')
      let tokens: DesignTokens | undefined
      if (!archive['tokens.json'] && archive['tokens.dtcg.json']) {
        try {
          tokens = dtcgToTokens(JSON.parse(strFromU8(archive['tokens.dtcg.json'])))
        } catch {
          throw new Error('tokens.dtcg.json is not valid JSON')
        }
      }
      const design = await designs.create(workspaceId, designName(name ?? manifest.name, designs.list(workspaceId)))
      try {
        const root = resolve(designs.directory(workspaceId, design.id))
        for (const [path, content] of Object.entries(archive)) {
          if (GENERATED.has(path)) continue
          const file = resolve(root, path)
          if (!file.startsWith(root + sep)) throw new Error(`Design bundle contains an unsafe path: ${JSON.stringify(path)}`)
          await mkdir(dirname(file), { recursive: true, mode: 0o700 })
          await writeFile(file, content)
        }
        if (tokens) await writeFile(join(root, 'tokens.json'), json(parseTokens(tokens)))
        const canvas = await designs.canvas(workspaceId, design.id)
        for (const frame of canvas.frames) {
          const file = resolve(root, frame.file)
          if (!file.startsWith(root + sep) || !(await lstat(file).then((stats) => stats.isFile(), () => false))) throw new Error(`The design bundle is missing ${frame.file}`)
        }
        return design
      } catch (error) {
        await designs.remove(workspaceId, design.id).catch(() => {})
        throw error
      }
    }
  }
}
