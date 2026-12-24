export type PortForwardCreator = 'agent' | 'user' | 'browser'

export interface PortForward {
  port: number
  taskId?: string
  label?: string
  createdBy: PortForwardCreator
  /** Anvil runs the server itself, so stopping the forward also stops the process. */
  preview?: boolean
  privateUrl?: string
  privateUrlError?: string
}

export interface PortForwardGrant extends PortForward {
  token: string
}

export interface PortExposeRequest {
  port: number
  taskId?: string
  label?: string
  createdBy?: PortForwardCreator
  publish?: boolean
}

export const PORT_FORWARD_PATH = '/port-forward/'
export const PORT_FORWARD_PROTOCOL = 'anvil-tcp'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function loopbackPort(value: string): number | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname)) return undefined
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined
}
