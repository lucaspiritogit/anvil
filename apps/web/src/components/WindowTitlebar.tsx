import type { JSX, ReactNode } from 'react'
import { DEFAULT_FONT_SIZE, normalizeFontSize } from '@anvil/protocol/appearance'
import { Icon } from '../icons'
import { IS_MAC } from '../keys'
import { useStore } from '../state/store'
import { cn } from '../ui'

const HAS_MAC_WINDOW_CONTROLS = IS_MAC && navigator.userAgent.includes('Electron/')
const ANVIL_ASCII = [
  '  ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄',
  '▀▀█████████████████▀',
  '       ▀▀██████▀▀',
  '         ██████',
  '      ▄▄████████▄▄',
  '      ▀▀▀▀▀▀▀▀▀▀▀▀'
].join('\n')

export function WindowTitlebar({ children, className }: {
  children: ReactNode
  className?: string
}): JSX.Element {
  const fontSize = useStore((state) => state.settings?.fontSize)
  const scale = normalizeFontSize(fontSize) / DEFAULT_FONT_SIZE

  return (
    <header
      style={HAS_MAC_WINDOW_CONTROLS ? { height: 44 / scale } : undefined}
      className={cn('flex h-11 shrink-0 items-center', HAS_MAC_WINDOW_CONTROLS && 'drag-region', className)}
    >
      {HAS_MAC_WINDOW_CONTROLS && (
        <div aria-hidden="true" className="flex h-full shrink-0 items-center justify-center"
          style={{ width: 88 / scale }}>
          <div className="no-drag rounded-md border border-line bg-raised"
            style={{ width: 72 / scale, height: 28 / scale }} />
        </div>
      )}
      <div className="@container/titlebar flex h-full min-w-0 flex-1 items-center px-4"
        style={HAS_MAC_WINDOW_CONTROLS ? { paddingLeft: 12 / scale, paddingRight: 16 / scale } : undefined}>
        {children}
      </div>
    </header>
  )
}

const MODES = [
  { id: 'code', label: 'Code', icon: 'code' },
  { id: 'design', label: 'Design', icon: 'frame' }
] as const

export function ModeSwitch({ className }: { className?: string }): JSX.Element {
  const mode = useStore((state) => state.mode)
  const setMode = useStore((state) => state.setMode)
  return (
    <div role="group" aria-label="Mode" className={cn('mx-2.5 grid shrink-0 grid-cols-2 border border-line-strong bg-void', className)}>
      {MODES.map(({ id, label, icon }) => (
        <button key={id} type="button" aria-pressed={mode === id}
          className={cn(
            'relative flex h-8 items-center justify-center gap-2 text-xs focus-visible:outline focus-visible:outline-accent [&+&]:border-l [&+&]:border-line-strong',
            mode === id
              ? "bg-overlay font-semibold text-fg after:absolute after:-inset-x-px after:-bottom-px after:h-0.5 after:bg-accent after:content-['']"
              : 'font-medium text-dim hover:text-fg'
          )}
          onClick={() => setMode(id)}>
          <Icon icon={icon} size={14} className={mode === id ? 'text-accent' : undefined} />
          {label}
        </button>
      ))}
    </div>
  )
}

export function AnvilBrand(): JSX.Element {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 font-mono text-[11px] font-semibold tracking-[0.14em] text-fg @max-[225px]/titlebar:hidden">
      <span aria-hidden="true" className="whitespace-pre font-mono text-[3px] leading-[3px] font-normal tracking-normal text-accent select-none">{ANVIL_ASCII}</span>
      <span className="@max-[270px]/titlebar:sr-only">ANVIL</span>
    </span>
  )
}
