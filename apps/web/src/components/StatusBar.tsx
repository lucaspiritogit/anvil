import type { JSX } from 'react'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { cn } from '../ui'
import { CaffeineToggle, statusIconButton } from './CaffeineToggle'
import type { TerminalDockSummary } from './TerminalDock'

export function StatusBar({ terminalOpen, terminal, onToggleTerminal }: {
  terminalOpen: boolean
  terminal: TerminalDockSummary | null
  onToggleTerminal(): void
}): JSX.Element {
  const exit = terminal?.exit
  const sessions = terminal ? `${terminal.sessions} ${terminal.sessions === 1 ? 'session' : 'sessions'}` : ''
  const exitText = exit === undefined ? '' : exit === 0 ? 'exited' : `exit ${exit}`
  const terminalTitle = [terminalOpen ? 'Hide terminal' : 'Open terminal', sessions, exitText].filter(Boolean).join(' · ') + ' (Ctrl+`)'
  return (
    <div role="toolbar" aria-label="Workspace tools" className="no-drag flex shrink-0 items-center gap-0.5 text-dim select-none">
      <CaffeineToggle />
      <button type="button" aria-label={terminalOpen ? 'Hide project terminal' : 'Open project terminal'} aria-pressed={terminalOpen}
        title={terminalTitle} onClick={onToggleTerminal} data-terminal-sessions={terminal?.sessions}
        className={cn(statusIconButton, terminalOpen && 'bg-selected text-fg')}>
        <Icon icon={FEATURE_ICON.terminal} size={15} aria-hidden="true" />
        {terminal && terminal.sessions > 0 && (
          <span aria-hidden="true" data-testid="terminal-session-badge"
            className={cn('absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-ui-xs px-0.5 font-mono text-[10px] leading-none',
              exit !== undefined && exit !== 0 ? 'bg-danger-tint text-danger-text' : 'bg-overlay text-dim')}>
            {exit !== undefined && exit !== 0 ? '✕' : terminal.sessions}
          </span>
        )}
      </button>
    </div>
  )
}
