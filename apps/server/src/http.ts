import { serve, type HttpBindings, type ServerType } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { HTTPException } from 'hono/http-exception'
import { getMimeType } from 'hono/utils/mime'
import { readFile } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { PORT_FORWARD_PATH, PORT_FORWARD_PROTOCOL } from '@anvil/protocol/ports'
import { decodeRpcInput } from '@anvil/protocol/rpc-codec'
import { DESIGN_BUNDLE_MAX_BYTES, type DesignBundleExport } from '@anvil/protocol/design'
import type { HandlerContext } from './handler-registry'
import { DESIGN_PREVIEW_PATH } from './design/designs'
import { FRAME_BOOTSTRAP, FRAME_BOOTSTRAP_PATH } from './design/frame-runtime'

export interface HttpRuntime {
  invoke(channel: string, input?: unknown, context?: HandlerContext): unknown
  subscribeAll(listener: (channel: string, payload: unknown) => void): () => void
  designFile(token: string, designId: string, path: string): Promise<string | undefined>
  designAuthorized(token: string, designId: string): boolean
  designPreview?(token: string, designId: string, frameId?: string): Promise<string | undefined>
  taskMedia?(token: string, taskId: string, mediaId: string): TaskMediaResponse | Promise<TaskMediaResponse>
}

export type TaskMediaResponse = { bytes: Uint8Array; mimeType: string } | 'unauthorized' | 'expired' | undefined

export interface HttpPortForwards {
  verify(port: number, token: string | undefined): '127.0.0.1' | '::1' | undefined
  has(port: number): boolean
  track(port: number, ...sockets: Socket[]): boolean
}

export interface HttpServerAuth {
  verifyPassword(candidate: string): Promise<boolean>
}

// 20 MiB of images expands to about 27 MiB in base64, plus prompt and metadata.
export const RPC_BODY_LIMIT = 32 * 1024 * 1024
export const PROJECT_IMPORT_CHUNK_LIMIT = 4 * 1024 * 1024
const EVENT_BACKLOG_LIMIT = 8 * 1024 * 1024

interface EventClient {
  send(message: Uint8Array): void
  close(): void
}

export function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function expectedHost(address: string | undefined, port: number | undefined): string {
  if (!address || !port) return ''
  const normalized = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address
  return normalized.includes(':') ? `[${normalized}]:${port}` : `${normalized}:${port}`
}

function allowedHost(host: string | undefined, socket: { localAddress?: string; localPort?: number }, externalOrigin: string | undefined): boolean {
  const externalHost = externalOrigin ? new URL(externalOrigin).host : undefined
  return host === expectedHost(socket.localAddress, socket.localPort) || (externalHost !== undefined && host === externalHost)
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (socket.writable) socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}

export function handlePortForwardUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, options: {
  portForwards?: HttpPortForwards
  externalOrigin?: string
}): void {
  socket.on('error', () => socket.destroy())
  const match = new RegExp(`^${PORT_FORWARD_PATH}([1-9]\\d{0,4})$`).exec(request.url ?? '')
  const upgrade = request.headers.upgrade?.toLowerCase()
  const portForwards = options.portForwards
  if (request.method !== 'GET' || !match || upgrade !== PORT_FORWARD_PROTOCOL || !portForwards) {
    socket.destroy()
    return
  }
  const port = Number(match[1])
  if (port > 65535) {
    rejectUpgrade(socket, 404, 'Not Found')
    return
  }
  if (!allowedHost(request.headers.host, request.socket, options.externalOrigin)) {
    rejectUpgrade(socket, 403, 'Forbidden')
    return
  }
  if (request.headers.origin !== undefined) {
    rejectUpgrade(socket, 403, 'Forbidden')
    return
  }
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.authorization ?? '')?.[1]
  const target = portForwards.verify(port, token)
  if (!target) {
    if (portForwards.has(port)) rejectUpgrade(socket, 401, 'Unauthorized')
    else rejectUpgrade(socket, 404, 'Not Found')
    return
  }
  const upstream = connect({ port, host: target })
  const close = (): void => {
    upstream.destroy()
    socket.destroy()
  }
  upstream.once('error', () => {
    if (!socket.destroyed && !upstream.connecting) close()
    else rejectUpgrade(socket, 502, 'Bad Gateway')
  })
  upstream.once('connect', () => {
    if (socket.destroyed || !portForwards.track(port, upstream, socket as Socket)) {
      close()
      return
    }
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: ${PORT_FORWARD_PROTOCOL}\r\nConnection: Upgrade\r\n\r\n`)
    if (head.length) upstream.write(head)
    socket.pipe(upstream)
    upstream.pipe(socket)
    socket.once('close', close)
    upstream.once('close', close)
  })
  socket.once('close', () => { if (upstream.connecting) upstream.destroy() })
}

async function authorized(header: string | undefined, auth: HttpServerAuth | undefined): Promise<boolean> {
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(header ?? '')
  if (!match || !auth) return false
  let decoded: string
  try {
    decoded = Buffer.from(match[1], 'base64').toString('utf8')
  } catch {
    return false
  }
  const separator = decoded.indexOf(':')
  return separator !== -1 && decoded.slice(0, separator) === 'anvil'
    && auth.verifyPassword(decoded.slice(separator + 1))
}

export function createAnvilHttpServer(runtime: HttpRuntime, options: {
  version: string
  build?: string
  rendererOrigin?: string
  rendererDirectory?: string
  auth?: HttpServerAuth
  requireAuthentication?: boolean
  externalOrigin?: string
  portForwards?: HttpPortForwards
  isReady?(): boolean
}) {
  const app = new Hono<{ Bindings: HttpBindings }>()
  const clients = new Set<EventClient>()
  const tunnels = new Set<Duplex>()
  const encoder = new TextEncoder()
  let boundPort: number | undefined
  let boundHost: '127.0.0.1' | '0.0.0.0' | undefined
  let server: ServerType | undefined
  const unsubscribe = runtime.subscribeAll((channel, payload) => {
    const message = encoder.encode(`data: ${JSON.stringify({ channel, payload })}\n\n`)
    for (const client of clients) client.send(message)
  })

  const compressResponse = compress()
  app.use('*', async (context, next) => {
    if (!options.externalOrigin && isLoopbackAddress(getConnInfo(context).remote.address)) return next()
    return compressResponse(context, next)
  })
  app.use('*', async (context, next) => {
    const requestServer = server
    context.env.outgoing.once('finish', () => {
      // SSE responses finish after close() has swept idle connections. Close
      // those newly idle sockets too, so they do not delay the next listener.
      if (requestServer && !requestServer.listening && 'closeIdleConnections' in requestServer) {
        requestServer.closeIdleConnections()
      }
    })
    context.header('Cache-Control', 'no-store')
    const designFile = context.req.path.startsWith('/design-files/')
    const tokenInPath = designFile || context.req.path.startsWith('/task-media/')
    if (!tokenInPath && (options.requireAuthentication || !isLoopbackAddress(getConnInfo(context).remote.address)) &&
      !await authorized(context.req.header('authorization'), options.auth)) {
      context.header('WWW-Authenticate', 'Basic realm="Anvil", charset="UTF-8"')
      throw new HTTPException(401, { message: 'Authentication required' })
    }
    if (!allowedHost(context.req.header('host'), context.env.incoming.socket, options.externalOrigin)) {
      throw new HTTPException(403, { message: 'Invalid Host header' })
    }
    const origin = context.req.header('origin')
    if (origin !== undefined && !designFile) {
      const sameOrigin = options.externalOrigin ?? new URL(context.req.url).origin
      if (origin !== sameOrigin && (options.externalOrigin || (origin !== 'null' && origin !== options.rendererOrigin))) {
        throw new HTTPException(403, { message: 'Origin not allowed' })
      }
      context.header('Access-Control-Allow-Origin', origin)
      context.header('Vary', 'Origin')
    }
    // Keep the existing exact URL and method contract, including no HEAD fallback.
    if (new URL(context.req.url).search !== '' || context.req.method === 'HEAD') {
      throw new HTTPException(404, { message: 'Not found' })
    }
    try {
      await next()
    } catch (error) {
      throw error instanceof Error ? error : new Error('RPC failed')
    }
  })

  app.options('/rpc', (context) => {
    context.header('Access-Control-Allow-Methods', 'POST')
    context.header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    return context.body(null, 204)
  })
  app.options('/project-import/:importId/:index', (context) => {
    context.header('Access-Control-Allow-Methods', 'POST')
    context.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Import-Offset')
    return context.body(null, 204)
  })
  app.options('/design-import/:workspaceId', (context) => {
    context.header('Access-Control-Allow-Methods', 'POST')
    context.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Design-Name')
    return context.body(null, 204)
  })
  app.get('/health', (context) => context.json({
    ok: true,
    service: 'anvil',
    version: options.version,
    build: options.build ?? options.version,
    ready: options.isReady?.() ?? true
  }))
  app.get('/events', (context) => {
    let cleanup = (): void => {}
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false
        const client: EventClient = {
          send(message) {
            if (closed) return
            controller.enqueue(message)
            const backlog = EVENT_BACKLOG_LIMIT - (controller.desiredSize ?? 0)
            if (backlog > EVENT_BACKLOG_LIMIT) client.close()
          },
          close() {
            if (closed) return
            cleanup()
            try {
              controller.close()
            } catch {
              return
            }
          }
        }
        const heartbeat = setInterval(() => client.send(encoder.encode(': heartbeat\n\n')), 15_000)
        cleanup = () => {
          closed = true
          clients.delete(client)
          clearInterval(heartbeat)
          context.req.raw.signal.removeEventListener('abort', client.close)
        }
        context.req.raw.signal.addEventListener('abort', client.close)
        clients.add(client)
        client.send(encoder.encode(': connected\n\n'))
      },
      cancel() {
        cleanup()
      }
    }, new ByteLengthQueuingStrategy({ highWaterMark: EVENT_BACKLOG_LIMIT }))
    context.header('Content-Type', 'text/event-stream')
    context.header('Cache-Control', 'no-cache')
    context.header('Connection', 'keep-alive')
    context.header('X-Accel-Buffering', 'no')
    return context.body(body)
  })
  app.get('/design-files/:token/:designId/*', async (context) => {
    const [, , token, designId, ...segments] = new URL(context.req.url).pathname.split('/')
    let path: string[]
    try {
      path = segments.map(decodeURIComponent)
    } catch {
      throw new HTTPException(404, { message: 'Not found' })
    }
    if (!/^[A-Za-z0-9_-]+$/.test(token) || !/^[A-Za-z0-9_-]+$/.test(designId) ||
      !path.length || path.some((part) => !part || part === '.' || part === '..' || /[\\/\x00-\x1f\x7f]/.test(part))) {
      throw new HTTPException(404, { message: 'Not found' })
    }
    const bootstrap = path.length === 1 && path[0] === FRAME_BOOTSTRAP_PATH
    const preview = path[0] === DESIGN_PREVIEW_PATH
    if (preview && path.length > 2) throw new HTTPException(404, { message: 'Not found' })
    let body: Uint8Array | undefined
    let contentType = 'text/html; charset=utf-8'
    if (bootstrap) {
      body = runtime.designAuthorized(token, designId) ? new TextEncoder().encode(FRAME_BOOTSTRAP) : undefined
    } else if (preview) {
      const frameId = path.length === 2 ? path[1] : undefined
      const html = runtime.designAuthorized(token, designId) ? await runtime.designPreview?.(token, designId, frameId) : undefined
      body = html !== undefined ? new TextEncoder().encode(html) : undefined
    } else {
      const file = await runtime.designFile(token, designId, path.join('/'))
      body = file ? await readFile(file).catch(() => undefined) : undefined
      contentType = file ? getMimeType(file) ?? 'application/octet-stream' : 'application/octet-stream'
    }
    if (!body) throw new HTTPException(404, { message: 'Not found' })
    const base = `${options.externalOrigin ?? new URL(context.req.url).origin}/design-files/${token}/${designId}/`
    context.header('Content-Type', contentType)
    context.header('Content-Security-Policy', [
      "default-src 'none'", `script-src ${base} 'unsafe-inline'`, `style-src ${base} 'unsafe-inline'`,
      `img-src ${base} data: blob:`, `font-src ${base} data:`, `media-src ${base} data: blob:`,
      `connect-src ${base}`, `frame-src ${base}`, "form-action 'none'", `base-uri ${base}`, 'sandbox allow-scripts'
    ].join('; '))
    context.header('Access-Control-Allow-Origin', '*')
    context.header('X-Content-Type-Options', 'nosniff')
    return context.body(new Uint8Array(body))
  })
  app.get('/task-media/:token/:taskId/:mediaId', async (context) => {
    const { token, taskId, mediaId } = context.req.param()
    if (!/^[A-Za-z0-9_-]+$/.test(token) || !/^[A-Za-z0-9_-]+$/.test(taskId) || !/^[a-f0-9]{64}$/.test(mediaId)) {
      throw new HTTPException(404, { message: 'Not found' })
    }
    const media = await runtime.taskMedia?.(token, taskId, mediaId)
    if (media === 'unauthorized') throw new HTTPException(401, { message: 'Invalid or expired media token' })
    if (media === 'expired') throw new HTTPException(410, { message: 'Media expired' })
    if (!media || !['image/png', 'image/jpeg', 'image/webp'].includes(media.mimeType)) throw new HTTPException(404, { message: 'Not found' })
    context.header('Content-Type', media.mimeType)
    context.header('Cache-Control', 'private, max-age=3600, immutable')
    context.header('X-Content-Type-Options', 'nosniff')
    context.header('Content-Security-Policy', "default-src 'none'; sandbox")
    context.header('Cross-Origin-Resource-Policy', 'cross-origin')
    return context.body(new Uint8Array(media.bytes))
  })
  app.post(
    '/rpc',
    bodyLimit({ maxSize: RPC_BODY_LIMIT, onError: (context) => context.json({ error: 'RPC body too large' }, 413) }),
    async (context) => {
      const type = context.req.header('content-type') ?? ''
      if (!/^application\/json(?:;|$)/i.test(type)) {
        throw new HTTPException(415, { message: 'Expected application/json' })
      }
      let body: unknown
      try {
        body = await context.req.json()
      } catch {
        throw new HTTPException(400, { message: 'Invalid JSON body' })
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) || !('channel' in body) || typeof body.channel !== 'string' ||
        Object.keys(body).some((key) => key !== 'channel' && key !== 'input')) {
        throw new HTTPException(400, { message: 'Expected { channel, input }' })
      }
      const input = decodeRpcInput(body.channel, 'input' in body ? body.input : undefined)
      const deferred: Array<() => void | Promise<void>> = []
      const result = await runtime.invoke(body.channel, input, {
        deferUntilResponse: (action) => { deferred.push(action) },
        remoteAddress: getConnInfo(context).remote.address
      })
      if (deferred.length) {
        context.env.outgoing.once('finish', () => {
          for (const action of deferred) Promise.resolve().then(action).catch((error) => {
            console.error('Deferred HTTP action failed:', error)
          })
        })
      }
      return context.json(result ?? null)
    }
  )
  app.post('/project-import/:importId/:index',
    bodyLimit({ maxSize: PROJECT_IMPORT_CHUNK_LIMIT, onError: async (context) => {
      try {
        await runtime.invoke('projects:import-cancel', context.req.param('importId'))
      } catch {}
      return context.json({ error: 'Import chunk exceeds 4 MiB' }, 413)
    } }),
    async (context) => {
      const { importId, index } = context.req.param()
      try {
        if (context.req.header('content-type') !== 'application/octet-stream') throw new HTTPException(415, { message: 'Expected application/octet-stream' })
        const offset = context.req.header('x-import-offset')
        if (!/^[a-f0-9-]{36}$/.test(importId) || !/^(0|[1-9]\d*)$/.test(index) || !offset || !/^(0|[1-9]\d*)$/.test(offset)) {
          throw new HTTPException(400, { message: 'Invalid import chunk address or offset' })
        }
        const bytes = new Uint8Array(await context.req.arrayBuffer())
        await runtime.invoke('projects:import-chunk', { importId, index: Number(index), offset: Number(offset), bytes }, {
          deferUntilResponse: () => {}, remoteAddress: getConnInfo(context).remote.address
        })
        return context.json({ ok: true })
      } catch (error) {
        try {
          await runtime.invoke('projects:import-cancel', importId)
        } catch {}
        throw error
      }
    }
  )
  app.get('/design-export/:workspaceId/:designId', async (context) => {
    const { workspaceId, designId } = context.req.param()
    const { filename, bytes } = await runtime.invoke('designs:export', { workspaceId, designId }, {
      deferUntilResponse: () => {}, remoteAddress: getConnInfo(context).remote.address
    }) as DesignBundleExport
    context.header('Content-Type', 'application/zip')
    context.header('Content-Disposition', `attachment; filename="${filename.replace(/["\\]/g, '')}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
    context.header('X-Content-Type-Options', 'nosniff')
    return context.body(new Uint8Array(bytes))
  })
  app.post('/design-import/:workspaceId',
    bodyLimit({ maxSize: DESIGN_BUNDLE_MAX_BYTES, onError: (context) => context.json({ error: 'Design bundles can be at most 200 MB' }, 413) }),
    async (context) => {
      const type = context.req.header('content-type')
      if (type !== 'application/octet-stream' && type !== 'application/zip') throw new HTTPException(415, { message: 'Expected application/zip' })
      const header = context.req.header('x-design-name')
      let name: string | undefined
      try {
        name = header ? decodeURIComponent(header) : undefined
      } catch {
        throw new HTTPException(400, { message: 'Invalid X-Design-Name header' })
      }
      const bytes = new Uint8Array(await context.req.arrayBuffer())
      try {
        const design = await runtime.invoke('designs:import', { workspaceId: context.req.param('workspaceId'), bytes, ...(name ? { name } : {}) }, {
          deferUntilResponse: () => {}, remoteAddress: getConnInfo(context).remote.address
        })
        return context.json(design)
      } catch (error) {
        throw new HTTPException(400, { message: error instanceof Error ? error.message : 'Design import failed' })
      }
    }
  )
  if (options.rendererDirectory) {
    app.get('/', serveStatic({ root: options.rendererDirectory, path: 'index.html' }))
    app.get('/closing.html', serveStatic({ root: options.rendererDirectory }))
    app.get('/assets/*', async (context, next) => {
      await next()
      if (context.res.status === 200) context.res.headers.set('Cache-Control', 'private, max-age=31536000, immutable')
    }, serveStatic({ root: options.rendererDirectory }))
  }
  app.notFound((context) => context.json({ error: 'Not found' }, 404))
  app.onError((error, context) => {
    const status = error instanceof HTTPException ? error.status : /^(Invalid |Unknown RPC channel)/.test(error.message) ? 400 : 500
    return context.json({ error: error.message }, status)
  })

  let operations = Promise.resolve()
  let closed = false

  const start = async (port: number, host: '127.0.0.1' | '0.0.0.0'): Promise<number> => {
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error): void => { reject(error) }
      server = serve({ fetch: app.fetch, port, hostname: host, overrideGlobalObjects: false }, (info) => {
        server?.off('error', failed)
        if (info.address !== host) {
          reject(new Error(`Server did not bind to ${host}`))
          return
        }
        resolve()
      })
      server.once('error', failed)
      server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        tunnels.add(socket)
        socket.once('close', () => { tunnels.delete(socket) })
        handlePortForwardUpgrade(request, socket, head, options)
      })
    })
    const address = server?.address()
    if (!address || typeof address === 'string' || address.address !== host) {
      throw new Error(`Server did not bind to ${host}`)
    }
    boundPort = address.port
    boundHost = host
    return address.port
  }
  const stop = async (): Promise<void> => {
    for (const client of [...clients]) client.close()
    for (const tunnel of [...tunnels]) tunnel.destroy()
    const active = server
    if (!active) {
      boundHost = undefined
      return
    }
    await new Promise<void>((resolve, reject) => active.close((error) => {
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error)
      else resolve()
    }))
    boundHost = undefined
  }
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = operations.then(operation, operation)
    operations = result.then(() => {}, () => {})
    return result
  }

  return {
    async listen(port = 4780): Promise<string> {
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid server port')
      return serialize(async () => {
        if (closed || boundHost) throw new Error('Server is already listening or closed')
        const actualPort = await start(port, '127.0.0.1')
        return `http://127.0.0.1:${actualPort}`
      })
    },
    async rebind(allowOtherDevices: boolean): Promise<void> {
      return serialize(async () => {
        if (closed || boundPort === undefined || boundHost === undefined) throw new Error('Server is not listening')
        const target = allowOtherDevices ? '0.0.0.0' : '127.0.0.1'
        if (boundHost === target) return
        const port = boundPort
        await stop()
        try {
          await start(port, target)
        } catch (error) {
          if (target === '0.0.0.0') {
            try {
              await start(port, '127.0.0.1')
            } catch (rollbackError) {
              throw new AggregateError([error, rollbackError], 'Could not enable LAN access or restore loopback access')
            }
          }
          throw error
        }
      })
    },
    async close(): Promise<void> {
      return serialize(async () => {
        if (closed) return
        closed = true
        unsubscribe()
        await stop()
      })
    }
  }
}
