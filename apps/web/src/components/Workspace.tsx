import type { JSX } from 'react'
import { lazy, Suspense } from 'react'
import { useStore } from '../state/store'
import { cn } from '../ui'
import { TaskView } from './TaskView'
import { ProjectOverview } from './ProjectOverview'
const AnalyticsPage = lazy(async () => ({ default: (await import('./AnalyticsPage')).AnalyticsPage }))
import { ShipQueue } from './ShipQueue'
import { BoardPage } from './BoardPage'

export function Workspace(): JSX.Element {
  const projects = useStore((s) => s.projects)
  const workspaceId = useStore((s) => s.activeWorkspaceId)
  const activeProjectId = useStore((s) => s.activeProjectId)
  const view = useStore((s) => s.view)
  const tasks = useStore((s) => s.tasks)

  const project = projects.find((p) => p.id === activeProjectId)

  const activeTask = view.kind === 'task' ? tasks.find((r) => r.id === view.taskId) : undefined

  const overview = view.kind === 'home' || view.kind === 'task' && !activeTask

  return (
    <main className="relative h-full min-h-0 min-w-0">
      <section className={cn('relative h-full min-h-0 min-w-0', !activeTask && 'tile')}>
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
