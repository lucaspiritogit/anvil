import type { JSX, RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SidebarGlyph } from './SidebarGlyph'
import { useStore } from '../state/store'
import { useTheme } from '../state/theme'
import { IS_MAC } from '../keys'
import { cn } from '../ui'
import { isShipQueueTask } from './ShipQueue'
import { useSidebarIssueSnapshots } from '../hooks/use-task-issues'
import { SidebarTreeList } from './SidebarTaskList'
import { WorkspacePicker } from './WorkspacePicker'
import { SIDEBAR_FILTERS, normalizeSidebarQuery, sidebarTree, type SidebarFilter } from './sidebar-grouping'
import { AnvilBrand, WindowTitlebar } from './WindowTitlebar'

const ICON_BUTTON = 'grid size-8 rounded-ui-lg shrink-0 place-items-center text-dim hover:text-fg hover:bg-hover focus-visible:outline focus-visible:outline-accent'
const COLLAPSED_KEY = 'anvil.sidebar.collapsedSessions'

function readCollapsed(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

const NAV_ROW = 'flex h-8 w-full shrink-0 items-center gap-2.5 rounded-ui-lg px-2.5 text-left text-[13.5px] text-soft hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:text-faint'

function QuietSearch({ value, onChange }: { value: string; onChange: (value: string) => void }): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const engaged = focused || value !== ''
  return (
    <div className={cn('relative flex h-8 shrink-0 items-center gap-2.5 rounded-ui-lg px-2.5 text-[13.5px]',
      engaged ? 'bg-raised text-fg ring-1 ring-inset ring-line-strong' : 'text-soft hover:bg-hover hover:text-fg')}>
      <SidebarGlyph icon="search" size={16} className="pointer-events-none text-dim" />
      {!engaged && <span aria-hidden="true" className="pointer-events-none absolute left-9">Search</span>}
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
          inputRef.current?.blur()
        }}
        className={cn('h-8 min-w-0 flex-1 bg-transparent text-fg caret-accent outline-none [&::-webkit-search-cancel-button]:appearance-none', !engaged && 'cursor-pointer')}
      />
      {!value && <kbd aria-hidden="true" className="font-mono text-[11px] text-faint">{engaged ? 'Esc' : '/'}</kbd>}
      {value && (
        <button type="button" className="-mr-1 grid size-6 shrink-0 place-items-center text-dim hover:text-fg" aria-label="Clear search" title="Clear search" onClick={() => { onChange(''); inputRef.current?.focus() }}>
          <SidebarGlyph icon="close" size={13} />
        </button>
      )}
    </div>
  )
}

function FilterTabs({ filter, counts, onChange }: { filter: SidebarFilter; counts: Record<SidebarFilter, number>; onChange: (filter: SidebarFilter) => void }): JSX.Element {
  return (
    <div role="tablist" aria-label="Filter sessions and tasks" className="flex min-w-0 shrink-0 gap-0.5 overflow-x-auto px-2 pb-1 pt-3 [scrollbar-width:none]">
      {SIDEBAR_FILTERS.filter((option) => option.id !== 'snoozed' || counts.snoozed > 0 || filter === 'snoozed').map((option) => {
        const selected = option.id === filter
        const count = counts[option.id]
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={`${option.label} ${count}`}
            className={cn(
              'flex h-7 shrink-0 items-center gap-1.5 rounded-ui-md px-2 text-[12.5px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
              selected ? 'bg-hover font-medium text-fg' : 'text-dim hover:bg-raised hover:text-fg'
            )}
            onClick={() => onChange(option.id)}
          >
            {option.label}
            {count > 0 && <span className={cn('font-mono text-[11px] tabular-nums', option.id === 'needs-you' ? 'text-ember-300' : 'text-dim')}>{count}</span>}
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
  const openNewSession = useStore((state) => state.openNewSession)
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed)
  const toggleSidebar = useStore((state) => state.toggleSidebar)
  const theme = useTheme((state) => state.theme)
  const toggleTheme = useTheme((state) => state.toggle)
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
    workspaceId, projects, tasks, query, filter, snapshots, taskSeenAt, now
  }), [workspaceId, projects, tasks, query, filter, snapshots, taskSeenAt, now])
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
  const themeLabel = theme === 'dark' ? 'Use light theme' : 'Use dark theme'

  return (
    <aside
      id="task-sidebar"
      aria-label="Task sidebar"
      className={cn(
        'flex flex-col w-[304px] min-h-0 bg-void',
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
            className="no-drag ml-auto inline-flex h-[18px] shrink-0 items-center gap-1 rounded-ui-sm bg-review px-1.5 font-mono text-[11px] font-semibold text-canvas hover:brightness-110 focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => { showShipQueue(); if (mobileNavigation) onNavigate() }}
          >
            <SidebarGlyph icon="review" />
            {reviewCount}
          </button>
        )}
        <button type="button" className={cn(ICON_BUTTON, 'no-drag', reviewCount > 0 ? 'ml-1' : 'ml-auto')}
          aria-label={themeLabel} title={themeLabel} onClick={toggleTheme}>
          <SidebarGlyph icon={theme === 'dark' ? 'light' : 'dark'} size={16} />
        </button>
        <button
          ref={mobileNavigation ? mobileNavigationCloseRef : undefined}
          className={cn(ICON_BUTTON, 'no-drag')}
          aria-label={mobileNavigation ? 'Close navigation' : 'Collapse sidebar'}
          title={mobileNavigation ? 'Close navigation' : 'Collapse sidebar'}
          aria-controls="task-sidebar"
          aria-expanded={true}
          onClick={mobileNavigation ? onCloseMobileNavigation : toggleSidebar}
        >
          <SidebarGlyph icon={mobileNavigation ? 'close' : 'collapse'} size={17} />
        </button>
      </WindowTitlebar>

      <div className="flex shrink-0 flex-col gap-px px-2 pt-1">
        <button type="button" aria-label="New task" title="New task" disabled={!workspaceId} className={NAV_ROW} onClick={() => navigate(focusTaskComposer)}>
          <SidebarGlyph icon="compose" size={16} className="text-ember-400" />
          <span className="flex-1">New task</span>
          <kbd aria-hidden="true" className="font-mono text-[11px] text-faint">{IS_MAC ? '⌘N' : 'Ctrl N'}</kbd>
        </button>
        <button type="button" aria-current={view.kind === 'board' ? 'page' : undefined}
          className={cn(NAV_ROW, view.kind === 'board' && 'bg-hover text-fg')} onClick={() => navigate(() => showBoard())}>
          <SidebarGlyph icon="board" size={16} className="text-dim" />
          Board
        </button>
        <button type="button" aria-haspopup="dialog" disabled={!workspaceId} className={NAV_ROW} onClick={() => navigate(() => setFactoriesOpen(true))}>
          <SidebarGlyph icon="factories" size={16} className="text-dim" />
          Factories
        </button>
        <button type="button" aria-current={view.kind === 'analytics' ? 'page' : undefined}
          className={cn(NAV_ROW, view.kind === 'analytics' && 'bg-hover text-fg')} onClick={() => navigate(showAnalytics)}>
          <SidebarGlyph icon="analytics" size={16} className="text-dim" />
          Analytics
        </button>
        <QuietSearch key={workspaceId} value={search} onChange={setSearch} />
      </div>
      <FilterTabs filter={filter} counts={tree.counts} onChange={setFilter} />

      <nav aria-label="Sessions and tasks" className="flex min-h-0 flex-1 flex-col">
        <SidebarTreeList
          tree={tree}
          onNewSession={workspaceId ? () => navigate(openNewSession) : undefined}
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

      <div className="shrink-0 px-2 pt-1">
        <button type="button" className={NAV_ROW} onClick={() => navigate(() => setSettingsOpen(true))}>
          <SidebarGlyph icon="settings" size={16} className="text-dim" />
          Settings
        </button>
      </div>
      <WorkspacePicker />
    </aside>
  )
}
