import type { JSX, ReactNode } from 'react'
import { DEFAULT_FONT_SIZE, normalizeFontSize } from '@anvil/protocol/appearance'
import { IS_MAC } from '../keys'
import { useStore } from '../state/store'
import { cn } from '../ui'

const HAS_MAC_WINDOW_CONTROLS = IS_MAC && navigator.userAgent.includes('Electron/')

export function WindowTitlebar({ children, className, controls = true, inset = 'px-4' }: {
  children: ReactNode
  className?: string
  controls?: boolean
  inset?: string
}): JSX.Element {
  const fontSize = useStore((state) => state.settings?.fontSize)
  const scale = normalizeFontSize(fontSize) / DEFAULT_FONT_SIZE

  return (
    <header
      style={HAS_MAC_WINDOW_CONTROLS ? { height: 44 / scale } : undefined}
      className={cn('flex h-11 shrink-0 items-center', HAS_MAC_WINDOW_CONTROLS && 'drag-region', className)}
    >
      {HAS_MAC_WINDOW_CONTROLS && controls && (
        <div aria-hidden="true" className="h-full shrink-0" style={{ width: 76 / scale }} />
      )}
      <div className={cn('flex h-full min-w-0 flex-1 items-center', inset)}
        style={HAS_MAC_WINDOW_CONTROLS && controls ? { paddingLeft: 8 / scale, paddingRight: 8 / scale } : undefined}>
        {children}
      </div>
    </header>
  )
}

export function AnvilBrand(): JSX.Element {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-[13px] font-semibold tracking-[-0.01em] text-fg">
      <svg aria-hidden="true" viewBox="0 0 9 7" width="16" height="12.5" shapeRendering="crispEdges" className="shrink-0">
        <path fill="currentColor" d="M1 0h3v1H1zM0 1h1v6H0zM4 1h1v6H4zM1 3h3v1H1z" />
        <rect x="6" width="3" height="7" className="fill-accent" />
      </svg>
      <span>Anvil</span>
    </span>
  )
}
