import type { JSX, ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import type { Task } from '@anvil/protocol/types'
import { FEATURE_ICON } from '../feature-icons'
import { Icon, type IconName } from '../icons'
import { tabAfterClosing, useOpenTabs } from '../state/open-tabs'
import { useStore, type CenterView } from '../state/store'
import { taskName } from '../task-name'
import { cn } from '../ui'
import { useListMotion } from '../hooks/use-list-motion'
import { StatusGlyph } from './StatusGlyph'
import { TASK_STATUS, taskStatusKind } from './task-status'
import { LetterMark } from './WorkspacePicker'

const NO_TABS: readonly string[] = []

const PAGES: Partial<Record<CenterView['kind'], { label: string; icon: IconName }>> = {
  board: { label: 'Board', icon: FEATURE_ICON.board },
  analytics: { label: 'Analytics', icon: FEATURE_ICON.analytics },
  'ship-queue': { label: 'Ready to ship', icon: FEATURE_ICON.shipQueue }
}

function Tab({ id, active, label, leading, status, onOpen, onClose }: {
  id: string
  active: boolean
  label: string
  leading: ReactNode
  status?: ReactNode
  onOpen?: () => void
  onClose: () => void
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])
  return (
    <div ref={ref} data-motion-id={id} data-active={active ? '' : undefined}
      className={cn('workspace-tab group/tab no-drag relative flex h-7 min-w-[88px] flex-[0_1_176px] items-center rounded-ui-sm', active ? 'text-fg' : 'text-dim hover:bg-selected/50 hover:text-fg')}
      onAuxClick={(event) => { if (event.button === 1) onClose() }}>
      {active && <span data-motion-active aria-hidden="true" className="absolute inset-0 -z-10 rounded-ui-sm bg-selected" />}
      <button type="button" aria-label={`Switch to ${label}`} aria-current={active ? 'true' : undefined} title={label} onClick={onOpen}
        className={cn('flex h-full min-w-0 flex-1 items-center gap-2 rounded-ui-sm pl-1.5 text-left text-[13px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
          status ? 'pr-6' : 'pr-1 group-hover/tab:pr-6 group-has-focus-visible/tab:pr-6 [@media(hover:none)]:pr-6')}>
        {leading}
        <span className="fade-end min-w-0 flex-1">{label}</span>
      </button>
      {status && <span className="pointer-events-none absolute right-1 grid size-5 place-items-center transition-opacity duration-100 group-has-focus-visible/tab:opacity-0 group-hover/tab:opacity-0 [@media(hover:none)]:opacity-0">{status}</span>}
      <button type="button" aria-label={`Close tab: ${label}`} title="Close tab" onClick={onClose}
        className="absolute right-1 grid size-5 place-items-center rounded-ui-xs text-dim opacity-0 transition-opacity duration-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent group-has-focus-visible/tab:opacity-100 group-hover/tab:opacity-100 [@media(hover:none)]:opacity-100">
        <Icon icon="x" size={12} aria-hidden="true" />
      </button>
    </div>
  )
}

function taskStatus(task: Task, seenAt?: number): ReactNode {
  const status = taskStatusKind(task, seenAt)
  if (status === 'done' || status === 'idle') return null
  return <span role="img" aria-label={TASK_STATUS[status].label} className="grid"><StatusGlyph glyph={TASK_STATUS[status].glyph} size={13} className={TASK_STATUS[status].text} /></span>
}

export function WorkspaceTabs(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const view = useStore((state) => state.view)
  const tasks = useStore((state) => state.tasks)
  const projects = useStore((state) => state.projects)
  const seenAt = useStore((state) => state.taskSeenAt)
  const openTask = useStore((state) => state.openTask)
  const showHome = useStore((state) => state.showHome)
  const focusTaskComposer = useStore((state) => state.focusTaskComposer)
  const ids = useOpenTabs((state) => state.byWorkspace[workspaceId ?? ''] ?? NO_TABS)
  const open = useOpenTabs((state) => state.open)
  const close = useOpenTabs((state) => state.close)
  const activeId = view.kind === 'task' && tasks.some((task) => task.id === view.taskId) ? view.taskId : null
  const tabs = ids.flatMap((id) => tasks.find((task) => task.id === id && task.workspaceId === workspaceId) ?? [])
  const page = PAGES[view.kind]
  const navRef = useRef<HTMLElement>(null)
  useListMotion(navRef, [...tabs.map((task) => task.id), page && view.kind].join(' '), activeId ?? (page ? view.kind : null), workspaceId ?? '')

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
    <nav ref={navRef} aria-label="Open tabs" className="relative isolate flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map((task) => <Tab key={task.id} id={task.id} active={task.id === activeId} label={taskName(task)}
        leading={<LetterMark name={projects.find((project) => project.id === task.projectId)?.name ?? taskName(task)} />}
        status={taskStatus(task, seenAt[task.id])} onOpen={() => void openTask(task.id)} onClose={() => closeTask(task)} />)}
      {page && <Tab key={view.kind} id={view.kind} active label={page.label}
        leading={<Icon icon={page.icon} size={14} aria-hidden="true" className="mx-px shrink-0" />} onClose={showHome} />}
      <button type="button" data-motion-id="new" aria-label="New tab" title="Start something new" onClick={focusTaskComposer}
        className="no-drag grid size-7 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-selected/50 hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        <Icon icon="plus" size={15} aria-hidden="true" />
      </button>
    </nav>
  )
}
