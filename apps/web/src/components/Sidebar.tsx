import type { JSX, RefObject } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_KEYBINDINGS, formatAccelerator, parseAccelerator } from '@anvil/protocol/keybindings'
import { Icon } from '../icons'
import { IS_MAC } from '../keys'
import { useStore } from '../state/store'
import { cn } from '../ui'
import { isShipQueueTask } from './ShipQueue'
import { useSidebarIssueSnapshots } from '../hooks/use-task-issues'
import { SidebarTaskList } from './SidebarTaskList'
import { WorkspacePicker } from './WorkspacePicker'
import { sidebarTasks } from './sidebar-tasks'
import { AnvilBrand, ModeSwitch, WindowTitlebar } from './WindowTitlebar'
import { DesignSidebar } from './design/DesignSidebar'

const ICON_BUTTON = 'grid size-8 shrink-0 place-items-center text-dim hover:text-fg hover:bg-hover focus-visible:outline focus-visible:outline-accent'

export function Sidebar({ mobileNavigation, mobileNavigationOpen,
  mobileNavigationCloseRef, onCloseMobileNavigation, onNavigate }: {
  mobileNavigation: boolean
  mobileNavigationOpen: boolean
  mobileNavigationCloseRef: RefObject<HTMLButtonElement | null>
  onCloseMobileNavigation: () => void
  onNavigate: () => void
}): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const projects = useStore((state) => state.projects)
  const tasks = useStore((state) => state.tasks)
  const taskSeenAt = useStore((state) => state.taskSeenAt)
  const view = useStore((state) => state.view)
  const mode = useStore((state) => state.mode)
  const setSettingsOpen = useStore((state) => state.setSettingsOpen)
  const showAnalytics = useStore((state) => state.showAnalytics)
  const showShipQueue = useStore((state) => state.showShipQueue)
  const focusTaskComposer = useStore((state) => state.focusTaskComposer)
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed)
  const toggleSidebar = useStore((state) => state.toggleSidebar)
  const newTaskShortcut = useStore((state) => state.settings?.keybindings.focusTaskComposer) ?? DEFAULT_KEYBINDINGS.focusTaskComposer
  const [search, setSearch] = useState('')
  const [archivedExpanded, setArchivedExpanded] = useState(false)
  const [archivedCollapsedInSearch, setArchivedCollapsedInSearch] = useState(false)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    setSearch('')
    setArchivedExpanded(false)
    setArchivedCollapsedInSearch(false)
  }, [workspaceId])

  const query = search.trim().toLowerCase()

  useEffect(() => {
    setArchivedCollapsedInSearch(false)
  }, [query])

  const isArchivedExpanded = query ? !archivedCollapsedInSearch : archivedExpanded
  const snapshots = useSidebarIssueSnapshots(Boolean(query) || isArchivedExpanded)
  const { active, archived } = useMemo(() => sidebarTasks({
    workspaceId, projects, tasks, query, snapshots, taskSeenAt
  }), [workspaceId, projects, tasks, query, snapshots, taskSeenAt])
  const reviewCount = useMemo(() => tasks.filter(isShipQueueTask).length, [tasks])
  const listKey = JSON.stringify([workspaceId, search])
  const sidebarHidden = mobileNavigation ? !mobileNavigationOpen : sidebarCollapsed
  const toggleArchived = (): void => {
    if (query) setArchivedCollapsedInSearch((previous) => !previous)
    else setArchivedExpanded((previous) => !previous)
  }

  if (mode === 'design') return <DesignSidebar />
  return (
    <aside
      id="task-sidebar"
      aria-label="Task sidebar"
      className={cn(
        'flex flex-col w-[304px] min-h-0 bg-canvas border-r border-line',
        'max-[700px]:fixed max-[700px]:inset-y-0 max-[700px]:left-0 max-[700px]:z-30 max-[700px]:max-w-[calc(100vw-48px)] max-[700px]:shadow-2xl',
        'transition-transform duration-[180ms] ease-[ease] motion-reduce:transition-none',
        sidebarHidden && '-translate-x-full'
      )}
      inert={sidebarHidden}
      aria-hidden={sidebarHidden || undefined}
    >
      <WindowTitlebar className="relative">
        <AnvilBrand />
        {reviewCount > 0 && (
          <button
            type="button"
            aria-label={`${reviewCount} ${reviewCount === 1 ? 'task' : 'tasks'} ready to ship`}
            title={`${reviewCount} ${reviewCount === 1 ? 'task' : 'tasks'} ready to ship. Open the ship queue.`}
            className="no-drag ml-auto inline-flex h-[18px] shrink-0 items-center gap-1 bg-review px-1.5 font-mono text-[11px] font-semibold text-canvas hover:brightness-110 focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => { showShipQueue(); if (mobileNavigation) onNavigate() }}
          >
            <span aria-hidden="true">◆</span>
            {reviewCount}
          </button>
        )}
        <button
          ref={mobileNavigation ? mobileNavigationCloseRef : undefined}
          className={cn(ICON_BUTTON, 'no-drag', reviewCount > 0 ? 'ml-1' : 'ml-auto')}
          aria-label={mobileNavigation ? 'Close navigation' : 'Collapse sidebar'}
          title={mobileNavigation ? 'Close navigation' : 'Collapse sidebar'}
          aria-controls="task-sidebar"
          aria-expanded={true}
          onClick={mobileNavigation ? onCloseMobileNavigation : toggleSidebar}
        >
          <Icon icon={mobileNavigation ? 'x' : 'arrow-left-to-line'} size={18} aria-hidden="true" />
        </button>
      </WindowTitlebar>
      <ModeSwitch />

      <div className="flex shrink-0 flex-col gap-0.5 px-2 pt-2 pb-2">
        <button
          className="group flex h-8 shrink-0 items-center gap-2.5 px-2 text-xs font-medium text-fg hover:bg-hover disabled:text-faint focus-visible:outline-2 focus-visible:outline-accent"
          aria-label="New task"
          title="New task"
          disabled={!workspaceId}
          onClick={() => { focusTaskComposer(); if (mobileNavigation) onNavigate() }}
        >
          <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center bg-accent text-canvas group-disabled:bg-overlay group-disabled:text-faint">
            <Icon icon="plus" size={12} />
          </span>
          New task
          {parseAccelerator(newTaskShortcut) && (
            <kbd aria-hidden="true" className="ml-auto font-mono text-[11px] font-normal text-faint">
              {formatAccelerator(newTaskShortcut, IS_MAC)}
            </kbd>
          )}
        </button>
        <div className="group flex h-8 items-center gap-2.5 px-2 text-dim hover:bg-hover focus-within:bg-hover focus-within:text-fg">
          <Icon icon="search" size={14} className="shrink-0" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search tasks"
            placeholder="Search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape' && search) { event.preventDefault(); setSearch('') } }}
            className="w-full min-w-0 bg-transparent text-xs text-fg placeholder:text-dim outline-none [&::-webkit-search-cancel-button]:appearance-none"
          />
          {search ? (
            <button className="text-dim hover:text-fg" aria-label="Clear search" onClick={() => setSearch('')}>
              <Icon icon="x" size={14} aria-hidden="true" />
            </button>
          ) : (
            <kbd aria-hidden="true" className="font-mono text-[11px] text-faint opacity-0 transition-opacity group-hover:opacity-100">/</kbd>
          )}
        </div>
      </div>

      <nav aria-label="Tasks" className="flex flex-1 min-h-0 flex-col">
        <SidebarTaskList
          key={listKey}
          active={active}
          archived={archived}
          hasSearch={Boolean(query)}
          archivedExpanded={isArchivedExpanded}
          onToggleArchived={toggleArchived}
          snapshots={snapshots}
          now={now}
          view={view}
          onNavigate={mobileNavigation ? onNavigate : undefined}
        />
      </nav>

      <div className="mx-2.5 mb-1.5 flex shrink-0 gap-1 border-t border-line pt-2">
        <button
          aria-current={view.kind === 'analytics' ? 'page' : undefined}
          className={cn('flex h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs hover:bg-hover focus-visible:outline focus-visible:outline-accent',
            view.kind === 'analytics' ? 'row-selected text-fg' : 'text-dim hover:text-fg')}
          onClick={() => { showAnalytics(); if (mobileNavigation) onNavigate() }}
        >
          <Icon icon="chart-no-axes-combined" size={16} className="shrink-0" aria-hidden="true" />
          <span className="truncate">Analytics</span>
        </button>
        <button
          className="flex h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent"
          onClick={() => { if (mobileNavigation) onNavigate(); setSettingsOpen(true) }}
        >
          <Icon icon="settings" size={16} className="shrink-0" aria-hidden="true" />
          <span className="truncate">Settings</span>
        </button>
      </div>
      <WorkspacePicker />
    </aside>
  )
}
