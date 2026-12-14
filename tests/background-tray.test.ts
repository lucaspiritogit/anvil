import { expect, test, vi } from 'vitest'
import { BackgroundTray } from '../apps/desktop/src/main/background-tray'

function window(visible = true, minimized = false) {
  return {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => minimized),
    isVisible: vi.fn(() => visible),
    restore: vi.fn(),
    show: vi.fn(),
    hide: vi.fn(),
    focus: vi.fn()
  }
}

test('closing the window hides it to the tray and alerts the user', () => {
  const alert = vi.fn()
  const tray = new BackgroundTray({ isQuitting: () => false, alert })
  const target = window()
  const event = { preventDefault: vi.fn() }
  tray.handleClose(target, event)
  expect(event.preventDefault).toHaveBeenCalled()
  expect(target.hide).toHaveBeenCalled()
  expect(alert).toHaveBeenCalledTimes(1)
})

test('closing an already hidden window does not alert again', () => {
  const alert = vi.fn()
  const tray = new BackgroundTray({ isQuitting: () => false, alert })
  tray.handleClose(window(false), { preventDefault: vi.fn() })
  expect(alert).not.toHaveBeenCalled()
})

test('quitting lets the window close without hiding to the tray', () => {
  const alert = vi.fn()
  const tray = new BackgroundTray({ isQuitting: () => true, alert })
  const target = window()
  const event = { preventDefault: vi.fn() }
  tray.handleClose(target, event)
  expect(event.preventDefault).not.toHaveBeenCalled()
  expect(target.hide).not.toHaveBeenCalled()
  expect(alert).not.toHaveBeenCalled()
})

test('reveal restores, shows and focuses the window', () => {
  const tray = new BackgroundTray({ isQuitting: () => false, alert: vi.fn() })
  const target = window(false, true)
  expect(tray.reveal(target)).toBe(true)
  expect(target.restore).toHaveBeenCalled()
  expect(target.show).toHaveBeenCalled()
  expect(target.focus).toHaveBeenCalled()
  expect(tray.reveal(null)).toBe(false)
})
