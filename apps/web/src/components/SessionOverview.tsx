import type { JSX, ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { memoryEntries } from '@anvil/protocol/session-memory'
import type { Task } from '@anvil/protocol/types'
import { formatDurationMs } from '../format'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { cn } from '../ui'
import { Icon } from '../icons'
import { activeSessionRuns } from './session-runs'
import { ActiveSessionRuns } from './SessionRunCard'
import { MemoryDialog } from './SessionMemory'
import { sessionTimeline } from './session-timeline'
import { StatusGlyph } from './StatusGlyph'
import { TASK_STATUS, taskStatusKind } from './task-status'

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section aria-label={title} className="px-4 pb-5">
      <div className="mb-2 flex items-center gap-2.5">
        <h2 className="text-[13px] font-semibold text-fg">{title}</h2>
        <span aria-hidden="true" className="dot-rule min-w-4 flex-1" />
        {aside}
      </div>
      {children}
    </section>
  )
}

export function SessionOverview({ task, onClose }: { task: Task; onClose?: () => void }): JSX.Element {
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
    <aside aria-label="Session overview" className={cn('shrink-0 overflow-y-auto overscroll-contain border-l border-line bg-canvas pt-4',
      onClose ? 'absolute inset-y-0 right-0 z-30 w-[min(340px,92%)] shadow-[-18px_0_40px_var(--float-shadow)] motion-safe:animate-slide-in-right' : 'w-[320px]')}>
      {onClose && <div className="flex justify-end px-3 pb-1">
        <button type="button" aria-label="Close session overview" onClick={onClose}
          className="grid size-7 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
          <Icon icon="x" size={16} aria-hidden="true" />
        </button>
      </div>}
      {active > 0 && <Section title="Active runs" aside={<span className="font-mono text-[11px] tabular-nums text-dim">{active}</span>}>
        <ActiveSessionRuns sessionId={task.id} />
      </Section>}
      {timeline && <Section title="Timeline" aside={<span className="font-mono text-[11px] tabular-nums text-dim">{formatDurationMs(timeline.end - timeline.start)}</span>}>
        <ul className="flex flex-col gap-1.5">
          {timeline.bars.map(({ task: child, left, width }) => {
            const style = TASK_STATUS[taskStatusKind(child, seenAt[child.id])]
            const name = taskName(child)
            return (
              <li key={child.id} className="relative h-6 rounded-ui-sm bg-raised">
                <button type="button" aria-label={`Timeline: ${name}, ${style.label}`} title={`${name} · ${style.label}`} onClick={() => void openTask(child.id)}
                  className={cn('dither-tail absolute inset-y-0.5 min-w-3 rounded-ui-xs hover:brightness-110 focus-visible:outline-2 focus-visible:outline-accent', style.text)}
                  style={{ left: `${left}%`, width: `${width}%` }} />
              </li>
            )
          })}
        </ul>
        <div aria-hidden="true" className="mt-1.5 flex justify-between font-mono text-[11px] tabular-nums text-dim">
          <span>{clock.format(timeline.start)}</span>
          <span>{running ? 'now' : clock.format(timeline.end)}</span>
        </div>
      </Section>}
      <Section title="Tasks" aside={<span className="font-mono text-[11px] tabular-nums text-dim">{finished}/{children.length} done</span>}>
        {children.length === 0
          ? <p className="text-[12.5px] leading-relaxed text-dim">Ask for something in the chat and the tasks this session starts will show up here.</p>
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
      </Section>
      <Section title="Memory" aside={<button type="button" aria-label="Edit memory" onClick={() => setEditing(true)}
        className="rounded-ui-sm px-1.5 text-[12px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">Edit</button>}>
        {memory.length === 0
          ? <p className="text-[12.5px] leading-relaxed text-dim">Goals, decisions and constraints you save here carry into every turn.</p>
          : <ul className="flex flex-col gap-1.5">
            {memory.map((entry, index) => (
              <li key={index} className="rounded-ui-lg bg-raised px-3 py-2">
                <span className="text-[11.5px] text-dim">{entry.category}{entry.pinned && ' · Pinned'}</span>
                <p className="line-clamp-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-soft [overflow-wrap:anywhere]">{entry.text}</p>
              </li>
            ))}
          </ul>}
      </Section>
      {editing && <MemoryDialog task={task} close={() => setEditing(false)} />}
    </aside>
  )
}
