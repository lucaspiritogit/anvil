import type { JSX, RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon, type IconName } from '../icons'
import { useStore } from '../state/store'
import { cn } from '../ui'
import { isShipQueueTask } from './ShipQueue'
import { useSidebarIssueSnapshots } from '../hooks/use-task-issues'
import { SidebarTreeList } from './SidebarTaskList'
import { WorkspacePicker } from './WorkspacePicker'
import { SIDEBAR_FILTERS, normalizeSidebarQuery, sidebarTree, type SidebarFilter } from './sidebar-grouping'
import { AnvilBrand, WindowTitlebar } from './WindowTitlebar'

const ICON_BUTTON = 'grid size-8 shrink-0 place-items-center text-dim hover:text-fg hover:bg-hover focus-visible:outline focus-visible:outline-accent'
const COLLAPSED_KEY = 'anvil.sidebar.collapsedSessions'

function readCollapsed(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

function QuietSearch({ value, onChange }: { value: string; onChange: (value: string) => void }): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const engaged = focused || value !== ''
  return (
    <div className="flex h-8 min-w-0 flex-1 items-center">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        title="Search sessions and tasks (/)"
        className={cn('grid size-8 shrink-0 place-items-center hover:text-fg', engaged ? 'text-soft' : 'text-faint')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => inputRef.current?.focus()}
      >
        <Icon icon="search" size={14} aria-hidden="true" />
      </button>
      <input
        ref={inputRef}
        type="search"
        aria-label="Search tasks"
        title={engaged ? undefined : 'Search sessions and tasks (/)'}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          onChange('')
          event.currentTarget.blur()
        }}
        className={cn(
          'h-8 min-w-0 flex-1 bg-transparent text-[13.5px] text-fg caret-accent outline-none [&::-webkit-search-cancel-button]:appearance-none',
          !engaged && 'cursor-pointer'
        )}
      />
      {value && (
        <button type="button" className="grid size-7 shrink-0 place-items-center text-faint hover:text-fg" aria-label="Clear search" title="Clear search" onClick={() => { onChange(''); inputRef.current?.focus() }}>
          <Icon icon="x" size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function FilterTabs({ filter, counts, onChange }: { filter: SidebarFilter; counts: Record<SidebarFilter, number>; onChange: (filter: SidebarFilter) => void }): JSX.Element {
  return (
    <div role="tablist" aria-label="Filter sessions and tasks" className="flex shrink-0 gap-0.5 px-2 pb-1.5">
      {SIDEBAR_FILTERS.map((option) => {
        const selected = option.id === filter
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={selected}
            className={cn(
              'flex h-7 items-center gap-1.5 px-2 text-[12.5px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent',
              selected ? 'row-selected text-fg' : 'text-dim hover:bg-hover hover:text-soft'
            )}
            onClick={() => onChange(option.id)}
          >
            {option.label}
            <span className={cn('font-mono text-[11px] tabular-nums', selected ? 'text-soft' : 'text-faint')}>{counts[option.id]}</span>
          </button>
        )
      })}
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
  const setFactoriesOpen = useStore((state) => state.setFactoriesOpen)
  const showAnalytics = useStore((state) => state.showAnalytics)
  const showBoard = useStore((state) => state.showBoard)
  const showShipQueue = useStore((state) => state.showShipQueue)
  const focusTaskComposer = useStore((state) => state.focusTaskComposer)
  const openNewTaskDialog = useStore((state) => state.openNewTaskDialog)
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed)
  const toggleSidebar = useStore((state) => state.toggleSidebar)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<SidebarFilter>('all')
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    setSearch('')
  }, [workspaceId])

  const query = normalizeSidebarQuery(search)

  const snapshots = useSidebarIssueSnapshots(false)
  const tree = useMemo(() => sidebarTree({
    workspaceId, projects, tasks, query, filter, snapshots, taskSeenAt
  }), [workspaceId, projects, tasks, query, filter, snapshots, taskSeenAt])
  const toggleSession = useCallback((sessionId: string) => setCollapsed((previous) => {
    const next = new Set(previous)
    if (!next.delete(sessionId)) next.add(sessionId)
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next])) } catch { }
    return next
  }), [])
  const reviewCount = useMemo(() => tasks.filter(isShipQueueTask).length, [tasks])
  const scope = view.kind === 'board' ? view.sessionId ?? null : null
  const navigate = (show: () => void): void => {
    show()
    if (mobileNavigation) onNavigate()
  }
  const toggleScope = (taskId: string): void => navigate(() => showBoard(scope === taskId ? undefined : taskId))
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

      <button
        type="button"
        aria-haspopup="dialog"
        className="mx-1.5 mt-1.5 flex h-8 shrink-0 items-center gap-2.5 px-2 text-[13px] font-medium text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:text-faint"
        disabled={!workspaceId}
        onClick={() => navigate(() => setFactoriesOpen(true))}
      >
        <Icon icon="layers" size={16} aria-hidden="true" />
        Factories
      </button>
      <div className="flex shrink-0 items-center gap-1 pl-1.5 pr-2">
        <QuietSearch value={search} onChange={setSearch} />
        <button
          type="button"
          className={cn(ICON_BUTTON, 'disabled:text-faint disabled:hover:bg-transparent')}
          aria-label="New task"
          title="New task"
          disabled={!workspaceId}
          onClick={() => navigate(() => openNewTaskDialog())}
        >
          <Icon icon="plus" size={16} aria-hidden="true" />
        </button>
      </div>
      <FilterTabs filter={filter} counts={tree.counts} onChange={setFilter} />

      <nav aria-label="Sessions and tasks" className="flex min-h-0 flex-1 flex-col border-t border-line">
        <SidebarTreeList
          tree={tree}
          onNewSession={workspaceId ? () => navigate(() => focusTaskComposer('session')) : undefined}
          narrowing={Boolean(query) || filter !== 'all'}
          collapsed={collapsed}
          onToggleSession={toggleSession}
          scope={scope}
          onToggleScope={toggleScope}
          snapshots={snapshots}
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
