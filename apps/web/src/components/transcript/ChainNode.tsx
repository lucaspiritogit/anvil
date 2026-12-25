import type { JSX } from 'react'
import { Icon } from '../../icons'
import { cn } from '../../ui'
import type { StepKind } from '../output-steps'

export type ChainLinks = { up: boolean; down: boolean }

const KIND_ICON = {
  read: 'file-text', search: 'search', edit: 'pencil', shell: 'terminal', mcp: 'plug', tool: 'wrench', think: 'brain', result: 'file-text',
  system: 'info', error: 'circle-alert', note: 'triangle-alert', msg: 'info'
} as const satisfies Record<StepKind, string>

const PLAIN: ReadonlySet<StepKind | undefined> = new Set(['think', 'system', 'error', 'note', undefined])

export function ChainNode({ kind, state, up, down }: ChainLinks & { kind?: StepKind; state: 'done' | 'running' | 'failed' }): JSX.Element {
  return <>
    {up && <span aria-hidden="true" className="chain-rail chain-rail-up absolute -top-0.5 left-[9px] h-1.5 w-px bg-line-strong" />}
    {down && <span aria-hidden="true" className="chain-rail absolute bottom-0 left-[9px] top-6 w-px bg-line-strong" />}
    <span data-step-state={state} className={cn('chain-node absolute left-0 top-[4.5px] grid size-[19px] place-items-center rounded-[6px]',
      !PLAIN.has(kind) && 'bg-overlay',
      state === 'failed' ? 'bg-danger/14 text-danger-text' : state === 'running' ? 'text-run' : kind === 'note' ? 'text-warn' : 'text-dim')}>
      <Icon icon={kind ? KIND_ICON[kind] : 'ellipsis'} size={12} aria-hidden={kind === 'error' ? undefined : 'true'} aria-label={kind === 'error' ? 'Error' : undefined} />
    </span>
  </>
}
