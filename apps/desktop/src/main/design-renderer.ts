import { BrowserWindow } from 'electron'
import type { DesignCaptureRequest, DesignRenderRequest, DesignRenderResult } from '@anvil/protocol/browser-host'
import { isDesignFileUrl } from './renderer-security'

const SETTLE_TIMEOUT_MS = 5_000
const RENDER_TIMEOUT_MS = 25_000
const SETTLE_SCRIPT = `Promise.race([
  new Promise((resolve) => setTimeout(resolve, ${SETTLE_TIMEOUT_MS})),
  new Promise((resolve) => setTimeout(resolve, 50))
    .then(() => document.fonts.ready)
    .then(() => Promise.all(Array.from(document.images).map((image) => image.complete ? null : new Promise((done) => { image.onload = image.onerror = done }))))
]).then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))`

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
