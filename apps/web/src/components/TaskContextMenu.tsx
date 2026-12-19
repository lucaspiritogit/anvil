import type { JSX, MouseEvent } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { canSettleTask } from '@anvil/protocol/task-settlement'
import { isTaskFinishedUnseen, taskActivityAt } from '@anvil/protocol/task-review'
import { Icon } from '../icons'
import { useStore } from '../state/store'
import { useToasts } from '../state/toasts'
import { taskName } from '../task-name'
import { btn, cn, modal } from '../ui'

export function openTaskContextMenu(event: MouseEvent<HTMLElement>, taskId: string): void {
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.focus()
  const bounds = event.currentTarget.getBoundingClientRect()
  useStore.getState().setTaskMenu({
    taskId,
    x: event.clientX || bounds.left,
    y: event.clientY || bounds.bottom
  })
}

export function TaskContextMenu(): JSX.Element | null {
  const menu = useStore((state) => state.taskMenu)
  const task = useStore((state) => state.tasks.find((item) => item.id === menu?.taskId))
  const setTaskMenu = useStore((state) => state.setTaskMenu)
  const deleteTask = useStore((state) => state.deleteTask)
  const settleTask = useStore((state) => state.settleTask)
  const seenAt = useStore((state) => state.taskSeenAt[menu?.taskId ?? ''])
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
    element.querySelector('button')?.focus()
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
        const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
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
  const item = 'block w-full px-3 py-1.5 text-left text-soft hover:bg-hover focus:bg-hover focus:outline-none'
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

  const archive = (): void => {
    setTaskMenu(null)
    settleTask(task.id).catch((cause: unknown) => {
      useToasts.getState().show({ id: `archive-${task.id}`, title: `Could not archive ${taskName(task)}`, body: cause instanceof Error ? cause.message : String(cause) })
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
      className="fixed z-[110] max-h-[calc(100dvh-16px)] min-w-36 overflow-y-auto rounded-ui-md p-1 text-[13px] bg-overlay border border-line-strong shadow-md"
      style={{ left: menu.x, top: menu.y }}
    >
      {task.settledAt === undefined && <div className="mb-1 border-b border-line pb-1">
        {task.deliveryStatus === 'reviewable' && <button role="menuitem" className={item} onClick={() => {
          setTaskMenu(null)
          const { view, openTask } = useStore.getState()
          if (view.kind === 'task' && view.taskId === task.id) document.getElementById('task-tab-changes')?.click()
          else void openTask(task.id, 'changes')
        }}>Review changes</button>}
        {(task.status === 'succeeded' || task.status === 'failed') &&
          <button role="menuitem" className={item} onClick={() => triage({ read: unread })}>{unread ? 'Mark as read' : 'Mark as unread'}</button>}
        {snoozed ? <button role="menuitem" className={item} onClick={() => triage({ snoozedUntil: 0 })}>Unsnooze</button> : <>
          <button role="menuitem" className={item} onClick={() => triage({ snoozedUntil: Date.now() + 3600000 })}>Snooze for 1 hour</button>
          <button role="menuitem" className={item} onClick={() => triage({ snoozedUntil: tomorrow.getTime() })}>Snooze until tomorrow at 9</button>
          <button role="menuitem" className={item} onClick={() => setCustom(true)}>Snooze until…</button>
        </>}
      </div>}
      {canSettleTask(task) && <button
        role="menuitem"
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-soft hover:bg-hover focus:bg-hover focus:outline-none"
        onClick={archive}
      >
        <Icon icon="archive" size={16} className="shrink-0" aria-hidden="true" />
        Archive
      </button>}
      <button
        role="menuitem"
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger hover:bg-hover focus:bg-hover focus:outline-none"
        onClick={() => setConfirming(true)}
      >
        <Icon icon="trash" size={16} className="shrink-0" aria-hidden="true" />
        Delete
      </button>
    </div>
  )
}
