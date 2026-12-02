import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { Design, DesignCanvas } from '../../packages/protocol/src/design'
import type { IncomingMessage } from 'node:http'
import { FRAME_BOOTSTRAP, FRAME_BOOTSTRAP_PATH } from '../../apps/server/src/design/frame-runtime'
import { applyElementEdits, frameRevision, STALE_FRAME, stampSource } from '../../apps/server/src/design/edits'
import { composeFrame, parseComponent } from '../../apps/server/src/design/library'
import { createDesignBundles } from '../../apps/server/src/design/bundle'

const fixtureLibrary = {
  tokens: { tokens: { brand: { type: 'color' as const, value: '#2255cc' }, 'space-4': { type: 'spacing' as const, value: '16px' } }, themes: {} },
  components: new Map([['button', parseComponent('button', '<button class="btn" type="button"><span class="btn-label"><slot>Label</slot></span></button>')]])
}
const present = (source: string) => ({ html: composeFrame(stampSource(source), fixtureLibrary), revision: frameRevision(source) })
const readBody = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}
const readJson = async (request: IncomingMessage): Promise<any> => JSON.parse((await readBody(request)).toString('utf8'))

const transferRoot = mkdtempSync(join(tmpdir(), 'anvil-design-transfer-'))
const transferDesigns = new Map<string, Design>()
const transferDirectory = (designId: string) => join(transferRoot, designId)
const transferStore = {
  list: () => [...transferDesigns.values()],
  directory: (_workspaceId: string, designId: string) => transferDirectory(designId),
  create: async (workspaceId: string, name: string): Promise<Design> => {
    const design: Design = { id: randomUUID(), workspaceId, projectId: null, name, createdAt: Date.now() }
    mkdirSync(transferDirectory(design.id), { recursive: true })
    await writeFile(join(transferDirectory(design.id), 'canvas.json'), JSON.stringify({ pages: [{ id: 'page-1', name: 'Page 1' }], frames: [] }))
    transferDesigns.set(design.id, design)
    return design
  },
  remove: async (_workspaceId: string, designId: string) => {
    transferDesigns.delete(designId)
    await rm(transferDirectory(designId), { recursive: true, force: true })
  },
  canvas: async (_workspaceId: string, designId: string): Promise<DesignCanvas> => JSON.parse(await readFile(join(transferDirectory(designId), 'canvas.json'), 'utf8')),
  library: async () => ({ tokens: { tokens: {}, themes: {} }, components: [] })
}
const transferBundles = createDesignBundles(transferStore as unknown as Parameters<typeof createDesignBundles>[0])
const exportFixtureDesign = async (input: { name: string; canvas: DesignCanvas; html: Record<string, string> }) => {
  const design = await transferStore.create('fixture', input.name)
  try {
    const root = transferDirectory(design.id)
    await writeFile(join(root, 'canvas.json'), JSON.stringify(input.canvas))
    for (const frame of input.canvas.frames) {
      await mkdir(dirname(join(root, frame.file)), { recursive: true })
      await writeFile(join(root, frame.file), input.html[frame.id] ?? '')
    }
    return await transferBundles.exportBundle('fixture', design.id)
  } finally {
    await transferStore.remove('fixture', design.id)
  }
}
const importFixtureDesign = async (bytes: Uint8Array, taken: string[]) => {
  for (const name of taken) transferDesigns.set(`taken-${name}`, { id: `taken-${name}`, workspaceId: 'fixture', projectId: null, name, createdAt: 0 })
  try {
    const design = await transferBundles.importBundle('fixture', bytes)
    const root = transferDirectory(design.id)
    const canvas = await transferStore.canvas('fixture', design.id)
    const html = Object.fromEntries(await Promise.all(canvas.frames.map(async (frame) => [frame.id, await readFile(join(root, frame.file), 'utf8')])))
    await transferStore.remove('fixture', design.id)
    return { design: { ...design, workspaceId: 'default' }, canvas, html }
  } finally {
    for (const name of taken) transferDesigns.delete(`taken-${name}`)
  }
}

export default defineConfig({
  publicDir: false,
  // Keep artwork URLs inspectable by the browser asset-identity assertions.
  build: { assetsInlineLimit: 0 },
  plugins: [{
    name: 'design-frame-bootstrap',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? '').split('?')[0]
        if (path === '/design-fixture/export' || path === '/design-fixture/import') {
          const work = path.endsWith('/export')
            ? readJson(request).then(exportFixtureDesign).then(({ filename, bytes }) => {
              response.statusCode = 200
              response.setHeader('Content-Type', 'application/zip')
              response.setHeader('X-Filename', encodeURIComponent(filename))
              response.end(Buffer.from(bytes))
            })
            : readBody(request).then((body) => importFixtureDesign(new Uint8Array(body), JSON.parse(decodeURIComponent(String(request.headers['x-taken-names'] ?? '%5B%5D'))))).then((result) => {
              response.statusCode = 200
              response.setHeader('Content-Type', 'application/json')
              response.end(JSON.stringify(result))
            })
          work.catch((cause: Error) => {
            response.statusCode = 400
            response.setHeader('Content-Type', 'application/json')
            response.end(JSON.stringify({ error: cause.message }))
          })
          return
        }
        if (path === '/design-fixture/present' || path === '/design-fixture/edit') {
          void readJson(request).then((input) => {
            if (path.endsWith('/edit') && frameRevision(input.source) !== input.revision) throw new Error(STALE_FRAME)
            const edited = path.endsWith('/edit') ? applyElementEdits(input.source, input.operations) : { source: input.source as string, targets: [] }
            return { ...present(edited.source), ...edited }
          }).then((result) => ({ status: 200, result }), (cause: Error) => ({ status: 400, result: { error: cause.message } })).then(({ status, result }) => {
            response.statusCode = status
            response.setHeader('Content-Type', 'application/json')
            response.end(JSON.stringify(result))
          })
          return
        }
        if (!path.startsWith('/design-files/')) return next()
        const bootstrap = path.endsWith(`/${FRAME_BOOTSTRAP_PATH}`)
        response.statusCode = bootstrap ? 200 : 404
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(bootstrap ? FRAME_BOOTSTRAP : '<!doctype html><title>Not found</title><h1>Not found</h1>')
      })
    }
  }, {
    // Commit probes exist only in the browser fixture build. No production hooks
    // or counters, and no Profiler ancestor that also counts descendant updates.
    name: 'task-output-commit-probes',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/components\/(TaskView|TaskOutput|TaskSteeringComposer)\.tsx$/.test(id)) return
      const instrumented = code.replace(
        /(function (TaskView|TaskOutput|TaskSteeringComposer|PatchFiles)\([\s\S]*?\): JSX\.Element \{)/g,
        (declaration, _match, name) => `${declaration}\n__outputCommit(() => {
          if (!new URLSearchParams(location.search).has('renderProbe')) return
          window.outputCommits ??= {}
          window.outputCommits['${name}'] = (window.outputCommits['${name}'] ?? 0) + 1
        })`
      )
      return { code: `import { useLayoutEffect as __outputCommit } from 'react'\n${instrumented}`, map: null }
    }
  }, react(), tailwindcss()],
  resolve: { alias: { '@public': resolve('public'), '@dither-kit': resolve('apps/web/src/components/dither-kit') } },
  server: { host: '127.0.0.1', port: 4174, strictPort: true }
})
