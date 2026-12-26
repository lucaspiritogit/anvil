import { serve, type HttpBindings, type ServerType } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { HTTPException } from 'hono/http-exception'
import { connect, type Socket } from 'node:net'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { PORT_FORWARD_PATH, PORT_FORWARD_PROTOCOL } from '@anvil/protocol/ports'
import { decodeRpcInput } from '@anvil/protocol/rpc-codec'
import type { HandlerContext } from './handler-registry'

export interface HttpRuntime {
  invoke(channel: string, input?: unknown, context?: HandlerContext): unknown
  subscribeAll(listener: (channel: string, payload: unknown) => void): () => void
  taskMedia?(token: string, taskId: string, mediaId: string): TaskMediaResponse | Promise<TaskMediaResponse>
}

export type TaskMediaResponse = { bytes: Uint8Array; mimeType: string } | 'unauthorized' | 'expired' | undefined

export interface HttpPortForwards {
  verify(port: number, token: string | undefined): '127.0.0.1' | '::1' | undefined
  has(port: number): boolean
  track(port: number, ...sockets: Socket[]): boolean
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

export function createAnvilHttpServer(runtime: HttpRuntime, options: {
  version: string
  build?: string
  rendererOrigin?: string
  rendererDirectory?: string
  endpointId?: string
  externalOrigin?: string
  portForwards?: HttpPortForwards
  isReady?(): boolean
}) {
  const app = new Hono<{ Bindings: HttpBindings }>()
  const clients = new Set<EventClient>()
  const tunnels = new Set<Duplex>()
  const encoder = new TextEncoder()
  const activeRequests = new Set<AbortController>()
  let boundHost: '127.0.0.1' | undefined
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
    if (!allowedHost(context.req.header('host'), context.env.incoming.socket, options.externalOrigin)) {
      throw new HTTPException(403, { message: 'Invalid Host header' })
    }
    const origin = context.req.header('origin')
    if (origin !== undefined) {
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
  app.get('/health', (context) => context.json({
    ok: true,
    service: 'anvil',
    version: options.version,
    build: options.build ?? options.version,
    ready: options.isReady?.() ?? true
  }, 200, options.endpointId ? { 'X-Anvil-Endpoint': options.endpointId } : {}))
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
      const request = new AbortController()
      activeRequests.add(request)
      context.env.outgoing.once('close', () => {
        activeRequests.delete(request)
        if (!context.env.outgoing.writableFinished) request.abort()
      })
      const deferred: Array<() => void | Promise<void>> = []
      const result = await runtime.invoke(body.channel, input, {
        deferUntilResponse: (action) => { deferred.push(action) },
        remoteAddress: getConnInfo(context).remote.address,
        signal: request.signal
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

  const start = async (port: number): Promise<number> => {
    const host = '127.0.0.1'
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
    boundHost = host
    return address.port
  }
  const stop = async (): Promise<void> => {
    for (const request of activeRequests) request.abort()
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
        const actualPort = await start(port)
        return `http://127.0.0.1:${actualPort}`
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
