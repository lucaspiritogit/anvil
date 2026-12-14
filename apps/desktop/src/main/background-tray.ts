export interface TrayWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  isVisible(): boolean
  restore(): void
  show(): void
  hide(): void
  focus(): void
}

export interface TrayCloseEvent {
  preventDefault(): void
}

export interface BackgroundTrayOptions {
  isQuitting(): boolean
  alert(): void
}

export const trayAlertTitle = 'Anvil is still running'
export const trayAlertBody = 'Anvil moved to the system tray so your agents and server keep running. Use the tray icon to reopen or quit Anvil.'

export class BackgroundTray {
  constructor(private readonly options: BackgroundTrayOptions) {}

  handleClose(window: TrayWindow, event: TrayCloseEvent): void {
    if (this.options.isQuitting()) return
    event.preventDefault()
    if (window.isDestroyed()) return
    const wasVisible = window.isVisible()
    window.hide()
    if (wasVisible) this.options.alert()
  }

  reveal(window: TrayWindow | null | undefined): boolean {
    if (!window || window.isDestroyed()) return false
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    return true
  }
}
