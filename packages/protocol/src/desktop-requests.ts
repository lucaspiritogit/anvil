import { BROWSER_NAVIGATION_ACTIONS, type BrowserNavigationRequest, type BrowserObservationLayout, type BrowserViewportRequest } from './browser-observation'
import type { ServerTarget } from './server-address'
import { isAnvilRepositoryUrl } from './external-links'

export interface DesktopServerConnectionState {
  target: ServerTarget
  url: string
  remotes?: string[]
}

export interface DesktopMachine {
  id: string
  url: string
  label: string
  local?: boolean
  home?: boolean
}

export interface DesktopRequests {
  'desktop:pick-wallpaper': undefined
  'desktop:pick-project-folder': undefined
  'desktop:read-project-file': { token: string; index: number; offset: number; length: number }
  'desktop:release-project-folder': string
  'desktop:open-path': string
  'desktop:open-chat-url': string
  'desktop:open-pr-url': string
  'desktop:open-login-url': string
  'desktop:open-anvil-url': string
  'desktop:browser-state': string
  'desktop:browser-layout': BrowserObservationLayout
  'desktop:browser-capture': string
  'desktop:browser-viewport': BrowserViewportRequest
  'desktop:browser-navigate': BrowserNavigationRequest
  'desktop:server-target': undefined
  'desktop:set-server-target': ServerTarget
  'desktop:machines': undefined
  'desktop:add-machine': string
  'desktop:remove-machine': string
  'desktop:update-state': undefined
  'desktop:update-check': undefined
  'desktop:update-install': undefined
  'desktop:port-forward': DesktopPortForward
  'desktop:port-stop': { port: number; machineId?: string }
  'desktop:port-open': DesktopPortForward & { path?: string }
}

export interface DesktopPortForward {
  port: number
  token: string
  machineId?: string
}

function portNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

function portRequest(value: unknown, keys: string[], optional: string[] = []): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const input = value as Record<string, unknown>
  return keys.every((key) => key in input) && Object.keys(input).every((key) => keys.includes(key) || optional.includes(key)) && portNumber(input.port)
}

function portForward(value: unknown, withPath = false): boolean {
  if (!portRequest(value, ['port', 'token'], withPath ? ['path', 'machineId'] : ['machineId'])) return false
  if (typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)) return false
  if (value.machineId !== undefined && (typeof value.machineId !== 'string' || !/^[a-f0-9]{16}$/.test(value.machineId))) return false
  return value.path === undefined || (typeof value.path === 'string' && value.path.length <= 4_096 && value.path.startsWith('/') && !value.path.startsWith('//') && !/[\x00-\x20\\]/.test(value.path))
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4_096 && !/[\x00-\x1f]/.test(value)
}

function browserLayout(value: unknown): value is BrowserObservationLayout {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const input = value as Partial<BrowserObservationLayout>
  if (!text(input.taskId) || typeof input.visible !== 'boolean' || !input.bounds || typeof input.bounds !== 'object') return false
  if (Object.keys(input).some((key) => !['taskId', 'visible', 'bounds', 'zoom', 'fit'].includes(key))) return false
  if (input.zoom !== undefined && (typeof input.zoom !== 'number' || !Number.isFinite(input.zoom) || input.zoom < 0.25 || input.zoom > 4)) return false
  if (input.fit !== undefined && typeof input.fit !== 'boolean') return false
  if (Object.keys(input.bounds).some((key) => !['x', 'y', 'width', 'height'].includes(key))) return false
  const validCoordinates = ['x', 'y', 'width', 'height'].every((key) => {
    const coordinate = input.bounds?.[key as keyof BrowserObservationLayout['bounds']]
    return Number.isInteger(coordinate) && coordinate !== undefined && coordinate >= 0 && coordinate <= 10_000
  })
  return validCoordinates && (!input.visible || input.bounds.width >= 1 && input.bounds.height >= 1)
}

function browserViewport(value: unknown): value is BrowserViewportRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const input = value as Partial<BrowserViewportRequest>
  return Object.keys(input).every((key) => ['taskId', 'viewport'].includes(key))
    && Object.keys(input).length === 2
    && text(input.taskId)
    && (input.viewport === 'desktop' || input.viewport === 'mobile')
}

function browserNavigation(value: unknown): value is BrowserNavigationRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const input = value as Partial<BrowserNavigationRequest>
  if (Object.keys(input).some((key) => !['taskId', 'action', 'url', 'machineId'].includes(key))) return false
  if (input.machineId !== undefined && (typeof input.machineId !== 'string' || !/^[a-f0-9]{16}$/.test(input.machineId))) return false
  if (!text(input.taskId) || !BROWSER_NAVIGATION_ACTIONS.includes(input.action as BrowserNavigationRequest['action'])) return false
  return input.action === 'open' ? text(input.url) : input.url === undefined
}

function serverTarget(value: unknown): value is ServerTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const input = value as Partial<ServerTarget>
  const keys = Object.keys(input)
  if (input.mode === 'local') return keys.length === 1 && keys[0] === 'mode'
  return input.mode === 'remote' && keys.length === 2 && keys.includes('mode') && keys.includes('url') && text(input.url)
}

function projectFileRead(value: unknown): value is DesktopRequests['desktop:read-project-file'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const input = value as Partial<DesktopRequests['desktop:read-project-file']>
  return Object.keys(input).length === 4 && Object.keys(input).every((key) => ['token', 'index', 'offset', 'length'].includes(key)) &&
    text(input.token) && Number.isSafeInteger(input.index) && input.index! >= 0 && input.index! < 20_000 &&
    Number.isSafeInteger(input.offset) && input.offset! >= 0 && Number.isSafeInteger(input.length) && input.length! > 0 && input.length! <= 4 * 1024 * 1024
}

export function isDesktopRequest<C extends keyof DesktopRequests>(channel: C, value: unknown): value is DesktopRequests[C] {
  switch (channel) {
    case 'desktop:pick-wallpaper':
    case 'desktop:pick-project-folder':
    case 'desktop:server-target':
    case 'desktop:machines':
    case 'desktop:update-state':
    case 'desktop:update-check':
    case 'desktop:update-install': return value === undefined
    case 'desktop:read-project-file': return projectFileRead(value)
    case 'desktop:browser-layout': return browserLayout(value)
    case 'desktop:browser-viewport': return browserViewport(value)
    case 'desktop:browser-navigate': return browserNavigation(value)
    case 'desktop:set-server-target': return serverTarget(value)
    case 'desktop:open-anvil-url': return isAnvilRepositoryUrl(value)
    case 'desktop:port-forward': return portForward(value)
    case 'desktop:port-open': return portForward(value, true)
    case 'desktop:port-stop': return portRequest(value, ['port'], ['machineId']) && (value.machineId === undefined || (typeof value.machineId === 'string' && /^[a-f0-9]{16}$/.test(value.machineId)))
    default: return text(value)
  }
}
