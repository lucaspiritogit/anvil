import type { JSX } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { memoryEntries } from '@anvil/protocol/session-memory'
import type { Task } from '@anvil/protocol/types'
import { formatDurationMs } from '../format'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { cn } from '../ui'
import { activeSessionRuns } from './session-runs'
import { ActiveSessionRuns } from './SessionRunCard'
import { MemoryDialog } from './SessionMemory'
import { sessionTimeline } from './session-timeline'
import { PanelSection, SidePanel } from './SidePanel'
import { SessionUsage } from './RunBudget'
import { StatusGlyph } from './StatusGlyph'
import { TASK_STATUS, taskStatusKind } from './task-status'

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })

export function SessionOverview({ task, docked, onClose }: { task: Task; docked: boolean; onClose: () => void }): JSX.Element {
  const tasks = useStore((state) => state.tasks)
  const seenAt = useStore((state) => state.taskSeenAt)
  const openTask = useStore((state) => state.openTask)
  const [now, setNow] = useState(Date.now)
  const [editing, setEditing] = useState(false)
  const children = useMemo(() => tasks.filter((entry) => entry.parentTaskId === task.id), [tasks, task.id])
  const running = children.some((child) => child.status === 'running')
  useEffect(() => {
    setNow(Date.now())
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 5000)
    return () => window.clearInterval(timer)
  }, [running])
  const active = activeSessionRuns(task.id, tasks).length
  const timeline = sessionTimeline(children, now)
  const memory = useMemo(() => [...memoryEntries(task.sessionNotes)].sort((first, second) => Number(second.pinned) - Number(first.pinned)), [task.sessionNotes])
  const finished = children.filter((child) => taskStatusKind(child, seenAt[child.id]) === 'done').length

  return (
    <SidePanel label="Session overview" title="Overview" docked={docked} animate={!docked} closeLabel="Close session overview" onClose={onClose}>
      {active > 0 && <PanelSection title="Active runs" aside={<>{active}</>}>
        <ActiveSessionRuns sessionId={task.id} />
      </PanelSection>}
      {timeline && <PanelSection title="Timeline" aside={<>{formatDurationMs(timeline.end - timeline.start)}</>}>
        <ul className="flex flex-col">
          {timeline.bars.map(({ task: child, left, width }) => {
            const style = TASK_STATUS[taskStatusKind(child, seenAt[child.id])]
            const name = taskName(child)
            return (
              <li key={child.id} className="relative h-4">
                <button type="button" aria-label={`Timeline: ${name}, ${style.label}`} title={`${name} · ${style.label}`} onClick={() => void openTask(child.id)}
                  className="group/bar absolute inset-y-0 grid min-w-3 items-center focus-visible:outline-2 focus-visible:outline-accent"
                  style={{ left: `${left}%`, width: `${width}%` }}>
                  <span className={cn('h-1.5 rounded-full group-hover/bar:bg-soft', child.status === 'running' ? 'bg-soft' : 'bg-faint')} />
                </button>
              </li>
            )
          })}
        </ul>
        <div aria-hidden="true" className="mt-1 flex justify-between text-[12px] tabular-nums text-dim">
          <span>{clock.format(timeline.start)}</span>
          <span>{running ? 'now' : clock.format(timeline.end)}</span>
        </div>
      </PanelSection>}
      <PanelSection title="Tasks" aside={<>{finished}/{children.length} done</>}>
        {children.length === 0
          ? <p className="text-[13px] leading-relaxed text-dim">Ask for something in the chat and the tasks this session starts will show up here.</p>
          : <ul className="-mx-2 flex flex-col">
            {children.map((child) => {
              const style = TASK_STATUS[taskStatusKind(child, seenAt[child.id])]
              return (
                <li key={child.id}>
                  <button type="button" aria-label={`Go to ${taskName(child)}`} onClick={() => void openTask(child.id)}
                    className="flex w-full items-center gap-2 rounded-ui-md px-2 py-1.5 text-left text-[13px] text-soft hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                    <StatusGlyph glyph={style.glyph} className={style.text} />
                    <span className="min-w-0 flex-1 truncate">{taskName(child)}</span>
                    {child.filesChanged > 0 && <span className="shrink-0 font-mono text-[11px] tabular-nums">
                      <span className="text-ok-text">+{child.additions}</span> <span className="text-danger-text">−{child.deletions}</span>
                    </span>}
                  </button>
                </li>
              )
            })}
          </ul>}
      </PanelSection>
      <PanelSection title="Memory" aside={<button type="button" aria-label="Edit memory" onClick={() => setEditing(true)}
        className="rounded-ui-sm px-1.5 text-[12px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">Edit</button>}>
        {memory.length === 0
          ? <p className="text-[13px] leading-relaxed text-dim">Goals, decisions and constraints you save here carry into every turn.</p>
          : <ul className="flex flex-col gap-3">
            {memory.map((entry, index) => (
              <li key={index}>
                <span className="text-[12px] text-dim">{entry.category}{entry.pinned && ' · Pinned'}</span>
                <p className="line-clamp-3 whitespace-pre-wrap text-[13px] leading-relaxed text-soft [overflow-wrap:anywhere]">{entry.text}</p>
              </li>
            ))}
          </ul>}
      </PanelSection>
      <PanelSection title="Usage">
        <SessionUsage task={task} />
      </PanelSection>
      {editing && <MemoryDialog task={task} close={() => setEditing(false)} />}
    </SidePanel>
  )
}
