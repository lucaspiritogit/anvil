import { activePins, useSessionPins } from '../state/session-pins'
import { useStore } from '../state/store'
import type { JSX } from 'react'
import type { TaskIssueSnapshot } from '@anvil/protocol/types'
import { sessionAsksQuestion } from '@anvil/protocol/task-sessions'
import type { CenterView } from '../state/store'
import { useRef, useState } from 'react'
import type { SidebarTree, SidebarTreeTask } from './sidebar-grouping'
import { SidebarGlyph } from './SidebarGlyph'
import { useMachineNames } from '../hooks/use-machine-names'
import { useCheckoutBranches } from '../hooks/use-checkout-branches'
import { useListMotion } from '../hooks/use-list-motion'
import { cn } from '../ui'
import { SidebarSessionRow, SidebarTaskRow } from './SidebarTask'

function SectionLabel({ label, count, onAdd }: { label: string; count: number; onAdd?: () => void }): JSX.Element {
  return (
    <div data-motion-id={`section:${label}`} className="group/section flex h-7 items-center gap-1.5 pl-2 pr-1">
      <h2 className="flex items-center gap-1.5 text-[12px] font-medium text-dim">
        {label}
        {count > 0 && <span className="font-normal tabular-nums text-faint">{count}</span>}
      </h2>
      {label === 'Sessions' && <button type="button" aria-label="New session" title="New session: a long-lived chat that starts tasks for you" disabled={!onAdd}
        className={cn('ml-auto grid size-6 place-items-center rounded-ui-sm text-dim transition-opacity duration-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:text-faint',
          count > 0 && 'opacity-0 group-hover/section:opacity-100 [@media(hover:none)]:opacity-100')}
        onClick={onAdd}>
        <SidebarGlyph icon="plus" size={14} />
      </button>}
    </div>
  )
}

function Empty({ children }: { children: string }): JSX.Element {
  return <p className="px-2 pb-1 text-[12.5px] leading-6 text-faint">{children}</p>
}

const ARCHIVED_PAGE = 50

export function SidebarArchivedList({ items, isUnreachable, now, view, onNavigate }: {
  items: SidebarTreeTask[]
  isUnreachable: (machineId: string) => boolean
  now: number
  view: CenterView
  onNavigate?: () => void
}): JSX.Element | null {
  const { machineName, machineTag } = useMachineNames()
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState(ARCHIVED_PAGE)
  if (items.length === 0) return null
  return (
    <section aria-label="Archived" className="flex max-h-[45%] shrink-0 flex-col border-t border-line px-2 pt-1">
      <button type="button" aria-expanded={open} aria-controls="sidebar-archived"
        className="flex h-7 w-full shrink-0 items-center gap-2 rounded-ui-sm px-2 text-left text-[12px] font-medium text-dim hover:bg-selected/50 hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        onClick={() => { setOpen(!open); setShown(ARCHIVED_PAGE) }}>
        <SidebarGlyph icon="expand" size={14} className={cn('transition-transform duration-200 motion-reduce:transition-none', open && 'rotate-90')} />
        Archived
        <span className="font-normal tabular-nums text-faint">{items.length}</span>
      </button>
      {open && <div id="sidebar-archived" className="relative isolate min-h-0 overflow-y-auto overscroll-contain pb-1">
        <ul className="flex flex-col gap-px">
          {items.slice(0, shown).map((item) => (
            <li key={item.task.id} data-task-id={item.task.id}>
              <SidebarTaskRow
                item={item}
                machineName={machineName(item.task.machineId)}
                machine={machineTag(item.task.machineId, isUnreachable)}
                now={now}
                active={view.kind === 'task' && view.taskId === item.task.id}
                standalone
                onNavigate={onNavigate}
              />
            </li>
          ))}
        </ul>
        {items.length > shown && <button type="button"
          className="h-7 w-full rounded-ui-sm px-2 text-left text-[12px] text-dim hover:bg-selected/50 hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          onClick={() => setShown(shown + ARCHIVED_PAGE)}>Show more</button>}
      </div>}
    </section>
  )
}

export function SidebarTreeList({ tree, scope, narrowing, onNewSession, collapsed, onToggleSession, snapshots, isUnreachable, now, view, onNavigate }: {
  tree: SidebarTree
  scope: string
  narrowing: boolean
  onNewSession?: () => void
  collapsed: ReadonlySet<string>
  onToggleSession: (sessionId: string) => void
  snapshots: ReadonlyMap<string, TaskIssueSnapshot | null>
  isUnreachable: (machineId: string) => boolean
  now: number
  view: CenterView
  onNavigate?: () => void
}): JSX.Element {
  const { machineName, machineTag } = useMachineNames()
  const branches = useCheckoutBranches(now)
  const listRef = useRef<HTMLDivElement>(null)
  const tasks = useStore(state => state.tasks)
  const workspace = useStore(state => state.activeWorkspaceId)
  const pins = useSessionPins(state => state.byWorkspace[workspace ?? ''])
  const ids = activePins(pins ?? [], tasks)
  const position = (id: string) => ids.includes(id) ? ids.indexOf(id) : 9
  const sessions = [...tree.sessions].sort((a, b) => position(a.session.id) - position(b.session.id))
  const activeId = view.kind === 'task' ? view.taskId : null
  const expanded = (id: string): boolean => narrowing || !collapsed.has(id)
  const order = [
    ...sessions.map((group) => [
      group.session.id, sessionAsksQuestion(group.session), !expanded(group.session.id) && group.current.length > 0, ...expanded(group.session.id) ? group.children.map((item) => item.task.id) : []
    ].join(' ')),
    '',
    ...tree.standalone.map((item) => item.task.id)
  ].join('\n')
  useListMotion(listRef, order, activeId, scope)
  return (
    <div ref={listRef} className="relative isolate min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4 [mask-image:linear-gradient(to_top,transparent,black_16px)]">
      <section aria-label="Sessions">
        <SectionLabel label="Sessions" count={tree.sessions.length} onAdd={onNewSession} />
        {narrowing && tree.sessions.length === 0 && <Empty>No sessions match.</Empty>}
        <ul className="flex flex-col gap-px">
          {sessions.map((group) => (
            <li key={group.session.id} data-task-id={group.session.id} data-motion-id={group.session.id}>
              <SidebarSessionRow
                group={group}
                pin={ids.indexOf(group.session.id) + 1}
                machineName={machineName(group.session.machineId)}
                machine={machineTag(group.session.machineId, isUnreachable)}
                checkoutBranch={group.session.machineId ? undefined : branches[group.session.projectId ?? '']}
                now={now}
                active={activeId === group.session.id}
                expanded={expanded(group.session.id)}
                onToggle={onToggleSession}
                onNavigate={onNavigate}
              />
              {expanded(group.session.id) && group.children.length > 0 && (
                <ul aria-label={`Tasks in ${group.session.title}`} className="mt-px flex flex-col gap-px pb-1">
                  {group.children.map((item) => (
                    <li key={item.task.id} data-task-id={item.task.id} data-motion-id={item.task.id}>
                      <SidebarTaskRow
                        item={item}
                        machineName={machineName(item.task.machineId)}
                        machine={item.task.machineId === group.session.machineId ? undefined : machineTag(item.task.machineId, isUnreachable)}
                        checkoutBranch={item.task.machineId ? undefined : branches[item.task.projectId ?? '']}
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
          ))}
        </ul>
      </section>
      <section aria-label="Tasks" className="mt-2">
        <SectionLabel label="Tasks" count={tree.standalone.length} />
        {tree.standalone.length === 0 && <Empty>{narrowing ? 'No tasks match.' : 'No tasks yet.'}</Empty>}
        <ul className="flex flex-col gap-px">
          {tree.standalone.map((item) => (
            <li key={item.task.id} data-task-id={item.task.id} data-motion-id={item.task.id}>
              <SidebarTaskRow
                item={item}
                machineName={machineName(item.task.machineId)}
                machine={machineTag(item.task.machineId, isUnreachable)}
                checkoutBranch={item.task.machineId ? undefined : branches[item.task.projectId ?? '']}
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
    </div>
  )
}
