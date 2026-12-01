import { randomBytes, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { Design, DesignCanvas } from '@anvil/protocol/design'
import type { Store } from '../store'

const STARTER_CANVAS: DesignCanvas = { frames: [{ file: 'index.html', width: 1280, height: 800, x: 0, y: 0 }] }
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

export function createDesigns(store: Pick<Store, 'getWorkspaceDirectory' | 'getDesigns' | 'addDesign' | 'renameDesign' | 'removeDesign'>, send: (channel: string, payload: unknown) => void) {
  const tokens = new Map<string, { workspaceId: string; designId: string }>()
  const watchers = new Map<string, FSWatcher>()
  const directory = (workspaceId: string, designId: string): string => join(store.getWorkspaceDirectory(workspaceId), 'designs', designId)
  const requireDesign = (workspaceId: string, designId: string): Design => {
    const design = store.getDesigns(workspaceId).find((entry) => entry.id === designId)
    if (!design) throw new Error('Design not found')
    return design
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
        send('design:changed', { designId, paths: [...pending] })
        pending.clear()
      }, 50)
    })
    watcher.on('error', () => unwatch(designId))
    watcher.on('close', () => clearTimeout(timer))
    watchers.set(designId, watcher)
  }

  return {
    list: (workspaceId: string): Design[] => store.getDesigns(workspaceId),
    async create(workspaceId: string, name: string): Promise<Design> {
      const design: Design = { id: randomUUID(), workspaceId, projectId: null, name, createdAt: Date.now() }
      const path = directory(workspaceId, design.id)
      try {
        await mkdir(path, { recursive: true, mode: 0o700 })
        await writeFile(join(path, 'canvas.json'), `${JSON.stringify(STARTER_CANVAS, null, 2)}\n`)
        await writeFile(join(path, 'index.html'), STARTER_HTML)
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
    async file(token: string, designId: string, path: string): Promise<string | undefined> {
      const entry = tokens.get(token)
      if (!entry || entry.designId !== designId) return undefined
      try {
        const root = await realpath(directory(entry.workspaceId, designId))
        const file = await realpath(resolve(root, path))
        return file.startsWith(root + sep) ? file : undefined
      } catch {
        return undefined
      }
    },
    close(): void {
      for (const designId of [...watchers.keys()]) unwatch(designId)
    }
  }
}
