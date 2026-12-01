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

export type BrowserHostRequest =
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'open'; taskId: string; title: string }
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'release'; taskId: string }
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'render'; taskId: string; render: DesignRenderRequest }
  | { type: 'anvil-browser-host-request'; requestId: string; operation: 'capture'; taskId: string; capture: DesignCaptureRequest }

export type BrowserHostResponse =
  | { type: 'anvil-browser-host-response'; requestId: string; ok: true; connection?: BrowserToolConnectionData; render?: DesignRenderResult }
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
  if (request.operation === 'render') {
    const render = (request as { render?: Partial<DesignRenderRequest> }).render
    return Boolean(render && typeof render.path === 'string' && render.path.startsWith('/design-files/') &&
      typeof render.html === 'string' && typeof render.base === 'string' && typeof render.capture === 'boolean' &&
      (render.script === undefined || typeof render.script === 'string') && (render.scale === 1 || render.scale === 2) &&
      [render.width, render.height].every((value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8_000))
  }
  return request.operation === 'release' || request.operation === 'open' && typeof request.title === 'string'
}

export function isBrowserHostResponse(value: unknown): value is BrowserHostResponse {
  if (!value || typeof value !== 'object') return false
  const response = value as Partial<BrowserHostResponse>
  return response.type === 'anvil-browser-host-response' && typeof response.requestId === 'string' &&
    (response.ok === true || response.ok === false && typeof response.error === 'string')
}
