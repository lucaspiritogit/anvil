import { useEffect, useId, useRef, useState, type JSX } from 'react'
import { flushSync } from 'react-dom'
import { Icon } from '../icons'
import { MAX_WORKSPACE_NAME_LENGTH, type Workspace } from '@anvil/protocol/types'
import { useStore } from '../state/store'
import { btn, cn, field, modal } from '../ui'
import { DeleteConfirmationDialog } from './DeleteConfirmationDialog'

function WorkspaceNameDialog({ workspace, onClose, onCreated }: {
  workspace: Workspace | null
  onClose: () => void
  onCreated: () => void
}): JSX.Element {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const submitting = useRef(false)
  const [name, setName] = useState(workspace?.name ?? '')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const workspaces = useStore((state) => state.workspaces)
  const normalized = name.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  const validation = !normalized ? 'Enter a workspace name.'
    : normalized.length > MAX_WORKSPACE_NAME_LENGTH || /[\p{Cc}\p{Cf}]/u.test(name)
      ? `Use up to ${MAX_WORKSPACE_NAME_LENGTH} characters without control characters.`
      : workspaces.some((item) => item.id !== workspace?.id && item.name.toLowerCase() === normalized.toLowerCase())
        ? 'A workspace with that name already exists.' : ''

  useEffect(() => {
    dialog.current?.showModal()
    return () => dialog.current?.close()
  }, [])

  const submit = async (): Promise<void> => {
    if (submitting.current) return
    if (validation) { setError(validation); return }
    submitting.current = true
    setPending(true)
    setError('')
    try {
      if (workspace) await useStore.getState().renameWorkspace(workspace.id, normalized)
      else await useStore.getState().createWorkspace(normalized)
      onClose()
      if (!workspace) onCreated()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save workspace. Try again.')
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  return <dialog ref={dialog} aria-labelledby={`${id}-title`} aria-describedby={workspace ? undefined : `${id}-description`}
    className={cn(modal.panel, modal.width.narrow, 'm-auto text-fg backdrop:bg-black/55')}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.key !== 'Tab') return
      const controls = event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)')
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }}
    onCancel={(event) => { event.preventDefault(); if (!submitting.current) onClose() }}>
    <form onSubmit={(event) => { event.preventDefault(); void submit() }} aria-busy={pending}>
      <h2 id={`${id}-title`} className={modal.title}>{workspace ? 'Rename workspace' : 'Create workspace'}</h2>
      {!workspace && <p id={`${id}-description`} className={modal.copy}>Start with default settings and signed-out agents. Set up your accounts after creating the workspace.</p>}
      <label className={field.wrap} htmlFor={`${id}-name`}>
        <span className={field.label}>Workspace name</span>
        <input id={`${id}-name`} autoFocus autoComplete="off" className={field.sized} value={name} disabled={pending}
          aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => { setName(event.target.value); setError('') }} />
      </label>
      {error && <p id={`${id}-error`} role="alert" className="text-xs text-danger">{error}</p>}
      <div className={cn(modal.actions, 'justify-end')}>
        <button type="button" className={btn.ghost} disabled={pending} onClick={onClose}>Cancel</button>
        <button type="submit" className={btn.primary} disabled={pending}>{pending ? 'Saving…' : workspace ? 'Save name' : 'Create workspace'}</button>
      </div>
    </form>
  </dialog>
}

export function WorkspacePicker(): JSX.Element {
  const id = useId()
  const activeRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const selecting = useRef(false)
  const workspaces = useStore((state) => state.workspaces)
  const value = useStore((state) => state.activeWorkspaceId)
  const switching = useStore((state) => state.workspaceSwitching)
  const collapsed = useStore((state) => state.sidebarCollapsed)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Workspace | 'create' | null>(null)
  const [deleting, setDeleting] = useState<Workspace | null>(null)
  const selected = workspaces.find((workspace) => workspace.id === value)

  useEffect(() => { setOpen(false); setEditing(null) }, [collapsed])
  useEffect(() => { setOpen(false) }, [value])
  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector('button')?.focus()
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !activeRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const restoreFocus = (): void => activeRef.current?.focus()
  const choose = async (workspaceId: string): Promise<void> => {
    if (selecting.current || switching) return
    selecting.current = true
    try {
      await useStore.getState().selectWorkspace(workspaceId)
    } finally {
      selecting.current = false
      // Commit the new composer and remove inert before returning keyboard focus.
      flushSync(() => setOpen(false))
      restoreFocus()
    }
  }
  const closeDialog = (): void => { flushSync(() => { setEditing(null); setDeleting(null) }); restoreFocus() }
  const tile = 'grid size-[30px] shrink-0 place-items-center font-mono text-xs font-semibold'
  const space = 'flex h-8 shrink-0 items-center border border-line-strong text-dim hover:border-dim hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent'
  const item = 'block w-full px-3 py-1.5 text-left text-xs hover:bg-hover focus:bg-hover focus:outline-none disabled:cursor-not-allowed disabled:opacity-35'

  return <div role="group" aria-label="Workspaces" className="relative flex shrink-0 items-center gap-1.5 border-t border-line bg-void px-2.5 py-2">
    <button ref={activeRef} type="button" aria-pressed="true" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? `${id}-menu` : undefined} title={selected?.name} disabled={!selected}
      className="flex h-8 min-w-24 flex-1 items-center gap-2 border border-accent bg-overlay pr-2 text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      onClick={() => setOpen(!open)}
      onKeyDown={(event) => { if (!open && event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) } }}>
      <span aria-hidden="true" className={cn(tile, 'bg-accent text-canvas')}>{[...(selected?.name ?? '')][0]?.toUpperCase()}</span>
      <span className="min-w-0 flex-1 truncate text-left text-[12.5px] font-semibold">{selected?.name}</span>
      <Icon icon="chevrons-up-down" size={14} className="shrink-0 text-dim" aria-hidden="true" />
    </button>
    {workspaces.length > 1 && <div className="flex min-w-0 gap-1.5 overflow-x-auto [scrollbar-width:none]">
      {workspaces.filter((workspace) => workspace.id !== value).map((workspace) => <button key={workspace.id} type="button"
        aria-pressed="false" aria-label={workspace.name} title={workspace.name} className={space}
        onClick={() => void choose(workspace.id)}>
        <span aria-hidden="true" className={tile}>{[...workspace.name][0]?.toUpperCase()}</span>
      </button>)}
    </div>}
    <button type="button" aria-label="New workspace" title="New workspace" className={cn(space, 'w-8 justify-center border-dashed')}
      onClick={() => { setOpen(false); setEditing('create') }}>
      <Icon icon="plus" size={14} aria-hidden="true" />
    </button>
    {open && selected && <div ref={menuRef} id={`${id}-menu`} role="menu" aria-label={`Workspace actions: ${selected.name}`}
      className="absolute inset-x-2.5 bottom-full z-30 border border-line-strong bg-overlay p-1 shadow-[0_0_0_1px_var(--color-void)]"
      onKeyDown={(event) => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          restoreFocus()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
          const next = items.indexOf(document.activeElement as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)
          items[(next + items.length) % items.length]?.focus()
        }
      }}>
      <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); setEditing(selected) }}>Rename workspace</button>
      <button type="button" role="menuitem" className={item} onClick={() => { setOpen(false); setEditing('create') }}>Create workspace</button>
      <button type="button" role="menuitem" className={cn(item, 'text-danger')} disabled={workspaces.length === 1}
        title={workspaces.length === 1 ? 'Anvil must have at least one workspace' : undefined}
        onClick={() => { setOpen(false); setDeleting(selected) }}>Delete workspace</button>
    </div>}
    {editing && <WorkspaceNameDialog workspace={editing === 'create' ? null : editing} onClose={closeDialog}
      onCreated={() => useStore.setState({ settingsOpen: true, settingsSection: 'providers' })} />}
    {deleting && <DeleteConfirmationDialog title="Delete workspace?" name={deleting.name}
      description={'Remove "{name}" and its projects and tasks from Anvil? This cannot be undone.'}
      fileNotice="The workspace folder on disk will not be deleted." confirmLabel="Delete workspace"
      onConfirm={() => useStore.getState().removeWorkspace(deleting.id)}
      onClose={closeDialog} />}
  </div>
}
