import type { JSX } from 'react'
import { useCallback, useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { TaskIssueSnapshot } from '@anvil/protocol/types'
import type { TaskInboxGroup } from '@anvil/protocol/task-review'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import type { CenterView } from '../state/store'
import { Icon } from '../icons'
import { cn } from '../ui'
import type { SidebarSessionItem, SidebarTaskItem } from './sidebar-tasks'
import { useMachineNames } from '../hooks/use-machine-names'
import { SidebarTask } from './SidebarTask'
import { taskName } from '../task-name'

const GROUPS: { id: TaskInboxGroup; label: string; tone: string }[] = [
  { id: 'needs-you', label: 'Needs you', tone: 'text-review-text' },
  { id: 'working', label: 'Working', tone: 'text-run-text' },
  { id: 'done', label: 'Done', tone: 'text-dim' }
]

type Row =
  | { kind: 'group'; id: TaskInboxGroup; label: string; tone: string; count: number }
  | { kind: 'task'; item: SidebarTaskItem; compact: boolean; position: number }

interface Props {
  needsYou: SidebarTaskItem[]
  working: SidebarTaskItem[]
  done: SidebarTaskItem[]
  archived: SidebarTaskItem[]
  hasSearch: boolean
  scoped: boolean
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
              session={isSessionTask(task)}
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

export function SidebarSessionList({ sessions, hasSearch, scope, onToggleScope, now, view, onNavigate }: {
  sessions: SidebarSessionItem[]
  hasSearch: boolean
  scope: string | null
  onToggleScope: (taskId: string) => void
  now: number
  view: CenterView
  onNavigate?: () => void
}): JSX.Element {
  const { machineName } = useMachineNames()
  if (!sessions.length) {
    return (
      <p className="px-4 pb-2.5 font-mono text-[11px] text-faint">
        {hasSearch ? 'No matching sessions.' : 'Long-lived chats that start tasks for you.'}
      </p>
    )
  }
  return (
    <ul className="min-h-0 overflow-y-auto overscroll-contain pb-1.5">
      {sessions.map(({ task, project, working, needsYou }, index) => (
        <SidebarTask
          key={task.id}
          task={task}
          machineName={machineName(task.machineId)}
          project={project}
          now={now}
          session
          sessionWorking={working}
          sessionNeedsYou={needsYou}
          scoped={scope === task.id}
          onToggleScope={onToggleScope}
          active={view.kind === 'task' && view.taskId === task.id}
          onNavigate={onNavigate}
          rowProps={{ 'data-task-id': task.id, 'aria-posinset': index + 1, 'aria-setsize': sessions.length, className: 'flow-root' }}
        />
      ))}
    </ul>
  )
}

export function SidebarTaskList({
  needsYou,
  working,
  done,
  archived,
  hasSearch,
  scoped,
  archivedExpanded,
  onToggleArchived,
  snapshots,
  now,
  view,
  onNavigate
}: Props): JSX.Element {
  const { machineName } = useMachineNames()
  const scrollRef = useRef<HTMLDivElement>(null)
  const { rows, total } = useMemo(() => {
    const items = { 'needs-you': needsYou, working, done }
    const rows: Row[] = []
    let position = 0
    for (const group of GROUPS) {
      const groupItems = items[group.id]
      if (!groupItems.length) continue
      rows.push({ kind: 'group', ...group, count: groupItems.length })
      for (const item of groupItems) rows.push({ kind: 'task', item, compact: group.id === 'done', position: ++position })
    }
    return { rows, total: position }
  }, [needsYou, working, done])
  const getItemKey = useCallback((index: number) => {
    const row = rows[index]
    return row.kind === 'group' ? `group:${row.id}` : row.item.task.id
  }, [rows])
  const estimateSize = useCallback((index: number) => {
    const row = rows[index]
    return row.kind === 'group' ? 30 : row.compact ? 32 : 56
  }, [rows])
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize,
    overscan: 3,
    gap: 0
  })

  return (
    <>
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain pb-2.5"
        style={{ overflowAnchor: 'none' }}
      >
        {rows.length > 0 ? (
          <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtual) => {
              const row = rows[virtual.index]
              const style = { transformOrigin: 'top center', transform: `translateY(${virtual.start}px)` }
              if (row.kind === 'group') {
                return (
                  <li
                    key={`group:${row.id}`}
                    ref={virtualizer.measureElement}
                    data-index={virtual.index}
                    data-task-group={row.id}
                    className="absolute left-0 top-0 w-full"
                    style={style}
                  >
                    <h3 className="flex h-[30px] items-end gap-2 px-4 pb-1.5 font-mono text-[11px] font-normal leading-none">
                      <span className={row.tone}>{row.label}</span>
                      <span className="tabular-nums text-faint">{row.count}</span>
                      <span aria-hidden="true" className="mb-1 h-px flex-1 border-t border-dashed border-line-strong" />
                    </h3>
                  </li>
                )
              }
              const { task, project, origin } = row.item
              return (
                <SidebarTask
                  key={task.id}
                  task={task}
                  machineName={machineName(task.machineId)}
                  snapshot={snapshots.get(task.id)}
                  project={project}
                  origin={origin && !scoped ? taskName(origin) : undefined}
                  now={now}
                  compact={row.compact}
                  active={view.kind === 'task' && view.taskId === task.id}
                  onNavigate={onNavigate}
                  rowProps={{
                    ref: virtualizer.measureElement,
                    'data-index': virtual.index,
                    'data-task-id': task.id,
                    'aria-posinset': row.position,
                    'aria-setsize': total,
                    className: 'absolute left-0 top-0 w-full flow-root',
                    style
                  }}
                />
              )
            })}
          </ul>
        ) : archived.length === 0 ? (
          <p className="px-4 py-3 font-mono text-[11px] text-faint">
            {hasSearch ? 'No matching tasks.' : scoped ? 'This session has not started any tasks yet.' : 'No tasks yet.'}
          </p>
        ) : null}
      </div>
      {archived.length > 0 && (
        <section
          aria-label="Archived tasks"
          className={cn(
            'flex shrink-0 flex-col border-t border-line bg-canvas',
            rows.length > 0 ? 'max-h-[45%]' : 'max-h-full'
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
