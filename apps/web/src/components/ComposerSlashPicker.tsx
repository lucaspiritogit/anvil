import type { JSX } from 'react'
import { useEffect } from 'react'
import type { AgentCommandList } from '@anvil/protocol/agent-commands'
import type { SlashEntry } from '../state/composer-slash-commands'
import { cn } from '../ui'

interface Props {
  id: string
  entries: SlashEntry[]
  selected: number
  loading: boolean
  result: AgentCommandList | null
  query: boolean
  onChoose(entry: SlashEntry): void
  onRetry(): void
  className?: string
}

const BADGE_LABEL: Record<string, string> = { setting: 'Anvil', project: 'Project', user: 'User', plugin: 'Plugin', agent: 'Agent' }

export function ComposerSlashPicker({ id, entries, selected, loading, result, query, onChoose, onRetry, className }: Props): JSX.Element {
  useEffect(() => {
    document.getElementById(`${id}-${selected}`)?.scrollIntoView({ block: 'nearest' })
  }, [id, selected])
  const settings = entries.filter((entry) => entry.kind === 'setting')
  const commands = entries.filter((entry) => entry.kind === 'command')
  const option = (entry: SlashEntry, index: number): JSX.Element => (
    <div key={entry.key} id={`${id}-${index}`} role="option" aria-selected={index === selected}
      aria-label={entry.name} aria-description={entry.description}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onChoose(entry)}
      className={cn('flex cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-hover', index === selected && 'row-selected text-fg')}
    >
      <span className="shrink-0 font-mono text-fg">{entry.name}</span>
      <span className="min-w-0 flex-1 truncate text-dim" title={entry.description}>{entry.description}</span>
      <span data-badge className="shrink-0 border border-line px-1.5 py-px font-mono text-[10px] uppercase tracking-wide text-faint">{BADGE_LABEL[entry.badge] ?? entry.badge}</span>
    </div>
  )
  const heading = 'px-3 pb-1 pt-2 font-mono text-[10px] uppercase tracking-wide text-faint'
  return (
    <div className={cn('border border-line bg-raised text-xs', className ?? 'mx-5 mb-3')} aria-label="Slash commands">
      <div className="flex items-center justify-between border-b border-line px-3 py-2 text-dim">
        <span>Commands · ↑↓ choose · Enter or Tab select · Esc dismiss</span>
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={onRetry} className="ml-3 hover:text-fg">Refresh</button>
      </div>
      <div id={id} role="listbox" aria-label="Slash commands" className="max-h-64 overflow-y-auto pb-1">
        {settings.length > 0 && <div role="group" aria-label="Settings">
          <div role="presentation" className={heading}>Settings</div>
          {settings.map((entry, index) => option(entry, index))}
        </div>}
        {commands.length > 0 && <div role="group" aria-label="Skills & commands">
          <div role="presentation" className={heading}>Skills & commands</div>
          {commands.map((entry, index) => option(entry, settings.length + index))}
        </div>}
      </div>
      {commands.length === 0 && <div className="border-t border-line">
        <div className={heading}>Skills & commands</div>
        {loading && <p role="status" className="px-3 pb-2 text-dim">Loading skills and commands…</p>}
        {!loading && result?.error && <p role="alert" className="px-3 pb-2 text-danger">{result.error}</p>}
        {!loading && result && !result.error && <p role="status" className="px-3 pb-2 text-dim">{query || result.commands.length ? 'No matching skills or commands.' : 'This agent has no skills or commands here.'}</p>}
      </div>}
      {commands.length > 0 && result?.error && <p role="alert" className="border-t border-line px-3 py-2 text-danger">{result.error}</p>}
    </div>
  )
}
