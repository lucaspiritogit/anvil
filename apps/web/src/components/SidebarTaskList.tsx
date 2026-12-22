import { activePins, useSessionPins } from '../state/session-pins'
import { useStore } from '../state/store'
import type { JSX, ReactNode } from 'react'
import type { TaskIssueSnapshot } from '@anvil/protocol/types'
import type { CenterView } from '../state/store'
import { useLayoutEffect, useRef } from 'react'
import { reviewTime, sessionReviewTime, type SidebarTree } from './sidebar-grouping'
import { SidebarGlyph } from './SidebarGlyph'
import { useMachineNames } from '../hooks/use-machine-names'
import { SidebarSessionRow, SidebarTaskRow } from './SidebarTask'

function SectionLabel({ label, count, action }: { label: string; count: number; action?: ReactNode }): JSX.Element {
  return (
    <div className="flex h-8 items-center gap-2 pl-4.5 pr-2.5">
      <h2 className="flex items-center gap-2 text-[12.5px] font-medium text-dim">
        {label}
        <span className="font-mono text-[11px] font-normal tabular-nums text-faint">{count}</span>
      </h2>
      {action}
    </div>
  )
}

function AddButton({ label, onClick }: { label: string; onClick?: () => void }) {
  return <button type="button" aria-label={label} title={label} disabled={!onClick}
    className="ml-auto grid size-6 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg disabled:text-faint focus-visible:outline focus-visible:outline-accent"
    onClick={onClick}>
    <SidebarGlyph icon="plus" size={15} />
  </button>
}

function Empty({ children }: { children: string }): JSX.Element {
  return <p className="px-4.5 pb-2 text-[12.5px] text-dim">{children}</p>
}

function SidebarItem({ id, index, reviewedAt, children }: {
  id: string
  index: number
  reviewedAt?: number
  children: ReactNode
}) {
  const row = useRef<HTMLLIElement>(null)
  const previous = useRef({ index, reviewedAt })
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { index, reviewedAt }
    if (reviewedAt === undefined || reviewedAt === before.reviewedAt || index >= before.index) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const motion = row.current?.animate([
      { opacity: 0.72, transform: 'translateY(14px)' },
      { opacity: 1, transform: 'translateY(0)' }
    ], { duration: 190, easing: 'ease-out' })
    return () => motion?.cancel()
  }, [index, reviewedAt])
  return <li ref={row} data-task-id={id}>{children}</li>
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
  const tasks = useStore(state => state.tasks)
  const workspace = useStore(state => state.activeWorkspaceId)
  const pins = useSessionPins(state => state.byWorkspace[workspace ?? ''])
  const ids = activePins(pins ?? [], tasks)
  const position = (id: string) => ids.includes(id) ? ids.indexOf(id) : 9
  const sessions = [...tree.sessions].sort((a, b) => position(a.session.id) - position(b.session.id))
  const activeId = view.kind === 'task' ? view.taskId : null
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 [&_section>div]:-mx-2 [&_section>p]:-mx-2">
      <section aria-label="Sessions">
        <SectionLabel
          label="Sessions"
          count={tree.sessions.length}
          action={<AddButton label="New session" onClick={onNewSession} />}
        />
        {tree.sessions.length === 0 && <Empty>{narrowing ? 'No sessions match.' : 'Long-lived chats that start tasks for you.'}</Empty>}
        <ul className="flex flex-col gap-0.5">
          {sessions.map((group, index) => {
            const expanded = narrowing || !collapsed.has(group.session.id)
            return (
              <SidebarItem key={group.session.id} id={group.session.id} index={index} reviewedAt={sessionReviewTime(group)}>
                <SidebarSessionRow
                  group={group}
                  pin={ids.indexOf(group.session.id) + 1}
                  full={ids.length === 9}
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
                  <ul aria-label={`Tasks in ${group.session.title}`} className="mb-1.5 ml-[25px] mt-0.5 border-l border-line pl-1">
                    {group.children.map((item, index) => (
                      <SidebarItem key={item.task.id} id={item.task.id} index={index} reviewedAt={reviewTime(item)}>
                        <SidebarTaskRow
                          item={item}
                          machineName={machineName(item.task.machineId)}
                          snapshot={snapshots.get(item.task.id)}
                          now={now}
                          active={activeId === item.task.id}
                          onNavigate={onNavigate}
                        />
                      </SidebarItem>
                    ))}
                  </ul>
                )}
              </SidebarItem>
            )
          })}
        </ul>
      </section>
      <section aria-label="Tasks" className="mt-2">
        <SectionLabel label="Tasks" count={tree.standalone.length} />
        {tree.standalone.length === 0 && <Empty>{narrowing ? 'No tasks match.' : 'Start a task without a session.'}</Empty>}
        <ul className="flex flex-col gap-0.5">
          {tree.standalone.map((item, index) => (
            <SidebarItem key={item.task.id} id={item.task.id} index={index} reviewedAt={reviewTime(item)}>
              <SidebarTaskRow
                item={item}
                machineName={machineName(item.task.machineId)}
                snapshot={snapshots.get(item.task.id)}
                now={now}
                active={activeId === item.task.id}
                standalone
                onNavigate={onNavigate}
              />
            </SidebarItem>
          ))}
        </ul>
      </section>
    </div>
  )
}
