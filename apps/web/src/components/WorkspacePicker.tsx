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

const avatarColors = [
  'bg-sky-400/15 text-sky-300', 'bg-violet-400/15 text-violet-300',
  'bg-amber-400/15 text-amber-300', 'bg-teal-400/15 text-teal-300',
  'bg-rose-400/15 text-rose-300', 'bg-lime-400/15 text-lime-300'
]

function WorkspaceAvatar({ workspace, large = false }: { workspace: Workspace; large?: boolean }): JSX.Element {
  let hash = 0
  for (const char of workspace.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return <span aria-hidden="true" className={cn('grid shrink-0 place-items-center rounded-md font-semibold',
    large ? 'size-8 text-sm' : 'size-6 text-xs', avatarColors[hash % avatarColors.length])}>
    {[...workspace.name][0]?.toUpperCase()}
  </span>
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
  const [query, setQuery] = useState('')
  const [actions, setActions] = useState<string | null>(null)
  const actionTrigger = useRef<HTMLButtonElement | null>(null)
  const matches = workspaces.filter(({ name }) => name.toLowerCase().includes(query.trim().toLowerCase()))
  const selected = workspaces.find((workspace) => workspace.id === value)

  useEffect(() => { setOpen(false); setEditing(null) }, [collapsed])
  useEffect(() => { setOpen(false) }, [value])
  useEffect(() => {
    if (!open) {
      setQuery('')
      setActions(null)
      return
    }
    menuRef.current?.querySelector<HTMLElement>('input, [aria-current="true"]')?.focus()
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !activeRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useEffect(() => {
    if (actions) menuRef.current?.querySelector<HTMLButtonElement>('[data-actions] button')?.focus()
  }, [actions])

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
  const item = 'flex items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-hover focus-visible:outline-1 focus-visible:outline-accent disabled:opacity-35'

  return <div role="group" aria-label="Workspaces" className="relative shrink-0 border-t border-line bg-void p-2"
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
    <button ref={activeRef} type="button" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? `${id}-menu` : undefined} title={selected?.name} disabled={!selected}
      className={cn('flex w-full items-center gap-2.5 rounded-md p-1.5 text-left text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent', open && 'bg-overlay')}
      onClick={() => setOpen(!open)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) }
        if (event.key === 'Escape') setOpen(false)
      }}>
      {selected && <WorkspaceAvatar workspace={selected} large />}
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] leading-4 text-dim">Workspace</span>
        <span className="block truncate text-[13px] font-semibold">{selected?.name}</span>
      </span>
      <Icon icon={open ? 'chevron-down' : 'chevron-up'} size={16} className="shrink-0 text-dim" aria-hidden="true" />
    </button>
    {open && selected && <div ref={menuRef} id={`${id}-menu`} role="dialog" aria-label="Workspaces"
      className="absolute inset-x-2 bottom-full z-30 flex max-h-[calc(100dvh-76px)] flex-col rounded-lg border border-line-strong bg-overlay p-1.5 text-fg shadow-xl"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (actions) {
            setActions(null)
            actionTrigger.current?.focus()
          } else {
            setOpen(false)
            restoreFocus()
          }
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled, [aria-expanded])')]
          const next = items.indexOf(document.activeElement as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)
          items[(next + items.length) % items.length]?.focus()
        }
      }}>
      <h2 className="px-2 py-2 text-xs font-medium text-dim">Workspaces</h2>
      {workspaces.length > 5 && <input type="search" aria-label="Search workspaces" placeholder="Search workspaces"
        className={cn(field.sized, 'mb-1.5')} value={query}
        onChange={(event) => { setQuery(event.target.value); setActions(null) }} />}
      <div className="max-h-72 min-h-0 overflow-y-auto">
        {matches.map((workspace) => {
          const current = workspace.id === value
          const expanded = actions === workspace.id
          return <div key={workspace.id}>
            <div className={cn('flex items-center rounded-md hover:bg-hover', current && 'bg-accent/10')}>
              <button type="button" aria-current={current} title={workspace.name}
                className={cn(item, 'min-w-0 flex-1 gap-2.5 font-medium focus-visible:-outline-offset-1')}
                onClick={() => { if (current) { setOpen(false); restoreFocus() } else void choose(workspace.id) }}>
                <WorkspaceAvatar workspace={workspace} />
                <span className="flex-1 truncate">{workspace.name}</span>
                {current && <Icon icon="check" size={15} className="shrink-0 text-accent" aria-hidden="true" />}
              </button>
              <button type="button" className={cn(item, 'mr-1 size-7 justify-center text-dim hover:text-fg')}
                aria-label={`Actions for ${workspace.name}`} aria-expanded={expanded}
                onClick={(event) => { actionTrigger.current = event.currentTarget; setActions(expanded ? null : workspace.id) }}>
                <span aria-hidden="true" className="text-lg leading-none">⋯</span>
              </button>
            </div>
            {expanded && <div data-actions className="ml-6 flex flex-col border-l border-line pl-1">
              <button type="button" className={item} onClick={() => { setOpen(false); setEditing(workspace) }}>Rename workspace</button>
              <button type="button" className={cn(item, 'text-danger')} disabled={workspaces.length === 1}
                title={workspaces.length === 1 ? 'Anvil must have at least one workspace' : undefined}
                onClick={() => { setOpen(false); setDeleting(workspace) }}>Delete workspace</button>
            </div>}
          </div>
        })}
        {!matches.length && <p role="status" className="p-3 text-center text-xs text-dim">No matching workspaces</p>}
      </div>
      <div className="mt-1.5 border-t border-line pt-1.5">
        <button type="button" className={cn(item, 'w-full gap-2.5 font-medium')} onClick={() => { setOpen(false); setEditing('create') }}>
          <Icon icon="plus" size={16} className="mx-1 text-dim" aria-hidden="true" />
          Create workspace
        </button>
      </div>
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
