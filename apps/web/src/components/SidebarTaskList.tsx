import type { JSX } from 'react'
import { useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { TaskIssueSnapshot } from '@anvil/protocol/types'
import type { CenterView } from '../state/store'
import { Icon } from '../icons'
import { cn } from '../ui'
import type { SidebarTaskEntry } from './sidebar-task-projects'
import { SidebarTask } from './SidebarTask'
import { ProjectAvatar } from './ProjectAvatar'
import { ProjectContextMenu, type ProjectMenuState } from './ProjectContextMenu'

interface Props {
  entries: SidebarTaskEntry[]
  snapshots: Map<string, TaskIssueSnapshot | null>
  now: number
  view: CenterView
  activeProjectId: string | null
  onSelectProject: (projectId: string) => void
  onToggleProject: (projectId: string, expanded: boolean) => void
  onToggleSettled: (groupId: string, expanded: boolean) => void
  onNavigate?: () => void
}

export function SidebarTaskList({ entries, snapshots, now, view, activeProjectId, onSelectProject, onToggleProject, onToggleSettled, onNavigate }: Props): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null)
  const getItemKey = useCallback((index: number) => entries[index].key, [entries])
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: (index) => {
      const entry = entries[index]
      if (entry.kind !== 'task') return entry.kind === 'empty' ? 44 : 36
      const { task, compact } = entry
      return compact ? 36 + (snapshots.get(task.id)?.children.length ?? 0) * 32 : 64
    },
    overscan: 3,
    gap: 0
  })

  return (
    <div ref={scrollRef} className="min-h-0 overflow-y-auto overscroll-contain pb-1" style={{ overflowAnchor: 'none' }}>
      <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const entry = entries[row.index]
          const rowProps = {
            ref: virtualizer.measureElement,
            'data-index': row.index,
            'aria-posinset': row.index + 1,
            'aria-setsize': entries.length,
            className: 'absolute left-0 top-0 w-full flow-root',
            style: { transformOrigin: 'top center', transform: `translateY(${row.start}px)` }
          }
          if (entry.kind === 'task') {
            const { task, project, compact } = entry
            return <SidebarTask key={entry.key} task={task} snapshot={snapshots.get(task.id)} project={project}
              now={now} compact={compact} active={view.kind === 'task' && view.taskId === task.id}
              onNavigate={onNavigate}
              rowProps={{ ...rowProps, 'data-task-id': task.id }} />
          }
          if (entry.kind === 'project') {
            const { project, expanded, taskCount } = entry
            return <li key={entry.key} {...rowProps}>
              <div className={cn('flex min-h-9 items-center px-2 pt-1 font-mono text-[11px] tracking-[0.12em]', activeProjectId === project.id ? 'text-fg' : 'text-dim')}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  const bounds = event.currentTarget.getBoundingClientRect()
                  setProjectMenu({ project, x: event.clientX || bounds.left, y: event.clientY || bounds.bottom })
                }}>
                <button type="button" aria-label={`${expanded ? 'Collapse' : 'Expand'} project: ${project.name}`}
                  aria-expanded={expanded} onClick={() => onToggleProject(project.id, expanded)}
                  className="grid size-7 shrink-0 place-items-center hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent">
                  <Icon icon="chevron-down" size={12} className={cn('transition-transform', !expanded && '-rotate-90')} aria-hidden="true" />
                </button>
                <button type="button" aria-label={`Select project: ${project.name}`}
                  aria-current={activeProjectId === project.id && view.kind === 'home' ? 'page' : undefined}
                  onClick={() => onSelectProject(project.id)} title={project.path}
                  className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-1 pr-2 text-left hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent">
                  <ProjectAvatar project={project} />
                  <span className="min-w-0 flex-1 truncate font-medium uppercase">{project.name}</span>
                  <span className="shrink-0 text-[11px] text-dim tabular-nums">{taskCount}</span>
                </button>
              </div>
            </li>
          }
          if (entry.kind === 'settled') {
            return <li key={entry.key} {...rowProps}>
              <button type="button" aria-label={entry.project ? `Archived tasks in ${entry.project.name}` : 'Archived tasks with no project'}
                aria-expanded={entry.expanded} onClick={() => onToggleSettled(entry.groupId, entry.expanded)}
                className="flex min-h-9 w-full items-center gap-2 px-4 font-mono text-[11px] text-faint hover:text-fg focus-visible:outline focus-visible:outline-accent">
                <Icon icon="chevron-down" size={13} className={cn('transition-transform', !entry.expanded && '-rotate-90')} aria-hidden="true" />
                <span>Archived</span>
                <span className="text-faint">{entry.taskCount}</span>
                <span className="h-px flex-1 border-t border-dashed border-line-strong" />
              </button>
            </li>
          }
          return <li key={entry.key} {...rowProps}><p className="px-4 py-3 font-mono text-[11px] text-faint">{entry.message}</p></li>
        })}
      </ul>
      {projectMenu && createPortal(<ProjectContextMenu key={projectMenu.project.id} menu={projectMenu} onClose={() => setProjectMenu(null)} />, document.body)}
    </div>
  )
}
