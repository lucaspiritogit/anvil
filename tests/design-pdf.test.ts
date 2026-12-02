import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DESIGN_PDF_UNAVAILABLE, isBrowserHostRequest, isDesignPdfUnavailable, type BrowserHostRequest, type DesignPdfRequest } from '@anvil/protocol/browser-host'
import type { Design, DesignCanvas, DesignPdfExport } from '@anvil/protocol/design'
import type { Task } from '@anvil/protocol/types'
import { BrowserHostClient } from '../apps/server/src/browser-host-client'
import { createDesigns } from '../apps/server/src/design/designs'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { registerDesignHandlers } from '../apps/server/src/handlers/designs'
import { validateIpcRequest } from '../apps/server/src/handlers/validation'
import { onTestCleanup } from './test-cleanup'

const CANVAS: DesignCanvas = {
  pages: [{ id: 'second', name: 'Second' }, { id: 'first', name: 'First' }],
  frames: [
    { id: 'lower', name: 'Lower', page: 'second', file: 'frames/lower.html', width: 390, height: 844, x: 0, y: 900 },
    { id: 'right', name: 'Right', page: 'second', file: 'frames/right.html', width: 1280, height: 800, x: 1400, y: 0 },
    { id: 'other', name: 'Other', page: 'first', file: 'frames/nested/other.html', width: 640.4, height: 480.6, x: -500, y: -500 },
    { id: 'left', name: 'Left', page: 'second', file: 'frames/left.html', width: 1280, height: 800, x: 0, y: 0 }
  ]
}

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'anvil-design-pdf-'))
  const designs: Design[] = []
  const store = {
    getWorkspaceDirectory: () => home,
    getDesigns: () => designs,
    addDesign: (design: Design) => { designs.push(design); return design },
    renameDesign: () => undefined,
    removeDesign: () => {},
    getTasks: () => [] as Task[],
    getProjects: () => [] as never,
    setDesignProject: () => undefined
  }
  const service = createDesigns(store, () => {})
  onTestCleanup(() => {
    service.close()
    rmSync(home, { recursive: true, force: true })
  })
  const design = await service.create('default', 'Launch: v2')
  const directory = join(home, 'designs', design.id)
  mkdirSync(join(directory, 'frames', 'nested'), { recursive: true })
  writeFileSync(join(directory, 'canvas.json'), JSON.stringify(CANVAS))
  for (const frame of CANVAS.frames) writeFileSync(join(directory, frame.file), `<!doctype html><html><body><h1>${frame.name}</h1></body></html>`)
  return { service, design }
}

test('pdf requests follow page order, then top-to-bottom and left-to-right', async () => {
  const { service, design } = await fixture()
  const request = await service.pdfRequest('default', design.id)
  expect(request.frames.map((frame) => frame.name)).toEqual(['Left', 'Right', 'Lower', 'Other'])
  const token = service.open('default', design.id)
  expect(request.frames[0]).toMatchObject({ path: `/design-files/${token}/${design.id}/__frame`, base: 'frames/', width: 1280, height: 800 })
  expect(request.frames[0].html).toContain('<h1>Left</h1>')
  expect(request.frames[3]).toMatchObject({ base: 'frames/nested/', width: 640, height: 481 })
  expect(new Set(request.frames.map((frame) => frame.path)).size).toBe(1)
})

test('pdf requests can be scoped to a page or to chosen frames', async () => {
  const { service, design } = await fixture()
  expect((await service.pdfRequest('default', design.id, { pageId: 'first' })).frames.map((frame) => frame.name)).toEqual(['Other'])
  expect((await service.pdfRequest('default', design.id, { frameIds: ['lower', 'other', 'right'] })).frames.map((frame) => frame.name)).toEqual(['Right', 'Lower', 'Other'])
  expect((await service.pdfRequest('default', design.id, { pageId: 'second', frameIds: ['lower', 'other'] })).frames.map((frame) => frame.name)).toEqual(['Lower'])
  await expect(service.pdfRequest('default', design.id, { pageId: 'missing' })).rejects.toThrow('Page not found')
  await expect(service.pdfRequest('default', design.id, { frameIds: ['missing'] })).rejects.toThrow('Frame missing not found')
  await expect(service.pdfRequest('default', design.id, { pageId: 'first', frameIds: ['lower'] })).rejects.toThrow('There are no frames to export')
})

test('exporting a PDF renders through the host or reports that rendering is unavailable', async () => {
  const { service, design } = await fixture()
  const unavailable = createHandlerRegistry()
  registerDesignHandlers(unavailable, service, { startTask: async () => ({ id: 'task' }) as Task })
  const failure = await (unavailable.invoke('designs:exportPdf', { workspaceId: 'default', designId: design.id }) as Promise<unknown>).catch((error: unknown) => error)
  expect(isDesignPdfUnavailable(failure)).toBe(true)

  const disconnected = createHandlerRegistry()
  registerDesignHandlers(disconnected, service, {
    pdf: async () => { throw new Error('The desktop browser host is unavailable') },
    startTask: async () => ({ id: 'task' }) as Task
  })
  await expect(disconnected.invoke('designs:exportPdf', { workspaceId: 'default', designId: design.id })).rejects.toThrow(DESIGN_PDF_UNAVAILABLE)

  const requests: DesignPdfRequest[] = []
  const registry = createHandlerRegistry()
  registerDesignHandlers(registry, service, {
    pdf: async (_taskId, request) => { requests.push(request); return { pdf: Buffer.from('%PDF-1.7').toString('base64') } },
    startTask: async () => ({ id: 'task' }) as Task
  })
  const result = await registry.invoke('designs:exportPdf', { workspaceId: 'default', designId: design.id, pageId: 'second' }) as DesignPdfExport
  expect(result).toEqual({ filename: 'Launch v2-Second.pdf', pdf: Buffer.from('%PDF-1.7').toString('base64'), pages: 3 })
  expect(requests[0].frames.map((frame) => [frame.width, frame.height])).toEqual([[1280, 800], [1280, 800], [390, 844]])
  expect((await registry.invoke('designs:exportPdf', { workspaceId: 'default', designId: design.id }) as DesignPdfExport).filename).toBe('Launch v2.pdf')
  await expect(registry.invoke('designs:exportPdf', { workspaceId: 'default', designId: 'missing' })).rejects.toThrow('Design not found')
})

test('pdf export inputs and browser host requests are validated', () => {
  expect(validateIpcRequest('designs:exportPdf', [{ workspaceId: 'default', designId: 'd', pageId: 'p', frameIds: ['a'] }])).toBeTruthy()
  expect(() => validateIpcRequest('designs:exportPdf', [{ workspaceId: 'default', designId: 'd', frameIds: Array.from({ length: 201 }, (_, index) => `f${index}`) }])).toThrow()
  expect(() => validateIpcRequest('designs:exportPdf', [{ workspaceId: 'default', designId: 'd', pageId: '../x' }])).toThrow()

  const frame = { name: 'Home', path: '/design-files/t/d/__frame', html: '<p>', base: './', width: 400, height: 300 }
  const request = (frames: unknown) => ({ type: 'anvil-browser-host-request', requestId: 'r', operation: 'pdf', taskId: 't', pdf: { frames } })
  expect(isBrowserHostRequest(request([frame, { ...frame, width: 8_000 }]))).toBe(true)
  expect(isBrowserHostRequest(request(Array.from({ length: 200 }, () => frame)))).toBe(true)
  expect(isBrowserHostRequest(request(Array.from({ length: 201 }, () => frame)))).toBe(false)
  expect(isBrowserHostRequest(request([]))).toBe(false)
  expect(isBrowserHostRequest(request('nope'))).toBe(false)
  for (const patch of [{ path: '/rpc' }, { width: 0 }, { height: 8_001 }, { width: 1.5 }, { html: 1 }, { base: undefined }, { name: 'x'.repeat(201) }]) {
    expect(isBrowserHostRequest(request([{ ...frame, ...patch }])), JSON.stringify(patch)).toBe(false)
  }
})

test('the browser host client forwards pdf requests and returns the PDF bytes', async () => {
  class Transport extends EventEmitter {
    sent: BrowserHostRequest[] = []
    send(message: BrowserHostRequest, callback?: (error: Error | null) => void): boolean {
      this.sent.push(message)
      callback?.(null)
      queueMicrotask(() => this.emit('message', { type: 'anvil-browser-host-response', requestId: message.requestId, ok: true, pdf: { pdf: 'JVBERg==' } }))
      return true
    }
  }
  const transport = new Transport()
  const client = new BrowserHostClient(transport)
  onTestCleanup(() => client.close())
  const frames = [{ name: 'Home', path: '/design-files/t/d/__frame', html: '<p>', base: './', width: 400, height: 300 }]
  expect(await client.pdf('pdf-d', { frames })).toEqual({ pdf: 'JVBERg==' })
  expect(transport.sent[0]).toMatchObject({ operation: 'pdf', taskId: 'pdf-d', pdf: { frames } })
  expect(isBrowserHostRequest(transport.sent[0])).toBe(true)
})
