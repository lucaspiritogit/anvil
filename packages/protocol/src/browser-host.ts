export interface BrowserToolConnectionData {
  url: string
  headers: Record<string, string>
}

export interface DesignRenderRequest {
  path: string
  html: string
  base: string
  width: number
  height: number
  scale: 1 | 2
  capture: boolean
  script?: string
}

export interface DesignCaptureRequest {
  url: string
  width: number
  height: number
  script: string
}

export interface DesignRenderResult {
  png?: string
  result?: string
}

export const DESIGN_PDF_MAX_FRAMES = 200
export const DESIGN_PDF_UNAVAILABLE = 'PDF rendering unavailable'

export const designPdfTimeoutMs = (frameCount: number): number => 25_000 + frameCount * 1_000

export interface DesignPdfFrame {
  name: string
  path: string
  html: string
  base: string
  width: number
  height: number
}

export interface DesignPdfRequest {
  frames: DesignPdfFrame[]
}

export interface DesignPdfResult {
  pdf: string
}

export class DesignPdfUnavailableError extends Error {
  constructor() {
    super(DESIGN_PDF_UNAVAILABLE)
    this.name = 'DesignPdfUnavailableError'
  }
}

export function isDesignPdfUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message === DESIGN_PDF_UNAVAILABLE
}

const frameSize = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8_000

function isDesignPdfFrame(value: unknown): value is DesignPdfFrame {
  if (!value || typeof value !== 'object') return false
  const frame = value as Partial<DesignPdfFrame>
  return typeof frame.name === 'string' && frame.name.length <= 200 && typeof frame.path === 'string' && frame.path.startsWith('/design-files/') &&
    typeof frame.html === 'string' && typeof frame.base === 'string' && frameSize(frame.width) && frameSize(frame.height)
}

export type BrowserHostRequest =
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'open'; taskId: string; title: string }
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'release'; taskId: string }
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'render'; taskId: string; render: DesignRenderRequest }
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'capture'; taskId: string; capture: DesignCaptureRequest }
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'pdf'; taskId: string; pdf: DesignPdfRequest }

export type BrowserHostResponse =
  | { type: 'anvil-browser-host-response'; requestId: string; ok: true; connection?: BrowserToolConnectionData; render?: DesignRenderResult; pdf?: DesignPdfResult }
  | { type: 'anvil-browser-host-response'; requestId: string; ok: false; error: string }

export function isBrowserHostRequest(value: unknown): value is BrowserHostRequest {
  if (!value || typeof value !== 'object') return false
  const request = value as Partial<BrowserHostRequest>
  if (request.type !== 'anvil-browser-host-request' || typeof request.requestId !== 'string' ||
    typeof request.taskId !== 'string' || !request.taskId) return false
  if (request.operation === 'capture') {
    const capture = (request as { capture?: Partial<DesignCaptureRequest> }).capture
    let protocol = ''
    try { protocol = new URL(capture?.url ?? '').protocol } catch { return false }
    return Boolean(capture && ['http:', 'https:'].includes(protocol) && typeof capture.script === 'string' &&
      [capture.width, capture.height].every((value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8_000))
  }
  if (request.operation === 'pdf') {
    const frames = (request as { pdf?: Partial<DesignPdfRequest> }).pdf?.frames
    return Array.isArray(frames) && frames.length >= 1 && frames.length <= DESIGN_PDF_MAX_FRAMES && frames.every(isDesignPdfFrame)
  }
  if (request.operation === 'render') {
    const render = (request as { render?: Partial<DesignRenderRequest> }).render
    return Boolean(render && typeof render.path === 'string' && render.path.startsWith('/design-files/') &&
      typeof render.html === 'string' && typeof render.base === 'string' && typeof render.capture === 'boolean' &&
      (render.script === undefined || typeof render.script === 'string') && (render.scale === 1 || render.scale === 2) &&
      [render.width, render.height].every(frameSize))
  }
  return request.operation === 'release' || request.operation === 'open' && typeof request.title === 'string'
}

export function isBrowserHostResponse(value: unknown): value is BrowserHostResponse {
  if (!value || typeof value !== 'object') return false
  const response = value as Partial<BrowserHostResponse>
  return response.type === 'anvil-browser-host-response' && typeof response.requestId === 'string' &&
    (response.ok === true || response.ok === false && typeof response.error === 'string')
}
