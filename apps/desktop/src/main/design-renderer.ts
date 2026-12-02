import { BrowserWindow } from 'electron'
import { designPdfTimeoutMs, type DesignCaptureRequest, type DesignPdfRequest, type DesignPdfResult, type DesignRenderRequest, type DesignRenderResult } from '@anvil/protocol/browser-host'
import { isDesignFileUrl } from './renderer-security'

const SETTLE_TIMEOUT_MS = 5_000
const RENDER_TIMEOUT_MS = 25_000
const SETTLE_SCRIPT = `Promise.race([
  new Promise((resolve) => setTimeout(resolve, ${SETTLE_TIMEOUT_MS})),
  new Promise((resolve) => setTimeout(resolve, 50))
    .then(() => document.fonts.ready)
    .then(() => Promise.all(Array.from(document.images).map((image) => image.complete ? null : new Promise((done) => { image.onload = image.onerror = done }))))
]).then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))`

const PRINT_FRAME_SCRIPT = `(() => {
  const style = document.createElement('style')
  style.textContent = '*,*::before,*::after{-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important}'
  ;(document.head || document.documentElement).appendChild(style)
  const painted = (element) => {
    if (!element) return undefined
    const computed = getComputedStyle(element)
    const transparent = computed.backgroundColor === 'transparent' || computed.backgroundColor === 'rgba(0, 0, 0, 0)'
    return transparent && computed.backgroundImage === 'none' ? undefined : computed
  }
  const root = painted(document.documentElement) ?? painted(document.body)
  return {
    index: Number(window.name.replace('anvil-pdf-', '')),
    color: root?.backgroundColor ?? '',
    image: root && !root.backgroundImage.includes('url(') ? root.backgroundImage : ''
  }
})()`

const hostScript = (url: string, width: number, height: number): string => `new Promise((resolve, reject) => {
  document.documentElement.style.cssText = 'margin:0;overflow:hidden;background:#fff'
  document.body.style.cssText = 'margin:0'
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.style.cssText = 'display:block;border:0;width:${width}px;height:${height}px'
  frame.onload = () => resolve(null)
  frame.onerror = () => reject(new Error('The frame did not load'))
  frame.src = ${JSON.stringify(url)}
  document.body.appendChild(frame)
})`

async function capture(window: BrowserWindow, width: number, height: number): Promise<string> {
  const image = await window.webContents.capturePage()
  const size = image.getSize()
  return (size.width === width && size.height === height ? image : image.resize({ width, height, quality: 'best' })).toPNG().toString('base64')
}

export async function renderDesignFrame(serverUrl: string, request: DesignRenderRequest): Promise<DesignRenderResult> {
  const url = new URL(request.path, serverUrl).href
  if (!isDesignFileUrl(url, serverUrl)) throw new Error('Only design files can be rendered')
  const window = new BrowserWindow({
    show: false,
    width: request.width * request.scale,
    height: request.height * request.scale,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'anvil-design-render', spellcheck: false }
  })
  const contents = window.webContents
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-frame-navigate', (event) => { if (!event.isMainFrame && !isDesignFileUrl(event.url, serverUrl)) event.preventDefault() })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      (async (): Promise<DesignRenderResult> => {
        await window.loadURL('about:blank')
        contents.setZoomFactor(request.scale)
        await contents.executeJavaScript(hostScript(url, request.width, request.height))
        const frame = contents.mainFrame.frames.find((child) => isDesignFileUrl(child.url, serverUrl))
        if (!frame) throw new Error('The frame did not load')
        await contents.executeJavaScript(`document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({ type: 'anvil:frame', html: request.html, base: request.base })}, '*')`)
        await frame.executeJavaScript(SETTLE_SCRIPT)
        const png = request.capture ? await capture(window, request.width * request.scale, request.height * request.scale) : undefined
        const result = request.script === undefined ? undefined : JSON.stringify(await frame.executeJavaScript(request.script))
        return { ...(png === undefined ? {} : { png }), ...(result === undefined ? {} : { result }) }
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Rendering the frame timed out')), RENDER_TIMEOUT_MS) })
    ])
  } finally {
    clearTimeout(timer)
    window.destroy()
  }
}

const pdfHostScript = (url: string, sizes: Array<{ width: number; height: number }>): string => `new Promise((resolve, reject) => {
  const sizes = ${JSON.stringify(sizes)}
  const style = document.createElement('style')
  style.textContent = 'html,body{margin:0;padding:0;background:#fff}body.anvil-pdf-settling>div{position:absolute;top:0;left:0}' + sizes.map((size, index) =>
    '@page frame-' + index + '{size:' + size.width + 'px ' + size.height + 'px;margin:0}' +
    '.anvil-pdf-page-' + index + '{page:frame-' + index + ';width:' + size.width + 'px;height:' + size.height + 'px;overflow:hidden;' +
    (index < sizes.length - 1 ? 'break-after:page;' : '') + '}').join('')
  document.head.appendChild(style)
  document.body.className = 'anvil-pdf-settling'
  let pending = sizes.length
  sizes.forEach((size, index) => {
    const block = document.createElement('div')
    block.className = 'anvil-pdf-page-' + index
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.name = 'anvil-pdf-' + index
    frame.style.cssText = 'display:block;border:0;width:' + size.width + 'px;height:' + size.height + 'px'
    frame.onload = () => { if (--pending === 0) resolve(null) }
    frame.onerror = () => reject(new Error('A frame did not load'))
    frame.src = ${JSON.stringify(url)}
    block.appendChild(frame)
    document.body.appendChild(block)
  })
})`

export async function renderDesignPdf(serverUrl: string, request: DesignPdfRequest): Promise<DesignPdfResult> {
  if (!request.frames.length) throw new Error('Choose at least one frame to export')
  const path = request.frames[0].path
  if (request.frames.some((frame) => frame.path !== path)) throw new Error('All frames in a PDF must come from one design')
  const url = new URL(path, serverUrl).href
  if (!isDesignFileUrl(url, serverUrl)) throw new Error('Only design files can be rendered')
  const window = new BrowserWindow({
    show: false,
    width: Math.max(...request.frames.map((frame) => frame.width)),
    height: request.frames[0].height,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'anvil-design-render', spellcheck: false }
  })
  const contents = window.webContents
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-frame-navigate', (event) => { if (!event.isMainFrame && !isDesignFileUrl(event.url, serverUrl)) event.preventDefault() })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      (async (): Promise<DesignPdfResult> => {
        await window.loadURL('about:blank')
        await contents.executeJavaScript(pdfHostScript(url, request.frames.map(({ width, height }) => ({ width, height }))))
        const frames = contents.mainFrame.frames.filter((child) => isDesignFileUrl(child.url, serverUrl))
        if (frames.length !== request.frames.length) throw new Error('A frame did not load')
        const messages = request.frames.map(({ html, base }) => ({ type: 'anvil:frame', html, base }))
        await contents.executeJavaScript(`(() => { const messages = ${JSON.stringify(messages)}; document.querySelectorAll('iframe').forEach((frame, index) => frame.contentWindow.postMessage(messages[index], '*')) })()`)
        await Promise.all(frames.map((frame) => frame.executeJavaScript(SETTLE_SCRIPT)))
        const backgrounds = (await Promise.all(frames.map((frame) => frame.executeJavaScript(PRINT_FRAME_SCRIPT) as Promise<unknown>)))
          .flatMap((entry) => {
            const { index, color, image } = (entry ?? {}) as { index?: unknown; color?: unknown; image?: unknown }
            return Number.isInteger(index) && typeof color === 'string' && typeof image === 'string' && color.length + image.length < 10_000 ? [{ index, color, image }] : []
          })
        await contents.executeJavaScript(`(() => {
          const blocks = document.body.children
          for (const { index, color, image } of ${JSON.stringify(backgrounds)}) {
            if (!blocks[index]) continue
            blocks[index].style.backgroundColor = color
            blocks[index].style.backgroundImage = image
          }
        })()`)
        await contents.executeJavaScript(`document.body.className = ''`)
        await contents.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        const pdf = await contents.printToPDF({ preferCSSPageSize: true, printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } })
        return { pdf: pdf.toString('base64') }
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Rendering the PDF timed out')), designPdfTimeoutMs(request.frames.length)) })
    ])
  } finally {
    clearTimeout(timer)
    window.destroy()
  }
}

export async function captureDesignUrl(request: DesignCaptureRequest): Promise<DesignRenderResult> {
  const url = new URL(request.url)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https pages can be captured')
  const window = new BrowserWindow({
    show: false,
    width: request.width,
    height: request.height,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'anvil-design-capture', spellcheck: false }
  })
  const contents = window.webContents
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event, target) => { if (!/^https?:/.test(target)) event.preventDefault() })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      (async (): Promise<DesignRenderResult> => {
        await window.loadURL(url.href)
        await contents.executeJavaScript(SETTLE_SCRIPT)
        await new Promise((resolve) => setTimeout(resolve, 500))
        return { result: JSON.stringify(await contents.executeJavaScript(request.script)) }
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Capturing the page timed out')), RENDER_TIMEOUT_MS + 15_000) })
    ])
  } finally {
    clearTimeout(timer)
    window.destroy()
  }
}
