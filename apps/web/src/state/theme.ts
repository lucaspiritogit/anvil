import { create } from 'zustand'

export type Theme = 'dark' | 'light'

const STORAGE_KEY = 'anvil.theme'

function storedTheme(): Theme {
  try { return window.localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark' } catch { return 'dark' }
}

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme
}

export const useTheme = create<{ theme: Theme; setTheme: (theme: Theme) => void }>((set) => ({
  theme: storedTheme(),
  setTheme: (theme) => {
    try { window.localStorage.setItem(STORAGE_KEY, theme) } catch {}
    apply(theme)
    set({ theme })
  }
}))

apply(useTheme.getState().theme)
