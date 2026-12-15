import type { JSX } from 'react'
import type { CenterView } from '../state/store'
import type { SidebarSessionItem } from './sidebar-tasks'
import { useMachineNames } from '../hooks/use-machine-names'
import { SidebarTask } from './SidebarTask'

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
