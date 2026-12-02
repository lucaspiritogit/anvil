import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'
import type { IncomingMessage } from 'node:http'
import { FRAME_BOOTSTRAP, FRAME_BOOTSTRAP_PATH } from '../../apps/server/src/design/frame-runtime'
import { applyElementEdits, frameRevision, STALE_FRAME, stampSource } from '../../apps/server/src/design/edits'
import { composeFrame, parseComponent } from '../../apps/server/src/design/library'

const fixtureLibrary = {
  tokens: { tokens: { brand: { type: 'color' as const, value: '#2255cc' }, 'space-4': { type: 'spacing' as const, value: '16px' } }, themes: {} },
  components: new Map([['button', parseComponent('button', '<button class="btn" type="button"><span class="btn-label"><slot>Label</slot></span></button>')]])
}
const present = (source: string) => ({ html: composeFrame(stampSource(source), fixtureLibrary), revision: frameRevision(source) })
const readJson = async (request: IncomingMessage): Promise<any> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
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
