import { ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { isDesktopRequest, type DesktopRequests } from '@anvil/protocol/desktop-requests'
import { DITHER_KIT_URL, isAnvilRepositoryUrl } from '@anvil/protocol/external-links'
import { isGitHubPullRequestUrl } from '@anvil/protocol/github-repository'

interface TrustedRenderer {
  window: BrowserWindow
  url: string
}

/** Only the configured document may use the desktop bridge. Hash routes are local. */
export function isRendererUrl(value: string, rendererUrl: string): boolean {
  try {
    const url = new URL(value)
    const expected = new URL(rendererUrl)
    url.hash = ''
    expected.hash = ''
    return url.href === expected.href
  } catch {
    return false
  }
}

export function isRendererSender(
  event: IpcMainEvent | IpcMainInvokeEvent,
  window: BrowserWindow | null,
  rendererUrl: string
): boolean {
  if (!window || window.isDestroyed()) return false
  const contents = window.webContents
  return !contents.isDestroyed() && event.sender === contents &&
    event.senderFrame !== null && event.senderFrame === contents.mainFrame &&
    isRendererUrl(event.senderFrame.url, rendererUrl)
}

/** Only desktop operations are registered with Electron. */
export function createDesktopIpc(getRenderers: () => readonly TrustedRenderer[]) {
  return {
    handle<C extends keyof DesktopRequests>(channel: C, listener: (input: DesktopRequests[C]) => unknown): void {
      ipcMain.handle(channel, (event, ...args) => {
        if (!getRenderers().some((renderer) => isRendererSender(event, renderer.window, renderer.url))) {
          throw new Error('Unauthorized IPC sender')
        }
        const input = args[0]
        if (args.length > 1 || !isDesktopRequest(channel, input)) throw new Error('Invalid desktop request')
        return listener(input as DesktopRequests[C])
      })
    }
  }
}

export async function openExternalPullRequest(value: unknown): Promise<void> {
  if (typeof value !== 'string' || !isGitHubPullRequestUrl(value) || new URL(value).href !== value) {
    throw new Error('Invalid GitHub PR URL.')
  }
  try {
    await shell.openExternal(value)
  } catch (error) {
    throw new Error('Could not open the GitHub PR in your browser.', { cause: error })
  }
}

export async function openExternalAnvilUrl(value: unknown): Promise<void> {
  if (!isAnvilRepositoryUrl(value)) throw new Error('Invalid Anvil repository URL.')
  try {
    await shell.openExternal(value)
  } catch (error) {
    throw new Error('Could not open the Anvil repository in your browser.', { cause: error })
  }
}

export async function openExternalLink(value: unknown): Promise<void> {
  const isPullRequest = typeof value === 'string' && isGitHubPullRequestUrl(value)
  const isDitherKit = value === DITHER_KIT_URL
  const isClaudeLogin = typeof value === 'string' && isClaudeLoginUrl(value)
  if (typeof value !== 'string' || (!isPullRequest && !isDitherKit && !isClaudeLogin) || new URL(value).href !== value) {
    throw new Error('Invalid external URL.')
  }
  try {
    await shell.openExternal(value)
  } catch (error) {
    throw new Error('Could not open the external URL in your browser.', { cause: error })
  }
}

export function isDesignFileUrl(value: string, serverUrl: string): boolean {
  try {
    const url = new URL(value)
    const server = new URL(serverUrl)
    return url.protocol === server.protocol && url.host === server.host && !url.username && !url.password &&
      /^(?:\/machines\/[a-f0-9]{16})?\/design-files\//.test(url.pathname)
  } catch {
    return false
  }
}

export function protectRendererWindow(window: BrowserWindow, rendererUrl: string, serverUrl?: string): void {
  const contents = window.webContents
  contents.on('will-navigate', (event, url) => {
    if (!isRendererUrl(url, rendererUrl)) event.preventDefault()
  })
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && serverUrl && isDesignFileUrl(event.url, serverUrl)) return
    if (!event.isMainFrame || !isRendererUrl(event.url, rendererUrl)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
    if (!isMainFrame || !isRendererUrl(url, rendererUrl)) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    void openExternalLink(url).catch((error) => console.warn('External window denied or unavailable:', error.message))
    return { action: 'deny' }
  })
}

export function isClaudeLoginUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && ['claude.ai', 'claude.com', 'platform.claude.com'].includes(url.hostname) &&
      /\/oauth\//.test(url.pathname) && !url.username && !url.password && !url.port && url.href === value
  } catch { return false }
}

export function isCodexLoginUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && ['auth.openai.com', 'auth0.openai.com', 'chatgpt.com'].includes(url.hostname) &&
      !url.username && !url.password && !url.port && url.href === value
  } catch { return false }
}

export async function openExternalCodexLogin(value: string): Promise<void> {
  if (!isCodexLoginUrl(value)) throw new Error('Invalid Codex sign-in URL')
  try { await shell.openExternal(value) }
  catch { throw new Error('Could not open Codex sign-in in your browser') }
}
