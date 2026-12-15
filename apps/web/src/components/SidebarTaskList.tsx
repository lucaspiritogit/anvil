import type { JSX, ReactNode } from 'react'
import type { TaskIssueSnapshot } from '@anvil/protocol/types'
import type { CenterView } from '../state/store'
import type { SidebarTree } from './sidebar-grouping'
import { Icon } from '../icons'
import { useMachineNames } from '../hooks/use-machine-names'
import { SidebarSessionRow, SidebarTaskRow } from './SidebarTask'

function SectionLabel({ label, count, action }: { label: string; count: number; action?: ReactNode }): JSX.Element {
  return (
    <div className="flex h-8 items-end gap-2 pb-1 pl-3.5 pr-2">
      <h2 className="flex items-center gap-2 pb-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-dim">
        {label}
        <span className="font-normal tabular-nums text-faint">{count}</span>
      </h2>
      {action}
    </div>
  )
}

function Empty({ children }: { children: string }): JSX.Element {
  return <p className="px-3.5 pb-2 text-[12px] text-faint">{children}</p>
}

export function SidebarTreeList({ tree, narrowing, onNewSession, collapsed, onToggleSession, scope, onToggleScope, snapshots, now, view, onNavigate }: {
  tree: SidebarTree
  narrowing: boolean
  onNewSession?: () => void
  collapsed: ReadonlySet<string>
  onToggleSession: (sessionId: string) => void
  scope: string | null
  onToggleScope: (sessionId: string) => void
  snapshots: ReadonlyMap<string, TaskIssueSnapshot | null>
  now: number
  view: CenterView
  onNavigate?: () => void
}): JSX.Element {
  const { machineName } = useMachineNames()
  const activeId = view.kind === 'task' ? view.taskId : null
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
      <section aria-label="Sessions">
        <SectionLabel
          label="Sessions"
          count={tree.sessions.length}
          action={(
            <button
              type="button"
              aria-label="New session"
              title="New session"
              disabled={!onNewSession}
              className="ml-auto grid size-6 place-items-center text-faint hover:bg-hover hover:text-fg disabled:hover:bg-transparent disabled:hover:text-faint focus-visible:outline focus-visible:outline-accent"
              onClick={onNewSession}
            >
              <Icon icon="plus" size={13} aria-hidden="true" />
            </button>
          )}
        />
        {tree.sessions.length === 0 && <Empty>{narrowing ? 'No sessions match.' : 'Long-lived chats that start tasks for you.'}</Empty>}
        <ul>
          {tree.sessions.map((group) => {
            const expanded = narrowing || !collapsed.has(group.session.id)
            return (
              <li key={group.session.id} data-task-id={group.session.id}>
                <SidebarSessionRow
                  group={group}
                  machineName={machineName(group.session.machineId)}
                  now={now}
                  active={activeId === group.session.id}
                  expanded={expanded}
                  onToggle={onToggleSession}
                  scoped={scope === group.session.id}
                  onToggleScope={onToggleScope}
                  onNavigate={onNavigate}
                />
                {expanded && group.children.length > 0 && (
                  <ul aria-label={`Tasks in ${group.session.title}`} className="mb-1 ml-[23px] border-l border-line-strong">
                    {group.children.map((item) => (
                      <li key={item.task.id} data-task-id={item.task.id}>
                        <SidebarTaskRow
                          item={item}
                          machineName={machineName(item.task.machineId)}
                          snapshot={snapshots.get(item.task.id)}
                          now={now}
                          active={activeId === item.task.id}
                          onNavigate={onNavigate}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      </section>
      {(tree.standalone.length > 0 || narrowing) && (
        <section aria-label="Standalone tasks" className="mt-2 border-t border-line">
          <SectionLabel label="Standalone tasks" count={tree.standalone.length} />
          {tree.standalone.length === 0 && <Empty>No standalone tasks match.</Empty>}
          <ul>
            {tree.standalone.map((item) => (
              <li key={item.task.id} data-task-id={item.task.id}>
                <SidebarTaskRow
                  item={item}
                  machineName={machineName(item.task.machineId)}
                  snapshot={snapshots.get(item.task.id)}
                  now={now}
                  active={activeId === item.task.id}
                  standalone
                  onNavigate={onNavigate}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
