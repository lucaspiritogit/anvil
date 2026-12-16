import type { JSX, ReactNode } from 'react'
import type { DeliveryStatus, Task } from '@anvil/protocol/types'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { cn, deliveryTone, dot, statusTone } from '../../ui'
import { AsciiField } from '../AsciiField'
import { StatusGlyph } from '../StatusGlyph'
import { taskName } from '../../task-name'
import { LineStats } from './ChangesFileList'
import { latestStep, type ChangesEmptyState as EmptyStateKind } from './review-state'

const STATE_WRAP = 'flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center'

export function LiveIndicator({ label, className }: { label: string; className?: string }): JSX.Element {
  return (
    <div role="status" aria-live="polite" className={cn('flex flex-col items-center gap-2', className)}>
      <div aria-hidden="true" className="relative h-9 w-40 overflow-hidden">
        <AsciiField />
      </div>
      <span className="flex items-center gap-2 font-mono text-[12px] text-run-text">
        <StatusGlyph glyph="running" className="text-run" />
        <span>{label}</span>
      </span>
    </div>
  )
}

function Heading({ children, tone = 'text-fg' }: { children: ReactNode; tone?: string }): JSX.Element {
  return <p className={cn('text-[14px] font-medium', tone)}>{children}</p>
}

function Dimmed({ text }: { text: string }): JSX.Element {
  return <p title={text} className="line-clamp-3 max-w-[60ch] whitespace-pre-wrap break-words text-[12.5px] leading-5 text-dim [overflow-wrap:anywhere]">{text}</p>
}

export function FailureNote({ task }: { task: Task }): JSX.Element {
  const error = (task.error ?? task.deliveryError)?.trim()
  return (
    <div role="alert" className="border-b border-line px-4 py-3">
      <p className={cn('flex items-center gap-1.5 text-[13.5px] font-medium', task.status === 'cancelled' ? 'text-dim' : 'text-danger-text')}>
        <Icon icon={task.status === 'cancelled' ? 'p-stop' : task.status === 'pending' ? 'p-clock' : 'p-warn'} size={14} aria-hidden="true" />
        {task.status === 'cancelled' ? 'Cancelled' : task.status === 'pending' ? 'Paused' : 'Failed'}
      </p>
      {error && <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-[18px] text-danger-text [overflow-wrap:anywhere]">{error}</pre>}
    </div>
  )
}

function SessionChildren({ children, deliveryLabels }: { children: Task[]; deliveryLabels: Record<DeliveryStatus, string> }): JSX.Element {
  const openTask = useStore((s) => s.openTask)
  if (children.length === 0) return <div className={STATE_WRAP}>
    <Icon icon="p-inbox" size={16} aria-hidden="true" className="text-faint" />
    <Heading tone="text-soft">No child task has changes yet.</Heading>
  </div>
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <p className="border-b border-line px-4 py-2 text-xs text-dim">Changes in child tasks</p>
      <ul aria-label="Child tasks with changes">
        {children.map((child) => (
          <li key={child.id} className="border-b border-line">
            <button
              type="button"
              aria-label={`Open changes: ${taskName(child)}`}
              className="flex w-full min-w-0 items-center gap-3 rounded-ui-md px-4 py-2.5 text-left transition-colors duration-[120ms] hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              onClick={() => void openTask(child.id, 'changes')}
            >
              <span className={dot(child.status)} />
              <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg" title={taskName(child)}>{taskName(child)}</span>
              <span className="flex shrink-0 items-center gap-2 text-[12px] text-dim">
                <span className="tabular-nums">{child.filesChanged} file{child.filesChanged === 1 ? '' : 's'}</span>
                <LineStats additions={child.additions} deletions={child.deletions} />
              </span>
              <span className={cn('w-28 shrink-0 truncate text-right text-[12px] @max-[520px]/changes:hidden', deliveryTone(child.deliveryStatus))}>
                {deliveryLabels[child.deliveryStatus]}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ChangesEmptyState({ state, task, children, deliveryLabels }: {
  state: Exclude<EmptyStateKind, 'diff'>
  task: Task
  children: Task[]
  deliveryLabels: Record<DeliveryStatus, string>
}): JSX.Element {
  const event = useStore((s) => state === 'running' ? s.eventsByTask[task.id]?.at(-1) : undefined)
  const lastMessage = task.lastMessage?.trim()
  switch (state) {
    case 'session':
      return <SessionChildren children={children} deliveryLabels={deliveryLabels} />
    case 'running': {
      const step = latestStep(task, event)
      return (
        <div className={STATE_WRAP}>
          <LiveIndicator label={step.label} />
          {step.detail && <Dimmed text={step.detail} />}
        </div>
      )
    }
    case 'idle':
      return <div className={STATE_WRAP}>
        <span className="flex items-center gap-2 text-[14px] text-soft">
          <Icon icon="p-clock" size={16} aria-hidden="true" className={statusTone('pending')} />
          <span>Queued</span>
        </span>
      </div>
    case 'no_changes':
      return <div className={STATE_WRAP}>
        <span className="flex items-center gap-2 text-[14px] font-medium text-fg">
          <Icon icon="p-check" size={16} aria-hidden="true" className="text-ok" />
          <span>No code changes.</span>
        </span>
        {lastMessage && <Dimmed text={lastMessage} />}
      </div>
    case 'failed':
      return <div className="flex flex-1 flex-col">
        <FailureNote task={task} />
        <p className="px-4 py-3 text-[12.5px] text-dim">No partial changes.</p>
      </div>
    case 'unavailable':
      return <div className={STATE_WRAP}>
        <Icon icon="p-inbox" size={16} aria-hidden="true" className="text-faint" />
        <Heading tone="text-soft">{deliveryLabels[task.deliveryStatus]}</Heading>
      </div>
  }
}
