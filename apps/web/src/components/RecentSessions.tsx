import type { JSX } from 'react'
import { useMemo } from 'react'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { SessionCover } from './SessionArt'
import { sidebarTree } from './sidebar-grouping'

const SHOWN = 3

function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? '' : 's'}`
}

export function RecentSessions(): JSX.Element | null {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const projects = useStore((state) => state.projects)
  const tasks = useStore((state) => state.tasks)
  const taskSeenAt = useStore((state) => state.taskSeenAt)
  const openTask = useStore((state) => state.openTask)
  const sessions = useMemo(() => sidebarTree({ workspaceId, projects, tasks, taskSeenAt }).sessions.slice(0, SHOWN), [workspaceId, projects, tasks, taskSeenAt])
  if (!sessions.length) return null
  return (
    <section aria-label="Recent sessions" className="mt-8 max-[700px]:hidden">
      <h2 className="mb-2.5 text-[13px] font-medium text-soft">Pick up a session</h2>
      <ul className="grid grid-cols-3 gap-3 max-[980px]:grid-cols-2">
        {sessions.map(({ session, project, totalChildren, runningChildren, attention }) => (
          <li key={session.id} className="min-w-0">
            <button type="button" aria-label={`Continue ${taskName(session)}`} onClick={() => void openTask(session.id)}
              className="block w-full overflow-hidden rounded-ui-xl border border-line bg-canvas text-left hover:border-line-strong focus-visible:outline-2 focus-visible:outline-accent">
              <SessionCover id={session.id} className="h-16" />
              <span className="block px-3 pb-3 pt-2.5">
                <span className="block truncate text-[13.5px] font-semibold text-fg">{taskName(session)}</span>
                <span className="mt-0.5 block truncate text-[12px] text-dim">
                  {[project?.name, count(totalChildren, 'task')].filter(Boolean).join(' · ')}
                  {attention.length > 0 ? <span className="text-ember-300"> · {count(attention.length, 'task')} waiting on you</span>
                    : runningChildren > 0 && <span className="text-run-text"> · {runningChildren} running</span>}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
