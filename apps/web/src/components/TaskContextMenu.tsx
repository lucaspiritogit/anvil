import type { JSX, MouseEvent, ReactNode } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { canSettleTask, isTaskSettled, settlementDeadline } from '@anvil/protocol/task-settlement'
import { isTaskFinishedUnseen, taskActivityAt } from '@anvil/protocol/task-review'
import { FEATURE_ICON } from '../feature-icons'
import { Icon, type IconName } from '../icons'
import { activePins, useSessionPins } from '../state/session-pins'
import { useStore, type TaskMenuItem } from '../state/store'
import { useToasts } from '../state/toasts'
import { taskName } from '../task-name'
import { btn, cn, modal } from '../ui'

export function openTaskContextMenu(event: MouseEvent<HTMLElement>, taskId: string, onNavigate?: () => void, items?: TaskMenuItem[]): void {
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.focus()
  const bounds = event.currentTarget.getBoundingClientRect()
  useStore.getState().setTaskMenu({
    taskId,
    x: event.type === 'click' ? bounds.left : event.clientX || bounds.left,
    y: event.type === 'click' ? bounds.bottom + 4 : event.clientY || bounds.bottom,
    onNavigate,
    items
  })
}

export function TaskContextMenu(): JSX.Element | null {
  const menu = useStore((state) => state.taskMenu)
  const task = useStore((state) => state.tasks.find((item) => item.id === menu?.taskId))
  const setTaskMenu = useStore((state) => state.setTaskMenu)
  const deleteTask = useStore((state) => state.deleteTask)
  const settleTask = useStore((state) => state.settleTask)
  const unarchiveTask = useStore((state) => state.unarchiveTask)
  const showBoard = useStore((state) => state.showBoard)
  const tasks = useStore((state) => state.tasks)
  const scoped = useStore((state) => state.view.kind === 'board' && state.view.sessionId === menu?.taskId)
  const savedPins = useSessionPins((state) => state.byWorkspace[task?.workspaceId ?? ''])
  const seenAt = useStore((state) => state.taskSeenAt[menu?.taskId ?? ''])
  const shippedArchiveMinutes = useStore((state) => state.settings?.shippedArchiveMinutes)
  const [custom, setCustom] = useState(false)
  const previousFocus = useRef(document.activeElement)
  const menuRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    return () => {
      const element = previousFocus.current
      if (element instanceof HTMLElement && element.isConnected) element.focus()
    }
  }, [])

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!element || !menu || confirming || custom) return
    const bounds = element.getBoundingClientRect()
    element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - bounds.width - 8))}px`
    element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - bounds.height - 8))}px`
    element.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
  }, [menu, confirming, custom])

  useEffect(() => {
    if (confirming || custom) {
      dialogRef.current?.showModal()
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) setTaskMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (useStore.getState().settingsOpen) return
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        setTaskMenu(null)
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])]
        const index = items.indexOf(document.activeElement as HTMLElement)
        items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
      }
    }
    const close = (): void => setTaskMenu(null)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
    }
  }, [confirming, custom, setTaskMenu])

  const confirmDelete = async (): Promise<void> => {
    if (!task || deleting) return
    setDeleting(true)
    setError(null)
    try {
      await deleteTask(task.id)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
      setDeleting(false)
    }
  }

  if (!menu || !task) return null

  const triage = (change: { read?: boolean; snoozedUntil?: number }): void => {
    setTaskMenu(null)
    void window.anvil.tasks.triage({ taskId: task.id, activityAt: taskActivityAt(task), ...change }).catch((cause: unknown) => {
      useToasts.getState().show({ id: `triage-${task.id}`, title: 'Could not update inbox', body: String(cause) })
    })
  }
  const unread = isTaskFinishedUnseen(task, seenAt)
  const snoozed = (task.triage?.snoozedUntil ?? 0) > Date.now()
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(9, 0, 0, 0)

  if (custom) return (
    <dialog ref={dialogRef} aria-label="Snooze task" className={cn(modal.panel, modal.width.narrow, 'm-auto text-fg backdrop:bg-black/55')}
      onCancel={() => setTaskMenu(null)}>
      <form onSubmit={(event) => {
        event.preventDefault()
        const value = new Date(String(new FormData(event.currentTarget).get('until'))).getTime()
        if (value > Date.now()) triage({ snoozedUntil: value })
        else setError('Choose a future time.')
      }}>
        <label className={modal.title}>Snooze until
          <input name="until" type="datetime-local" autoFocus required className="my-3 block w-full border border-line bg-raised p-2 text-sm" />
        </label>
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        <div className={modal.actions}>
          <button type="button" className={btn.ghost} onClick={() => setTaskMenu(null)}>Cancel</button>
          <button type="submit" className={btn.primary}>Snooze</button>
        </div>
      </form>
    </dialog>
  )

  const archived = isTaskSettled(task)
  const { view } = useStore.getState()
  const viewing = view.kind === 'task' && view.taskId === task.id
  const deadline = settlementDeadline(task, shippedArchiveMinutes)
  const session = task.kind === 'session'
  const pins = activePins(savedPins ?? [], tasks)
  const pinned = pins.includes(task.id)
  const hasChildren = session && tasks.some((item) => item.parentTaskId === task.id)
  const navigate = (action: () => void): void => {
    setTaskMenu(null)
    action()
    menu.onNavigate?.()
  }
  const archive = (): void => {
    setTaskMenu(null)
    const change = archived ? unarchiveTask : settleTask
    change(task.id).catch((cause: unknown) => {
      useToasts.getState().show({ id: `archive-${task.id}`, title: `Could not ${archived ? 'unarchive' : 'archive'} ${taskName(task)}`, body: cause instanceof Error ? cause.message : String(cause) })
    })
  }

  if (confirming) {
    return (
      <dialog
        ref={dialogRef}
        aria-labelledby="delete-task-title"
        aria-describedby="delete-task-description delete-task-warning"
        className={cn(modal.panel, modal.width.narrow, 'm-auto text-fg backdrop:bg-black/55')}
        onCancel={(event) => {
          event.preventDefault()
          if (!deleting) setTaskMenu(null)
        }}
      >
        <h2 id="delete-task-title" className={modal.title}>Delete task?</h2>
        <p id="delete-task-description" className={cn(modal.copy, 'break-words')}>
          Permanently delete &quot;{taskName(task)}&quot;, its output and review comments
          from Anvil? This cannot be undone.
        </p>
        {task.status === 'running' && (
          <p className={modal.copy}>The running agent will be stopped.</p>
        )}
        <p className={modal.copy}>Project files and Git branches will not be deleted.</p>
        <p id="delete-task-warning" className="mb-3.5 flex items-start gap-2 text-xs text-danger">
          <Icon icon="ban" size={16} className="shrink-0" aria-hidden="true" />
          <span>This permanently removes the task and its related records from database storage.</span>
        </p>
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        <div className={cn(modal.actions, 'justify-end')}>
          <button autoFocus className={btn.ghost} disabled={deleting} onClick={() => setTaskMenu(null)}>
            Cancel
          </button>
          <button
            className={cn(btn.danger, 'disabled:opacity-45 disabled:cursor-not-allowed')}
            disabled={deleting}
            onClick={() => void confirmDelete()}
          >
            {deleting ? 'Deleting…' : 'Delete task'}
          </button>
        </div>
      </dialog>
    )
  }

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Task actions"
      className="fixed z-[110] max-h-[calc(100dvh-16px)] min-w-36 overflow-y-auto rounded-ui-lg p-1 text-[13px] bg-overlay border border-line-strong shadow-[0_8px_24px_var(--float-shadow)]"
      style={{ left: menu.x, top: menu.y }}
    >
      {menu.items && <MenuGroup>
        {menu.items.map((item) => <MenuItem key={item.label} icon={item.icon} onClick={() => navigate(item.onSelect)}>{item.label}</MenuItem>)}
      </MenuGroup>}
      {session && task.settledAt === undefined && <MenuGroup>
        <MenuItem icon={pinned ? 'pin-off' : 'pin'} disabled={!pinned && pins.length === 9}
          title={!pinned && pins.length === 9 ? 'Unpin a session first' : undefined}
          onClick={() => {
            setTaskMenu(null)
            useSessionPins.getState().toggle(task, tasks)
          }}>{pinned ? 'Unpin session' : 'Pin session'}</MenuItem>
        {hasChildren && <MenuItem icon={FEATURE_ICON.board} onClick={() => navigate(() => showBoard(scoped ? undefined : task.id))}>
          {scoped ? 'Show all tasks on the board' : 'Show its tasks on the board'}
        </MenuItem>}
      </MenuGroup>}
      {task.settledAt === undefined && <MenuGroup>
        {task.deliveryStatus === 'reviewable' && <MenuItem icon="file-diff" onClick={() => navigate(() => {
          const { view, openTask } = useStore.getState()
          if (view.kind === 'task' && view.taskId === task.id) document.getElementById('task-tab-changes')?.click()
          else void openTask(task.id, 'changes')
        })}>Review changes</MenuItem>}
        {(task.status === 'succeeded' || task.status === 'failed') &&
          <MenuItem icon={unread ? 'mail-open' : 'mail'} onClick={() => triage({ read: unread })}>{unread ? 'Mark as read' : 'Mark as unread'}</MenuItem>}
        {snoozed ? <MenuItem icon="alarm-clock-off" onClick={() => triage({ snoozedUntil: 0 })}>Unsnooze</MenuItem> : <>
          <MenuItem icon="alarm-clock" onClick={() => triage({ snoozedUntil: Date.now() + 3600000 })}>Snooze for 1 hour</MenuItem>
          <MenuItem onClick={() => triage({ snoozedUntil: tomorrow.getTime() })}>Snooze until tomorrow at 9</MenuItem>
          <MenuItem onClick={() => setCustom(true)}>Snooze until…</MenuItem>
        </>}
      </MenuGroup>}
      {(archived || canSettleTask(task)) && <MenuItem icon={archived ? 'archive-restore' : 'archive'} onClick={archive}
        title={!archived && !viewing && deadline !== undefined ? `Archives automatically ${new Date(deadline).toLocaleString()}` : undefined}>
        {archived ? 'Unarchive' : 'Archive'}
      </MenuItem>}
      <MenuItem icon="trash" danger onClick={() => setConfirming(true)}>Delete</MenuItem>
    </div>
  )
}

function MenuGroup({ children }: { children: ReactNode }): JSX.Element {
  return <div role="group" className="mb-1 border-b border-line pb-1">{children}</div>
}

function MenuItem({ icon, danger, disabled, title, onClick, children }: {
  icon?: IconName
  danger?: boolean
  disabled?: boolean
  title?: string
  onClick: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <button type="button" role="menuitem" title={title} disabled={disabled} onClick={onClick}
      className={cn('flex w-full items-center min-h-7 gap-2 rounded-ui-sm px-2 py-1 text-left hover:bg-hover focus:bg-hover focus:outline-none disabled:opacity-45', danger ? 'text-danger' : 'text-soft hover:text-fg focus:text-fg')}>
      <span className="grid size-4 shrink-0 place-items-center">{icon && <Icon icon={icon} size={15} aria-hidden="true" />}</span>
      {children}
    </button>
  )
}
