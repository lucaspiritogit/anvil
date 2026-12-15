import { createHash } from 'node:crypto'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export const RENDERER_SCHEME = 'anvil'
export const RENDERER_ORIGIN = `${RENDERER_SCHEME}://app`
export const RENDERER_URL = `${RENDERER_ORIGIN}/`

const SERVER_PATHS = ['/rpc', '/events', '/health']
const SERVER_PREFIXES = ['/design-files/', '/task-media/', '/project-import/', '/design-import/', '/design-export/']
const STATIC_FILES = new Set(['/closing.html'])
const STRIPPED_REQUEST_HEADERS = ['host', 'cookie', 'connection', 'content-length']

type Fetch = (input: string, init?: RequestInit & { duplex?: 'half' }) => Promise<Response>

export function machineId(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 16)
}

export function machinePath(pathname: string): { id: string; path: string } | undefined {
  const match = /^\/machines\/([a-f0-9]{16})(\/.*)$/.exec(pathname)
  return match ? { id: match[1], path: match[2] } : undefined
}

export function isServerPath(pathname: string): boolean {
  return SERVER_PATHS.includes(pathname) || SERVER_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export function staticFilePath(directory: string, pathname: string): string | undefined {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  if (decoded === '/' || decoded === '/index.html') return join(directory, 'index.html')
  if (!STATIC_FILES.has(decoded) && !decoded.startsWith('/assets/')) return undefined
  const root = normalize(directory)
  const resolved = normalize(join(root, decoded))
  return resolved.startsWith(`${root}${sep}`) ? resolved : undefined
}

export function rewriteDesignPolicy(policy: string, serverUrl: string, publicBase: string = RENDERER_ORIGIN): string {
  return policy.split(`${serverUrl}/design-files/`).join(`${publicBase}/design-files/`)
}

export interface RendererProtocolOptions {
  rendererDirectory: string
  developmentUrl?: string
  fetch: Fetch
  machineUrl(id: string): string | undefined
}

export class RendererProtocol {
  private serverUrl: string | undefined
  private readonly inFlight = new Set<AbortController>()

  constructor(private readonly options: RendererProtocolOptions) {}

  setServer(url: string): void {
    if (this.serverUrl === url) return
    this.serverUrl = url
    for (const controller of this.inFlight) controller.abort()
    this.inFlight.clear()
  }

  server(): string | undefined {
    return this.serverUrl
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.protocol !== `${RENDERER_SCHEME}:` || url.host !== 'app' || url.username || url.password) {
      return new Response('Not found', { status: 404 })
    }
    const machine = machinePath(url.pathname)
    if (machine) {
      const machineUrl = this.options.machineUrl(machine.id)
      if (!machineUrl || !isServerPath(machine.path)) return Response.json({ error: 'Unknown Anvil machine' }, { status: 404 })
      return this.proxy(request, machine.path, url.search, machineUrl, `${RENDERER_ORIGIN}/machines/${machine.id}`)
    }
    if (isServerPath(url.pathname)) {
      if (!this.serverUrl) return Response.json({ error: 'Anvil is not connected to a server yet' }, { status: 503 })
      return this.proxy(request, url.pathname, url.search, this.serverUrl, RENDERER_ORIGIN)
    }
    if (request.method !== 'GET') return new Response('Not found', { status: 404 })
    if (this.options.developmentUrl) {
      return this.options.fetch(new URL(`${url.pathname}${url.search}`, this.options.developmentUrl).href)
    }
    const file = staticFilePath(this.options.rendererDirectory, url.pathname)
    if (!file) return new Response('Not found', { status: 404 })
    const response = await this.options.fetch(pathToFileURL(file).href).catch(() => undefined)
    if (!response?.ok) return new Response('Not found', { status: 404 })
    return response
  }

  private async proxy(request: Request, pathname: string, search: string, serverUrl: string, publicBase: string): Promise<Response> {
    const headers = new Headers(request.headers)
    for (const name of STRIPPED_REQUEST_HEADERS) headers.delete(name)
    const origin = headers.get('origin')
    if (origin === RENDERER_ORIGIN) headers.delete('origin')
    const referer = headers.get('referer')
    if (referer?.startsWith(`${RENDERER_ORIGIN}/`)) headers.delete('referer')
    const controller = new AbortController()
    if (serverUrl === this.serverUrl) this.inFlight.add(controller)
    const abort = (): void => controller.abort()
    request.signal?.addEventListener('abort', abort)
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null
    let upstream: Response
    try {
      upstream = await this.options.fetch(`${serverUrl}${pathname}${search}`, {
        method: request.method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
        ...(hasBody ? { body: request.body, duplex: 'half' as const } : {})
      })
    } catch (error) {
      this.release(controller, request, abort)
      const message = controller.signal.aborted ? 'The Anvil server changed' : `Could not reach the Anvil server at ${serverUrl}`
      return Response.json({ error: error instanceof Error && !controller.signal.aborted ? `${message}: ${error.message}` : message }, { status: 502 })
    }
    const responseHeaders = new Headers(upstream.headers)
    const policy = responseHeaders.get('content-security-policy')
    if (policy && pathname.startsWith('/design-files/')) {
      responseHeaders.set('content-security-policy', rewriteDesignPolicy(policy, serverUrl, publicBase))
    }
    responseHeaders.delete('content-encoding')
    responseHeaders.delete('content-length')
    responseHeaders.delete('transfer-encoding')
    if (!upstream.body) {
      this.release(controller, request, abort)
      return new Response(null, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders })
    }
    const reader = upstream.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      pull: async (stream) => {
        try {
          const { done, value } = await reader.read()
          if (done) {
            this.release(controller, request, abort)
            stream.close()
          } else stream.enqueue(value)
        } catch (error) {
          this.release(controller, request, abort)
          stream.error(error)
        }
      },
      cancel: async () => {
        this.release(controller, request, abort)
        controller.abort()
        await reader.cancel().catch(() => {})
      }
    })
    return new Response(body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders })
  }

  private release(controller: AbortController, request: Request, abort: () => void): void {
    this.inFlight.delete(controller)
    request.signal?.removeEventListener('abort', abort)
  }
}
