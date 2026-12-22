import type { JSX } from 'react'
import { useId } from 'react'
import { Icon, type IconName } from '../icons'
import { useTheme, type Theme } from '../state/theme'
import { cn } from '../ui'
import { SettingRow, SettingsPanel } from './settings-controls'

const THEMES: { id: Theme; label: string; icon: IconName }[] = [
  { id: 'dark', label: 'Dark', icon: 'moon' },
  { id: 'light', label: 'Light', icon: 'sun' }
]

export function ThemeSettings(): JSX.Element {
  const name = useId()
  const theme = useTheme((state) => state.theme)
  const setTheme = useTheme((state) => state.setTheme)
  return (
    <SettingsPanel title="Theme">
      <SettingRow title="Theme" description="Saved on this device.">
        <div role="radiogroup" aria-label="Theme" className="flex rounded-ui-lg bg-canvas p-0.5">
          {THEMES.map(({ id, label, icon }) => (
            <label key={id} className={cn('relative flex h-8 items-center gap-2 rounded-ui-md px-3 text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent',
              theme === id ? 'bg-hover font-medium text-fg' : 'text-dim hover:text-fg')}>
              <input type="radio" name={name} value={id} checked={theme === id} onChange={() => setTheme(id)} className="absolute inset-0 cursor-pointer opacity-0" />
              <Icon icon={icon} size={16} aria-hidden="true" />
              {label}
            </label>
          ))}
        </div>
      </SettingRow>
    </SettingsPanel>
  )
}
