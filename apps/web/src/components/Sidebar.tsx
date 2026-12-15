import type { JSX, ReactNode, RefObject } from 'react'
import { useEffect, useMemo, useState } from 'react'
import type { TaskKind } from '@anvil/protocol/types'
import { Icon, type IconName } from '../icons'
import { useStore } from '../state/store'
import { cn } from '../ui'
import { isShipQueueTask } from './ShipQueue'
import { useSidebarIssueSnapshots } from '../hooks/use-task-issues'
import { SidebarSessionList } from './SidebarTaskList'
import { WorkspacePicker } from './WorkspacePicker'
import { sidebarTasks } from './sidebar-tasks'
import { AnvilBrand, WindowTitlebar } from './WindowTitlebar'

const ICON_BUTTON = 'grid size-8 shrink-0 place-items-center text-dim hover:text-fg hover:bg-hover focus-visible:outline focus-visible:outline-accent'

function SectionHeader({ label, count, newLabel, shortcut, disabled, onNew, children }: {
  label: string
  count: number
  newLabel: string
  shortcut?: string
  disabled: boolean
  onNew: () => void
  children?: ReactNode
}): JSX.Element {
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 pl-4 pr-2">
      <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-soft">{label}</h2>
      <span className="font-mono text-[11px] tabular-nums text-faint">{count}</span>
      {children}
      <button
        type="button"
        className="group ml-auto flex h-7 shrink-0 items-center gap-2 px-1.5 hover:bg-hover disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-accent"
        aria-label={newLabel}
        title={newLabel}
        disabled={disabled}
        onClick={onNew}
      >
        {shortcut && <kbd aria-hidden="true" className="font-mono text-[11px] text-faint">{shortcut}</kbd>}
        <span aria-hidden="true" className="grid size-[18px] shrink-0 place-items-center bg-accent text-canvas group-disabled:bg-overlay group-disabled:text-faint">
          <Icon icon="plus" size={12} />
        </span>
      </button>
    </div>
  )
}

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
  const setSettingsOpen = useStore((state) => state.setSettingsOpen)
  const showAnalytics = useStore((state) => state.showAnalytics)
  const showBoard = useStore((state) => state.showBoard)
  const showShipQueue = useStore((state) => state.showShipQueue)
  const focusTaskComposer = useStore((state) => state.focusTaskComposer)
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed)
  const toggleSidebar = useStore((state) => state.toggleSidebar)
  const [search, setSearch] = useState('')
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    setSearch('')
  }, [workspaceId])

  const query = search.trim().toLowerCase()

  const snapshots = useSidebarIssueSnapshots(Boolean(query))
  const { sessions } = useMemo(() => sidebarTasks({
    workspaceId, projects, tasks, query, snapshots, taskSeenAt
  }), [workspaceId, projects, tasks, query, snapshots, taskSeenAt])
  const reviewCount = useMemo(() => tasks.filter(isShipQueueTask).length, [tasks])
  const scope = view.kind === 'board' ? view.sessionId ?? null : null
  const navigate = (show: () => void): void => {
    show()
    if (mobileNavigation) onNavigate()
  }
  const toggleScope = (taskId: string): void => navigate(() => showBoard(scope === taskId ? undefined : taskId))
  const compose = (kind: TaskKind): void => navigate(() => focusTaskComposer(kind))
  const sidebarHidden = mobileNavigation ? !mobileNavigationOpen : sidebarCollapsed
  const pages: { label: string; icon: IconName; current: boolean; open: () => void }[] = [
    { label: 'Board', icon: 'square-kanban', current: view.kind === 'board', open: () => navigate(() => showBoard()) },
    { label: 'Analytics', icon: 'chart-no-axes-combined', current: view.kind === 'analytics', open: () => navigate(showAnalytics) },
    { label: 'Settings', icon: 'settings', current: false, open: () => navigate(() => setSettingsOpen(true)) }
  ]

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

      <div className="shrink-0 px-2 pt-2 pb-1">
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

      <nav aria-label="Sessions" className="flex min-h-0 flex-1 flex-col">
        <SectionHeader
          label="Sessions"
          count={sessions.length}
          newLabel="New session"
          disabled={!workspaceId}
          onNew={() => compose('session')}
        />
        <SidebarSessionList
          sessions={sessions}
          hasSearch={Boolean(query)}
          scope={scope}
          onToggleScope={toggleScope}
          now={now}
          view={view}
          onNavigate={mobileNavigation ? onNavigate : undefined}
        />
      </nav>

      <div className="mx-2.5 mb-1.5 flex shrink-0 gap-1 border-t border-line pt-2">
        {pages.map((page) => (
          <button
            key={page.label}
            type="button"
            aria-label={page.label}
            title={page.label}
            aria-current={page.current ? 'page' : undefined}
            className={cn('grid size-8 shrink-0 place-items-center hover:bg-hover focus-visible:outline focus-visible:outline-accent',
              page.current ? 'row-selected text-fg' : 'text-dim hover:text-fg', page.label === 'Settings' && 'ml-auto')}
            onClick={page.open}
          >
            <Icon icon={page.icon} size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
      <WorkspacePicker />
    </aside>
  )
}
