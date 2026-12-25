import type { JSX, RefObject } from 'react'
import { Icon } from '../icons'
import { StatusBar } from './StatusBar'
import type { TerminalDockSummary } from './TerminalDock'
import { WindowTitlebar } from './WindowTitlebar'
import { WorkspaceTabs } from './WorkspaceTabs'

export function WorkspaceBar({ mobileNavigation, navigationOpen, navigationHidden, navigationButtonRef, onToggleNavigation, terminalOpen, terminal, onToggleTerminal }: {
  mobileNavigation: boolean
  navigationOpen: boolean
  navigationHidden: boolean
  navigationButtonRef: RefObject<HTMLButtonElement | null>
  onToggleNavigation: () => void
  terminalOpen: boolean
  terminal: TerminalDockSummary | null
  onToggleTerminal: () => void
}): JSX.Element {
  const label = mobileNavigation ? 'Open navigation' : 'Expand sidebar'
  return (
    <WindowTitlebar controls={navigationHidden} inset="px-1">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {navigationHidden && <button ref={navigationButtonRef} type="button" aria-label={label} title={label}
          aria-controls="task-sidebar" aria-expanded={navigationOpen} onClick={onToggleNavigation}
          className="no-drag grid size-7 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-selected/50 hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
          <Icon icon="arrow-right-to-line" size={15} aria-hidden="true" />
        </button>}
        <WorkspaceTabs />
        <StatusBar terminalOpen={terminalOpen} terminal={terminal} onToggleTerminal={onToggleTerminal} />
      </div>
    </WindowTitlebar>
  )
}
