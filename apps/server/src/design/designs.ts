import { randomBytes, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { Design, DesignCanvas, DesignFrame } from '@anvil/protocol/design'
import type { Store } from '../store'
import { createFrameWrites } from './frame-writes'

const STARTER_CANVAS: DesignCanvas = { frames: [{ id: 'home', name: 'Home', file: 'frames/home.html', width: 1280, height: 800, x: 0, y: 0 }] }
const STARTER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Untitled</title>
</head>
<body>
  <h1>Untitled design</h1>
</body>
</html>
`

export function createDesigns(store: Pick<Store, 'getWorkspaceDirectory' | 'getDesigns' | 'addDesign' | 'renameDesign' | 'removeDesign' | 'getTasks'>, send: (channel: string, payload: unknown) => void) {
  const tokens = new Map<string, { workspaceId: string; designId: string }>()
  const ownWrites = new Map<string, string | undefined>()
  const watchers = new Map<string, FSWatcher>()
  const directory = (workspaceId: string, designId: string): string => join(store.getWorkspaceDirectory(workspaceId), 'designs', designId)
  const requireDesign = (workspaceId: string, designId: string): Design => {
    const design = store.getDesigns(workspaceId).find((entry) => entry.id === designId)
    if (!design) throw new Error('Design not found')
    return design
  }
  const inside = async (workspaceId: string, designId: string, path: string): Promise<string | undefined> => {
    try {
      const root = await realpath(directory(workspaceId, designId))
      const file = await realpath(resolve(root, path))
      return file.startsWith(root + sep) ? file : undefined
    } catch {
      return undefined
    }
  }
  const readCanvas = async (workspaceId: string, designId: string): Promise<DesignFrame[]> => {
    const file = await inside(workspaceId, designId, 'canvas.json')
    if (!file) throw new Error('canvas.json is missing')
    let canvas: { frames?: unknown }
    try {
      canvas = JSON.parse(await readFile(file, 'utf8')) as { frames?: unknown }
    } catch {
      throw new Error('canvas.json is not valid JSON')
    }
    if (!Array.isArray(canvas.frames)) throw new Error('canvas.json has no frames list')
    const seen = new Set<string>()
    return canvas.frames.flatMap((entry: Partial<DesignFrame> | null): DesignFrame[] => {
      if (typeof entry?.file !== 'string' || ![entry.width, entry.height, entry.x, entry.y].every((value) => typeof value === 'number' && Number.isFinite(value))) return []
      const stem = entry.file.split('/').pop()!.replace(/\.[^.]*$/, '')
      let id = typeof entry.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(entry.id)
        ? entry.id
        : entry.file.replace(/\.[^./]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 120) || 'frame'
      for (let suffix = 2; seen.has(id); suffix++) id = `${id.replace(/-\d+$/, '')}-${suffix}`
      seen.add(id)
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : stem
      return [{ id, name, file: entry.file, width: entry.width!, height: entry.height!, x: entry.x!, y: entry.y! }]
    })
  }
  const readFrame = async (workspaceId: string, designId: string, frame: DesignFrame): Promise<string> => {
    const file = await inside(workspaceId, designId, frame.file)
    if (!file) throw new Error(`${frame.file} is missing`)
    return readFile(file, 'utf8')
  }
  const unwatch = (designId: string): void => {
    watchers.get(designId)?.close()
    watchers.delete(designId)
  }
  const startWatching = (workspaceId: string, designId: string): void => {
    if (watchers.has(designId)) return
    const pending = new Set<string>()
    let timer: NodeJS.Timeout | undefined
    const watcher = watch(directory(workspaceId, designId), { recursive: true }, (_event, filename) => {
      if (filename) pending.add(filename.split(sep).join('/'))
      timer ??= setTimeout(() => {
        timer = undefined
        const paths = [...pending]
        pending.clear()
        void (async () => {
          const changed: string[] = []
          for (const path of paths) {
            const own = `${designId}:${path}`
            const file = await inside(workspaceId, designId, path)
            const content = file ? await readFile(file, 'utf8').catch(() => undefined) : undefined
            if (ownWrites.has(own) && ownWrites.get(own) === content) continue
            ownWrites.delete(own)
            changed.push(path)
          }
          const frames = await readCanvas(workspaceId, designId).catch(() => [])
          const others: string[] = []
          for (const path of changed) {
            const frame = changed.includes('canvas.json') ? undefined : frames.find((entry) => entry.file === path)
            const html = frame ? await readFrame(workspaceId, designId, frame).catch(() => undefined) : undefined
            if (frame && html !== undefined) send('design:frame', { designId, frameId: frame.id, html })
            else others.push(path)
          }
          if (others.length) send('design:changed', { designId, paths: others })
        })()
      }, 50)
    })
    watcher.on('error', () => unwatch(designId))
    watcher.on('close', () => clearTimeout(timer))
    watchers.set(designId, watcher)
  }

  const frames = createFrameWrites({
    directory, readCanvas, send,
    remember: (designId, path, content) => { ownWrites.set(`${designId}:${path}`, content) }
  })

  return {
    frames,
    directory: (workspaceId: string, designId: string): string => {
      requireDesign(workspaceId, designId)
      return directory(workspaceId, designId)
    },
    list: (workspaceId: string): Design[] => store.getDesigns(workspaceId),
    async create(workspaceId: string, name: string): Promise<Design> {
      const design: Design = { id: randomUUID(), workspaceId, projectId: null, name, createdAt: Date.now() }
      const path = directory(workspaceId, design.id)
      try {
        await mkdir(path, { recursive: true, mode: 0o700 })
        await mkdir(join(path, 'frames'), { mode: 0o700 })
        await writeFile(join(path, 'canvas.json'), `${JSON.stringify(STARTER_CANVAS, null, 2)}\n`)
        await writeFile(join(path, STARTER_CANVAS.frames[0].file), STARTER_HTML)
        return store.addDesign(design)
      } catch (error) {
        await rm(path, { recursive: true, force: true })
        throw error
      }
    },
    rename(workspaceId: string, designId: string, name: string): Design {
      const design = store.renameDesign(workspaceId, designId, name)
      if (!design) throw new Error('Design not found')
      return design
    },
    async remove(workspaceId: string, designId: string): Promise<void> {
      requireDesign(workspaceId, designId)
      if (store.getTasks(workspaceId).some((task) => task.designId === designId && task.status === 'running')) {
        throw new Error('Stop the design agent before deleting this design')
      }
      unwatch(designId)
      for (const [token, entry] of tokens) if (entry.designId === designId) tokens.delete(token)
      await rm(directory(workspaceId, designId), { recursive: true, force: true })
      store.removeDesign(workspaceId, designId)
    },
    open(workspaceId: string, designId: string): string {
      requireDesign(workspaceId, designId)
      startWatching(workspaceId, designId)
      for (const [token, entry] of tokens) if (entry.designId === designId) return token
      const token = randomBytes(32).toString('base64url')
      tokens.set(token, { workspaceId, designId })
      return token
    },
    canvas(workspaceId: string, designId: string): Promise<DesignFrame[]> {
      requireDesign(workspaceId, designId)
      return readCanvas(workspaceId, designId)
    },
    async frameHtml(workspaceId: string, designId: string, frameId: string): Promise<string> {
      requireDesign(workspaceId, designId)
      const frame = (await readCanvas(workspaceId, designId)).find((entry) => entry.id === frameId)
      if (!frame) throw new Error('Frame not found')
      return readFrame(workspaceId, designId, frame)
    },
    activity(workspaceId: string, designId: string) {
      requireDesign(workspaceId, designId)
      return frames.activity(designId)
    },
    authorized(token: string, designId: string): boolean {
      return tokens.get(token)?.designId === designId
    },
    async file(token: string, designId: string, path: string): Promise<string | undefined> {
      const entry = tokens.get(token)
      if (!entry || entry.designId !== designId) return undefined
      return inside(entry.workspaceId, designId, path)
    },
    close(): void {
      frames.close()
      for (const designId of [...watchers.keys()]) unwatch(designId)
    }
  }
}
