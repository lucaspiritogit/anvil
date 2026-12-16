import type { JSX } from 'react'
import { Icon } from '../icons'
import { cn } from '../ui'
import { CaffeineToggle, statusIconButton } from './CaffeineToggle'
import type { TerminalDockSummary } from './TerminalDock'

export function StatusBar({ projectName, terminalOpen, terminal, onToggleTerminal }: {
  projectName: string
  terminalOpen: boolean
  terminal: TerminalDockSummary | null
  onToggleTerminal(): void
}): JSX.Element {
  const exit = terminal?.exit
  const sessions = terminal ? `${terminal.sessions} ${terminal.sessions === 1 ? 'session' : 'sessions'}` : ''
  const exitText = exit === undefined ? '' : exit === 0 ? 'exited' : `exit ${exit}`
  const terminalTitle = [terminalOpen ? 'Hide terminal' : 'Open terminal', sessions, exitText].filter(Boolean).join(' · ') + ' (Ctrl+`)'
  return (
    <footer aria-label="Status bar"
      className="relative z-10 flex h-8 shrink-0 items-center gap-0.5 border-t border-line bg-canvas px-1.5 text-dim select-none">
      <span role="img" aria-label={`Active project: ${projectName}`} title={`Active project: ${projectName}`}
        className="grid size-7 shrink-0 place-items-center text-faint">
        <Icon icon="folder" size={14} aria-hidden="true" />
      </span>
      <span className="flex-1" />
      <CaffeineToggle />
      <button type="button" aria-label={terminalOpen ? 'Hide project terminal' : 'Open project terminal'} aria-pressed={terminalOpen}
        title={terminalTitle} onClick={onToggleTerminal} data-terminal-sessions={terminal?.sessions}
        className={cn(statusIconButton, terminalOpen && 'bg-hover text-fg')}>
        <Icon icon="terminal" size={14} aria-hidden="true" />
        {terminal && terminal.sessions > 0 && (
          <span aria-hidden="true" data-testid="terminal-session-badge"
            className={cn('absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-[5px] px-0.5 font-mono text-[10px] leading-none',
              exit !== undefined && exit !== 0 ? 'bg-danger-tint text-danger-text' : 'bg-raised text-dim')}>
            {exit !== undefined && exit !== 0 ? '✕' : terminal.sessions}
          </span>
        )}
      </button>
    </footer>
  )
}
