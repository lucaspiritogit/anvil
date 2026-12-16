import type { JSX, RefObject } from 'react'
import { lazy, Suspense } from 'react'
import { Icon } from '../icons'
import { useStore } from '../state/store'
import { cn } from '../ui'
import { TaskView } from './TaskView'
import { ProjectOverview } from './ProjectOverview'
const AnalyticsPage = lazy(async () => ({ default: (await import('./AnalyticsPage')).AnalyticsPage }))
import { ShipQueue } from './ShipQueue'
import { BoardPage } from './BoardPage'
import { AnvilBrand, WindowTitlebar } from './WindowTitlebar'

export function Workspace({ mobileNavigation, mobileNavigationOpen, navigationButtonRef, onToggleNavigation }: {
  mobileNavigation: boolean
  mobileNavigationOpen: boolean
  navigationButtonRef: RefObject<HTMLButtonElement | null>
  onToggleNavigation: () => void
}): JSX.Element {
  const projects = useStore((s) => s.projects)
  const workspaceId = useStore((s) => s.activeWorkspaceId)
  const activeProjectId = useStore((s) => s.activeProjectId)
  const view = useStore((s) => s.view)
  const tasks = useStore((s) => s.tasks)
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed)

  const project = projects.find((p) => p.id === activeProjectId)

  const activeTask = view.kind === 'task' ? tasks.find((r) => r.id === view.taskId) : undefined

  const overview = view.kind === 'home' || view.kind === 'task' && !activeTask
  const page = view.kind !== 'task' || !activeTask

  return (
    <main className={cn('relative flex flex-col min-w-0 min-h-0 h-full overflow-hidden',
      page && (overview ? 'pt-11' : 'py-11')
    )}>
      {(mobileNavigation || sidebarCollapsed) && (page
        ? <div className="absolute inset-x-0 top-0"><NavigationHeader expanded={mobileNavigationOpen}
          mobileNavigation={mobileNavigation} buttonRef={navigationButtonRef} onToggle={onToggleNavigation} /></div>
        : <NavigationHeader expanded={mobileNavigationOpen} mobileNavigation={mobileNavigation}
          buttonRef={navigationButtonRef} onToggle={onToggleNavigation} />)}
      <section className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
        {overview && (
          <ProjectOverview project={project} />
        )}
        {view.kind === 'analytics' && <Suspense fallback={null}><AnalyticsPage /></Suspense>}
        {view.kind === 'board' && <BoardPage key={workspaceId} sessionId={view.sessionId} />}
        {view.kind === 'ship-queue' && <ShipQueue />}
        {activeTask && <TaskView key={`${activeTask.id}:${view.kind === 'task' ? view.panel ?? 'default' : 'default'}`} task={activeTask}
          initialPanel={view.kind === 'task' ? view.panel : undefined} />}
      </section>
    </main>
  )
}

/*
 * On macOS the traffic lights normally sit over the sidebar's brand row. With
 * the sidebar collapsed they land here instead, so a slim strip takes over as
 * the window's drag handle and keeps the gutter clear.
 */
function NavigationHeader({ expanded, mobileNavigation, buttonRef, onToggle }: {
  expanded: boolean
  mobileNavigation: boolean
  buttonRef: RefObject<HTMLButtonElement | null>
  onToggle: () => void
}): JSX.Element {
  return (
    <WindowTitlebar>
      <AnvilBrand />
      <button
        ref={buttonRef}
        className="no-drag ml-3 grid size-8 shrink-0 place-items-center text-dim hover:text-fg hover:bg-hover focus-visible:outline focus-visible:outline-accent"
        aria-label={mobileNavigation ? 'Open navigation' : 'Expand sidebar'}
        title={mobileNavigation ? 'Open navigation' : 'Expand sidebar'}
        aria-controls="task-sidebar"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <Icon icon="arrow-right-to-line" size={18} aria-hidden="true" />
      </button>
    </WindowTitlebar>
  )
}
