import type { JSX, ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import type { Task } from '@anvil/protocol/types'
import { FEATURE_ICON } from '../feature-icons'
import { Icon, type IconName } from '../icons'
import { tabAfterClosing, useOpenTabs } from '../state/open-tabs'
import { useStore, type CenterView } from '../state/store'
import { taskName } from '../task-name'
import { cn } from '../ui'
import { SessionSwatch } from './SessionArt'
import { StatusGlyph } from './StatusGlyph'
import { TASK_STATUS, taskStatusKind } from './task-status'

const NO_TABS: readonly string[] = []

const PAGES: Partial<Record<CenterView['kind'], { label: string; icon: IconName }>> = {
  board: { label: 'Board', icon: FEATURE_ICON.board },
  analytics: { label: 'Analytics', icon: FEATURE_ICON.analytics },
  'ship-queue': { label: 'Ready to ship', icon: FEATURE_ICON.shipQueue }
}

function Tab({ active, label, title, marker, onOpen, onClose }: {
  active: boolean
  label: string
  title: string
  marker: ReactNode
  onOpen?: () => void
  onClose: () => void
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])
  return (
    <div ref={ref} className={cn('group/tab no-drag flex h-8 min-w-[72px] max-w-[220px] shrink items-center rounded-ui-lg pr-1',
      active ? 'bg-hover text-fg' : 'text-dim hover:bg-raised hover:text-fg')}
      onAuxClick={(event) => { if (event.button === 1) onClose() }}>
      <button type="button" aria-label={`Switch to ${label}`} aria-current={active ? 'true' : undefined} title={title} onClick={onOpen}
        className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2.5 pr-1 text-left text-[13px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        {marker}
        <span className="min-w-0 truncate">{label}</span>
      </button>
      <button type="button" aria-label={`Close tab: ${label}`} title="Close tab" onClick={onClose}
        className={cn('grid size-5 shrink-0 place-items-center rounded-ui-xs hover:bg-line-strong focus-visible:opacity-100 focus-visible:outline focus-visible:outline-accent',
          !active && 'opacity-0 group-hover/tab:opacity-100')}>
        <Icon icon="x" size={12} aria-hidden="true" />
      </button>
    </div>
  )
}

function TaskMarker({ task }: { task: Task }): JSX.Element {
  const seenAt = useStore((state) => state.taskSeenAt[task.id])
  if (isSessionTask(task)) return <SessionSwatch id={task.id} size={14} />
  const style = TASK_STATUS[taskStatusKind(task, seenAt)]
  return <StatusGlyph glyph={style.glyph} className={style.text} />
}

export function WorkspaceTabs(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const view = useStore((state) => state.view)
  const tasks = useStore((state) => state.tasks)
  const openTask = useStore((state) => state.openTask)
  const showHome = useStore((state) => state.showHome)
  const focusTaskComposer = useStore((state) => state.focusTaskComposer)
  const ids = useOpenTabs((state) => state.byWorkspace[workspaceId ?? ''] ?? NO_TABS)
  const open = useOpenTabs((state) => state.open)
  const close = useOpenTabs((state) => state.close)
  const activeId = view.kind === 'task' && tasks.some((task) => task.id === view.taskId) ? view.taskId : null
  const tabs = ids.flatMap((id) => tasks.find((task) => task.id === id && task.workspaceId === workspaceId) ?? [])
  const page = PAGES[view.kind]

  useEffect(() => {
    if (workspaceId && activeId) open(workspaceId, activeId)
  }, [workspaceId, activeId, open])

  const closeTask = (task: Task): void => {
    if (!workspaceId) return
    const next = tabAfterClosing(tabs.map((tab) => tab.id), task.id)
    close(workspaceId, task.id)
    if (task.id !== activeId) return
    if (next) void openTask(next)
    else showHome()
  }

  return (
    <nav aria-label="Open tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map((task) => <Tab key={task.id} active={task.id === activeId} label={taskName(task)} title={taskName(task)}
        marker={<TaskMarker task={task} />} onOpen={() => void openTask(task.id)} onClose={() => closeTask(task)} />)}
      {page && <Tab key={view.kind} active label={page.label} title={page.label}
        marker={<Icon icon={page.icon} size={14} aria-hidden="true" className="shrink-0" />} onClose={showHome} />}
      <button type="button" aria-label="New tab" title="Start something new" onClick={focusTaskComposer}
        className="no-drag grid size-8 shrink-0 place-items-center rounded-ui-lg text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        <Icon icon="plus" size={15} aria-hidden="true" />
      </button>
    </nav>
  )
}
