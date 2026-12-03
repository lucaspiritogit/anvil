import { expect, test } from 'vitest'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Design } from '@anvil/protocol/design'
import { createAnvilHttpServer } from '../apps/server/src/http'
import { createDesigns } from '../apps/server/src/design/designs'
import { capturePageHeadless } from '../apps/server/src/design/capture-headless'
import { Store } from '../apps/server/src/store'
import { registerTestIpc } from './test-ipc'
import { onTestCleanup } from './test-cleanup'
import { testHome } from './issue-tracker-doubles'

const designsDirectory = join(testHome, '.anvil-composer', 'workspaces', 'Default', 'designs')

async function serveAnvil(requireAuthentication = false) {
  const runtime = registerTestIpc()
  const http = createAnvilHttpServer(runtime, {
    version: 'test',
    requireAuthentication,
    auth: { verifyPassword: async () => false }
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

async function startFixtureServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  onTestCleanup(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture server failed to bind')
  return `http://127.0.0.1:${address.port}`
}

function createDirectDesigns() {
  const store = new Store(join(testHome, '.anvil-composer', 'config.json'), {
    migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations')
  })
  const designs = createDesigns(store, () => {})
  onTestCleanup(() => {
    designs.close()
    store.close()
  })
  return { store, designs }
}

test('previewPath and previewHtml compose frames with expanded components, tokens, base href, and render multi-frame index', async () => {
  const { designs } = createDirectDesigns()
  const design = await designs.create('default', 'Marketing <v2>')
  await designs.setTokens('default', design.id, {
    tokens: {
      'color-brand': { type: 'color', value: '#2563eb' },
      'color-bg': { type: 'color', value: '#ffffff' }
    },
    themes: {
      dark: { 'color-bg': '#0f172a' }
    }
  })
  await designs.setComponent('default', design.id, 'cta-button', `<!-- Primary button -->
<style>.cta-button { background: var(--color-brand); color: #fff; padding: 8px 16px; }</style>
<button class="cta-button"><slot>Click</slot></button>`)

  const home = await designs.frames.create('default', design.id, '', {
    name: 'Home & Hero',
    width: 1280,
    height: 800,
    html: `<!doctype html>
<html>
<head><meta charset="utf-8"><base href="https://evil.example/"><title>Home</title></head>
<body style="background: var(--color-bg)">
  <h1>Welcome</h1>
  <anvil-use component="cta-button" data-size="lg">Get Started</anvil-use>
  <script>window.__note = "<base href='keep-in-script'>"</script>
</body>
</html>`
  })
  await designs.addPage('default', design.id, 'Mobile')
  const mobile = await designs.frames.create('default', design.id, '', {
    name: 'Mobile Pricing',
    page: 'Mobile',
    width: 390,
    height: 844,
    html: '<!doctype html><html><head></head><body><p>Plans</p></body></html>'
  })

  const token = designs.open('default', design.id)
  expect(designs.previewPath('default', design.id)).toBe(`/design-files/${token}/${design.id}/__preview`)
  expect(designs.previewPath('default', design.id, home.id)).toBe(`/design-files/${token}/${design.id}/__preview/${home.id}`)
  expect(() => designs.previewPath('default', design.id, '../escape')).toThrow('Frame not found')
  expect(() => designs.previewPath('default', 'missing')).toThrow('Design not found')

  const single = await designs.previewHtml('default', design.id, home.id)
  expect(single).toContain(`<head><base href="/design-files/${token}/${design.id}/frames/">`)
  expect(single).not.toContain('https://evil.example/')
  expect(single).toContain('<base href=\'keep-in-script\'>')
  expect(single).toContain('<style data-anvil-tokens>')
  expect(single).toContain('--color-brand: #2563eb;')
  expect(single).toContain('--color-bg: #ffffff;')
  expect(single).toContain('[data-theme="dark"]')
  expect(single).toContain('<style data-anvil-components>')
  expect(single).toContain('.cta-button { background: var(--color-brand);')
  expect(single).toContain('data-anvil-component="cta-button"')
  expect(single).toContain('data-size="lg"')
  expect(single).toContain('Get Started')
  expect(single).not.toContain('<anvil-use')

  const index = await designs.previewHtml('default', design.id)
  expect(index).toContain('<title>Marketing &lt;v2&gt; — Anvil Preview</title>')
  expect(index).toContain('Home &amp; Hero')
  expect(index).toContain('Mobile Pricing')
  expect(index).toContain(`src="/design-files/${token}/${design.id}/__preview/${home.id}"`)
  expect(index).toContain(`src="/design-files/${token}/${design.id}/__preview/${mobile.id}"`)
  expect(index).toContain('sandbox="allow-scripts"')
  expect(index).toContain('data-page-tab="all"')
  const script = /<script>([\s\S]*?)<\/script>/.exec(index)?.[1]
  expect(script).toBeTruthy()
  expect(() => new Function(script!)).not.toThrow()

  await expect(designs.previewHtml('default', design.id, 'unknown-frame')).rejects.toThrow('Frame not found')

  const empty = await designs.create('default', 'Empty')
  const emptyIndex = await designs.previewHtml('default', empty.id)
  expect(emptyIndex).toContain('No frames in this design yet.')
})

test('HTTP preview routes serve composed frames and index with sandbox CSP and reject unauthorized, unknown, or traversal paths', async () => {
  const { url, invoke } = await serveAnvil(true)
  const first = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Headless Preview' })
  const second = await invoke<Design>('designs:create', { workspaceId: 'default', name: 'Other Design' })
  const firstDir = join(designsDirectory, first.id)
  mkdirSync(join(firstDir, 'components'), { recursive: true })
  mkdirSync(join(firstDir, 'nested', 'sub'), { recursive: true })
  writeFileSync(join(firstDir, 'tokens.json'), JSON.stringify({
    tokens: { 'color-accent': { type: 'color', value: '#10b981' } },
    themes: {}
  }))
  writeFileSync(join(firstDir, 'components', 'pill.html'), '<style>.pill { color: var(--color-accent); }</style><span class="pill"><slot>Badge</slot></span>')
  writeFileSync(join(firstDir, 'nested', 'sub', 'card.html'), '<!doctype html><html><head><title>Card</title></head><body><anvil-use component="pill">Live</anvil-use></body></html>')
  writeFileSync(join(firstDir, 'canvas.json'), JSON.stringify({
    pages: [{ id: 'page-1', name: 'Main' }],
    frames: [{ id: 'card', name: 'Card', file: 'nested/sub/card.html', width: 480, height: 360, x: 0, y: 0 }]
  }))
  writeFileSync(join(designsDirectory, 'secret.txt'), 'secret')

  const token = await invoke<string>('designs:open', { workspaceId: 'default', designId: first.id })
  const base = `${url}/design-files/${token}/${first.id}/`

  expect((await fetch(`${url}/health`)).status).toBe(401)

  const frameRes = await fetch(`${url}/design-files/${token}/${first.id}/__preview/card`)
  expect(frameRes.status).toBe(200)
  expect(frameRes.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(frameRes.headers.get('x-content-type-options')).toBe('nosniff')
  expect(frameRes.headers.get('access-control-allow-origin')).toBe('*')
  const frameCsp = frameRes.headers.get('content-security-policy') ?? ''
  expect(frameCsp).toContain("default-src 'none'")
  expect(frameCsp).toContain(`script-src ${base} 'unsafe-inline'`)
  expect(frameCsp).toContain(`style-src ${base} 'unsafe-inline'`)
  expect(frameCsp).toContain(`frame-src ${base}`)
  expect(frameCsp).toContain(`base-uri ${base}`)
  expect(frameCsp).toContain('sandbox allow-scripts')
  const frameBody = await frameRes.text()
  expect(frameBody).toContain(`<base href="/design-files/${token}/${first.id}/nested/sub/">`)
  expect(frameBody).toContain('--color-accent: #10b981;')
  expect(frameBody).toContain('.pill { color: var(--color-accent); }')
  expect(frameBody).toContain('data-anvil-component="pill"')
  expect(frameBody).toContain('Live')

  const indexRes = await fetch(`${url}/design-files/${token}/${first.id}/__preview`)
  expect(indexRes.status).toBe(200)
  expect(indexRes.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(indexRes.headers.get('content-security-policy')).toContain('sandbox allow-scripts')
  expect(indexRes.headers.get('content-security-policy')).toContain(`frame-src ${base}`)
  const indexBody = await indexRes.text()
  expect(indexBody).toContain('Headless Preview')
  expect(indexBody).toContain(`src="/design-files/${token}/${first.id}/__preview/card"`)

  for (const path of [
    `/design-files/wrong/${first.id}/__preview`,
    `/design-files/wrong/${first.id}/__preview/card`,
    `/design-files/${token}/${second.id}/__preview`,
    `/design-files/${token}/${second.id}/__preview/card`,
    `/design-files/${token}/${first.id}/__preview/missing`,
    `/design-files/${token}/${first.id}/__preview/card/extra`,
    `/design-files/${token}/${first.id}/__preview/`,
    `/design-files/${token}/${first.id}/__preview/..`,
    `/design-files/${token}/${first.id}/__preview/%2e%2e`,
    `/design-files/${token}/${first.id}/__preview/..%2fsecret.txt`,
    `/design-files/${token}/${first.id}/__preview/..%5csecret.txt`,
    `/design-files/${token}/${first.id}/__preview?foo=bar`,
    `/design-files/${token}/${first.id}/__preview/card?foo=bar`
  ]) {
    expect(await rawStatus(url, path), path).toBe(404)
  }

  await invoke('designs:delete', { workspaceId: 'default', designId: first.id })
  expect((await fetch(`${url}/design-files/${token}/${first.id}/__preview`)).status).toBe(404)
  expect((await fetch(`${url}/design-files/${token}/${first.id}/__preview/card`)).status).toBe(404)
})

test('HTTP server returns 404 for preview routes when designPreview is not provided on HttpRuntime', async () => {
  const http = createAnvilHttpServer({
    invoke: () => null,
    subscribeAll: () => () => {},
    designFile: async () => undefined,
    designAuthorized: () => true
  }, { version: 'test' })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())

  expect((await fetch(`${url}/design-files/tok123/des123/__preview`)).status).toBe(404)
  expect((await fetch(`${url}/design-files/tok123/des123/__preview/home`)).status).toBe(404)
})

test('capturePageHeadless validates URLs, inlines sanitized CSS, strips scripts, and replaces external media with placeholders', async () => {
  for (const bad of ['not-a-url', 'file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com/page']) {
    await expect(capturePageHeadless(bad)).rejects.toThrow('url must be an absolute http or https URL')
  }

  const baseUrl = await startFixtureServer((req, res) => {
    if (req.url === '/app') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8">
  <title>Pricing Page</title>
  <link rel="stylesheet" href="/assets/base.css">
  <link rel="stylesheet" href="/assets/mobile.css" media="(max-width: 640px)">
  <link rel="stylesheet" href="/assets/print.css" media="print">
  <link rel="stylesheet" href="/assets/missing.css">
  <style>
    .inline-only { color: #111827; background-image: url("https://cdn.example/bg.png"); }
    .closing-escape::after { content: "</style><script>alert(1)</script>"; }
  </style>
  <script>window.shouldBeRemoved = true</script>
</head>
<body class="page" onclick="alert(1)">
  <header class="hero" style="background-image: url('/hero.jpg'); color: #0f172a">
    <h1>Simple Pricing</h1>
    <img src="https://cdn.example/banner.png" alt="Hero Banner" width="600" height="320" class="hero-img" onerror="alert(2)">
    <img src="data:image/png;base64,iVBORw0KGgo=" alt="Inline Dot" width="16" height="16">
    <picture class="pic"><source srcset="https://cdn.example/a.webp"><img src="/fallback.jpg" alt="Team Photo" width="200" height="100"></picture>
    <video src="/demo.mp4" width="320" height="180"></video>
    <iframe src="https://embed.example/widget" title="Widget" width="300" height="200"></iframe>
    <canvas id="chart" width="400" height="200"></canvas>
    <svg viewBox="0 0 24 24" width="24" height="24"><script>alert(3)</script><circle cx="12" cy="12" r="10" fill="currentColor"></circle><image href="https://cdn.example/x.png" width="10" height="10"></image></svg>
    <a href="javascript:alert(4)" onclick="alert(5)">Bad Link</a>
    <a href="/signup">Sign Up</a>
  </header>
  <noscript>No JS</noscript>
  <script src="/app.js"></script>
</body>
</html>`)
      return
    }
    if (req.url === '/assets/base.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' })
      res.end(`@import url("https://cdn.example/remote.css");
@font-face { font-family: "Remote"; src: url("https://cdn.example/font.woff2"); }
.hero { display: flex; background: url("/bg.jpg") no-repeat #f8fafc; }
.icon { mask-image: url("#mask-id"); }`)
      return
    }
    if (req.url === '/assets/mobile.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' })
      res.end('.hero { flex-direction: column; }')
      return
    }
    if (req.url === '/assets/print.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' })
      res.end('body { color: pink; }')
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  const html = await capturePageHeadless(`${baseUrl}/app`)
  expect(html).toContain('<!doctype html>')
  expect(html).toContain('<html lang="en" data-theme="light">')
  expect(html).toContain('<title>Pricing Page</title>')
  expect(html).toContain('<style data-anvil-captured-css>')
  expect(html).toContain('.hero { display: flex; background: none no-repeat #f8fafc; }')
  expect(html).toContain('@media (max-width: 640px) {\n.hero { flex-direction: column; }\n}')
  expect(html).toContain('.inline-only { color: #111827; background-image: none; }')
  expect(html).toContain('url("#mask-id")')
  expect(html).not.toContain('@import')
  expect(html).not.toContain('Remote')
  expect(html).not.toContain('color: pink')
  expect(html).not.toContain('<script')
  expect(html).not.toContain('<noscript')
  expect(html).not.toContain('onclick=')
  expect(html).not.toContain('onerror=')
  expect(html).not.toContain('javascript:')
  expect(html).not.toContain('https://cdn.example/')
  expect(html).not.toContain('https://embed.example/')
  expect(html).not.toContain('<iframe')
  expect(html).not.toContain('<video')
  expect(html).not.toContain('<canvas')
  expect(html).toContain('data-anvil-placeholder="img"')
  expect(html).toContain('title="Hero Banner"')
  expect(html).toContain('width:600px;height:320px')
  expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="')
  expect(html).toContain('data-anvil-placeholder="picture"')
  expect(html).toContain('title="Team Photo"')
  expect(html).toContain('data-anvil-placeholder="video"')
  expect(html).toContain('data-anvil-placeholder="iframe"')
  expect(html).toContain('data-anvil-placeholder="canvas"')
  expect(html).toContain('<svg viewBox="0 0 24 24" width="24" height="24">')
  expect(html).toContain('<circle cx="12" cy="12" r="10" fill="currentColor"></circle>')
  expect(html).toContain('<rect fill="#e5e7eb" width="10" height="10"></rect>')
  expect(html).toContain(`href="${baseUrl}/signup"`)
  expect(html).toContain('href="#"')
  expect(html).toContain('style="background-image: none; color: #0f172a"')
})

test('capturePageHeadless enforces timeouts, size limits, stylesheet caps, redirects, and content types', async () => {
  const baseUrl = await startFixtureServer((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end('<html><body>late</body></html>')
        }
      }, 400)
      return
    }
    if (req.url === '/huge-chunked') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.write('<html><body>' + 'x'.repeat(2048) + '</body></html>')
      res.end()
      return
    }
    if (req.url === '/binary') {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.end(Buffer.from([137, 80, 78, 71]))
      return
    }
    if (req.url === '/redirect-ok') {
      res.writeHead(302, { Location: '/target' })
      res.end()
      return
    }
    if (req.url === '/target') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html><head><title>Redirected</title></head><body><p>Reached</p></body></html>')
      return
    }
    if (req.url === '/redirect-file') {
      res.writeHead(302, { Location: 'file:///etc/passwd' })
      res.end()
      return
    }
    if (req.url === '/redirect-loop') {
      res.writeHead(302, { Location: '/redirect-loop' })
      res.end()
      return
    }
    if (req.url === '/many-css') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(`<html><head>
        <link rel="stylesheet" href="/s1.css">
        <link rel="stylesheet" href="/s2.css">
        <link rel="stylesheet" href="/s3.css">
      </head><body><p>Styled</p></body></html>`)
      return
    }
    if (req.url === '/s1.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' })
      res.end('.one { color: red; }')
      return
    }
    if (req.url === '/s2.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' })
      res.end('.two { color: ' + 'a'.repeat(500) + '; }')
      return
    }
    if (req.url === '/s3.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' })
      res.end('.three { color: blue; }')
      return
    }
    res.writeHead(500)
    res.end('error')
  })

  await expect(capturePageHeadless(`${baseUrl}/slow`, { timeoutMs: 80 })).rejects.toThrow('Request timed out')
  await expect(capturePageHeadless(`${baseUrl}/huge-chunked`, { maxHtmlBytes: 256 })).rejects.toThrow('Response exceeds maximum capture size')
  await expect(capturePageHeadless(`${baseUrl}/binary`)).rejects.toThrow('Unsupported content type: image/png')
  await expect(capturePageHeadless(`${baseUrl}/redirect-file`)).rejects.toThrow('Redirect target must be an http or https URL')
  await expect(capturePageHeadless(`${baseUrl}/redirect-loop`, { maxRedirects: 2 })).rejects.toThrow('Too many redirects')
  await expect(capturePageHeadless(`${baseUrl}/boom`)).rejects.toThrow('HTTP 500')

  const redirected = await capturePageHeadless(`${baseUrl}/redirect-ok`)
  expect(redirected).toContain('<title>Redirected</title>')
  expect(redirected).toContain('<p>Reached</p>')

  const capped = await capturePageHeadless(`${baseUrl}/many-css`, { maxStylesheets: 3, maxStylesheetBytes: 100 })
  expect(capped).toContain('.one { color: red; }')
  expect(capped).not.toContain('.two')
  expect(capped).toContain('.three { color: blue; }')

  const countCapped = await capturePageHeadless(`${baseUrl}/many-css`, { maxStylesheets: 1 })
  expect(countCapped).toContain('.one { color: red; }')
  expect(countCapped).not.toContain('.three')

  await expect(capturePageHeadless(`${baseUrl}/target`, { maxOutputLength: 50 })).rejects.toThrow('The page is too large to capture')
})
