import type { JSX } from 'react'
import { useCallback, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { TaskIssueSnapshot } from '@anvil/protocol/types'
import type { CenterView } from '../state/store'
import { Icon } from '../icons'
import { cn } from '../ui'
import type { SidebarTaskItem } from './sidebar-tasks'
import { useMachineNames } from '../hooks/use-machine-names'
import { SidebarTask } from './SidebarTask'

interface Props {
  active: SidebarTaskItem[]
  archived: SidebarTaskItem[]
  hasSearch: boolean
  archivedExpanded: boolean
  onToggleArchived: () => void
  snapshots: Map<string, TaskIssueSnapshot | null>
  now: number
  view: CenterView
  onNavigate?: () => void
}

function SidebarArchivedList({ items, machineName, snapshots, now, view, onNavigate }: {
  items: SidebarTaskItem[]
  machineName: (id?: string) => string
  snapshots: Map<string, TaskIssueSnapshot | null>
  now: number
  view: CenterView
  onNavigate?: () => void
}): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const getItemKey = useCallback((index: number) => items[index].task.id, [items])
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: () => 32,
    overscan: 3,
    gap: 0
  })

  return (
    <div
      id="sidebar-archived-tasks"
      ref={scrollRef}
      className="min-h-0 overflow-y-auto overscroll-contain border-t border-line/60 pb-1"
      style={{ overflowAnchor: 'none' }}
    >
      <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const { task, project } = items[row.index]
          return (
            <SidebarTask
              key={task.id}
              task={task}
              machineName={machineName(task.machineId)}
              snapshot={snapshots.get(task.id)}
              project={project}
              now={now}
              compact
              active={view.kind === 'task' && view.taskId === task.id}
              onNavigate={onNavigate}
              rowProps={{
                ref: virtualizer.measureElement,
                'data-index': row.index,
                'data-task-id': task.id,
                'aria-posinset': row.index + 1,
                'aria-setsize': items.length,
                className: 'absolute left-0 top-0 w-full flow-root',
                style: { transformOrigin: 'top center', transform: `translateY(${row.start}px)` }
              }}
            />
          )
        })}
      </ul>
    </div>
  )
}

export function SidebarTaskList({
  active,
  archived,
  hasSearch,
  archivedExpanded,
  onToggleArchived,
  snapshots,
  now,
  view,
  onNavigate
}: Props): JSX.Element {
  const { machineName } = useMachineNames()
  const scrollRef = useRef<HTMLDivElement>(null)
  const getItemKey = useCallback((index: number) => active[index].task.id, [active])
  const virtualizer = useVirtualizer({
    count: active.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: () => 56,
    overscan: 3,
    gap: 0
  })

  return (
    <>
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain pt-1.5 pb-2.5"
        style={{ overflowAnchor: 'none' }}
      >
        {active.length > 0 ? (
          <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((row) => {
              const { task, project } = active[row.index]
              return (
                <SidebarTask
                  key={task.id}
                  task={task}
                  machineName={machineName(task.machineId)}
                  snapshot={snapshots.get(task.id)}
                  project={project}
                  now={now}
                  compact={false}
                  active={view.kind === 'task' && view.taskId === task.id}
                  onNavigate={onNavigate}
                  rowProps={{
                    ref: virtualizer.measureElement,
                    'data-index': row.index,
                    'data-task-id': task.id,
                    'aria-posinset': row.index + 1,
                    'aria-setsize': active.length,
                    className: 'absolute left-0 top-0 w-full flow-root',
                    style: { transformOrigin: 'top center', transform: `translateY(${row.start}px)` }
                  }}
                />
              )
            })}
          </ul>
        ) : archived.length === 0 ? (
          <p className="px-4 py-3 font-mono text-[11px] text-faint">
            {hasSearch ? 'No matching tasks.' : 'No tasks yet.'}
          </p>
        ) : null}
      </div>
      {archived.length > 0 && (
        <section
          aria-label="Archived tasks"
          className={cn(
            'flex shrink-0 flex-col border-t border-line bg-canvas',
            active.length > 0 ? 'max-h-[45%]' : 'max-h-full'
          )}
        >
          <button
            type="button"
            aria-expanded={archivedExpanded}
            aria-controls="sidebar-archived-tasks"
            onClick={onToggleArchived}
            className="flex min-h-9 w-full shrink-0 items-center gap-2 px-4 font-mono text-[11px] text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            <Icon
              icon="chevron-down"
              size={13}
              className={cn('shrink-0 transition-transform', !archivedExpanded && '-rotate-90')}
              aria-hidden="true"
            />
            <span>Archived</span>
            <span className="tabular-nums">{archived.length}</span>
            <span className="h-px flex-1 border-t border-dashed border-line-strong" />
          </button>
          {archivedExpanded && (
            <SidebarArchivedList
              items={archived}
              machineName={machineName}
              snapshots={snapshots}
              now={now}
              view={view}
              onNavigate={onNavigate}
            />
          )}
        </section>
      )}
    </>
  )
}
