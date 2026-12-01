import type { JSX } from 'react'
import { useEffect, useState } from 'react'
import type { Design } from '@anvil/protocol/design'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { cn } from '../../ui'
import { DeleteConfirmationDialog } from '../DeleteConfirmationDialog'
import { AnvilBrand, ModeSwitch, WindowTitlebar } from '../WindowTitlebar'

const ROW_ACTION = 'grid size-6 shrink-0 place-items-center text-faint hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent'

export function DesignSidebar(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const activeDesignId = useStore((state) => state.activeDesignId)
  const setActiveDesign = useStore((state) => state.setActiveDesign)
  const setSettingsOpen = useStore((state) => state.setSettingsOpen)
  const [designs, setDesigns] = useState<Design[]>([])
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState<Design | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!workspaceId) return
    let current = true
    window.anvil.designs.list(workspaceId).then((list) => {
      if (!current) return
      setDesigns(list)
      const { activeDesignId } = useStore.getState()
      if (!list.some((design) => design.id === activeDesignId)) setActiveDesign(list[0]?.id ?? null)
    }, (cause: Error) => { if (current) setError(cause.message) })
    return () => { current = false }
  }, [workspaceId, setActiveDesign])

  const run = async (action: () => Promise<void>): Promise<void> => {
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const create = (): Promise<void> => run(async () => {
    if (!workspaceId) return
    const design = await window.anvil.designs.create(workspaceId, 'Untitled design')
    setDesigns((list) => [...list, design])
    setActiveDesign(design.id)
    setEditing({ id: design.id, name: design.name })
  })

  const rename = (): Promise<void> => run(async () => {
    const target = editing
    setEditing(null)
    const name = target?.name.trim()
    if (!workspaceId || !target || !name || designs.find((design) => design.id === target.id)?.name === name) return
    const renamed = await window.anvil.designs.rename(workspaceId, target.id, name)
    setDesigns((list) => list.map((design) => design.id === renamed.id ? renamed : design))
  })

  const remove = async (design: Design): Promise<void> => {
    await window.anvil.designs.remove(design.workspaceId, design.id)
    const remaining = designs.filter((entry) => entry.id !== design.id)
    setDesigns(remaining)
    if (activeDesignId === design.id) setActiveDesign(remaining[0]?.id ?? null)
  }

  return (
    <aside aria-label="Design sidebar" className="flex min-h-0 flex-col border-r border-line bg-canvas max-[700px]:border-b max-[700px]:border-r-0">
      <WindowTitlebar>
        <AnvilBrand />
        <ModeSwitch className="ml-1.5" />
      </WindowTitlebar>
      <div className="flex shrink-0 flex-col gap-2 px-2.5 pb-3">
        <button className="flex h-9 shrink-0 items-center gap-2 bg-accent px-2.5 text-xs font-semibold text-canvas enabled:hover:brightness-110 disabled:bg-overlay disabled:text-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          disabled={!workspaceId} onClick={() => void create()}>
          <Icon icon="pencil" size={16} aria-hidden="true" />
          New Design
        </button>
      </div>
      <nav aria-label="Designs" className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t border-line pt-1 pb-2">
        <p className="px-4 py-1.5 font-mono text-[10px] tracking-[0.12em] text-faint uppercase">designs</p>
        {designs.length === 0 && <p className="px-4 py-2 font-mono text-xs text-faint">no designs yet</p>}
        {designs.map((design) => editing?.id === design.id
          ? <input key={design.id} autoFocus aria-label="Design name" value={editing.name} maxLength={80}
            className="mx-2.5 h-[30px] border border-accent bg-void px-1.5 font-mono text-xs text-fg outline-none"
            onChange={(event) => setEditing({ id: design.id, name: event.target.value })}
            onFocus={(event) => event.target.select()}
            onBlur={() => void rename()}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') setEditing(null)
            }} />
          : <div key={design.id} className={cn('group flex h-[30px] items-center gap-1 pr-2', design.id === activeDesignId ? 'row-selected text-fg' : 'text-dim hover:bg-hover hover:text-fg')}>
            <button aria-current={design.id === activeDesignId ? 'page' : undefined}
              className="flex h-full min-w-0 flex-1 items-center gap-2 pl-4 text-left font-mono text-xs focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
              onClick={() => setActiveDesign(design.id)} onDoubleClick={() => setEditing({ id: design.id, name: design.name })}>
              <span aria-hidden="true" className={design.id === activeDesignId ? 'text-accent' : 'text-faint'}>{design.id === activeDesignId ? '▸' : '·'}</span>
              <span className="truncate">{design.name}</span>
            </button>
            <button className={cn(ROW_ACTION, 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')} aria-label={`Rename ${design.name}`} title="Rename"
              onClick={() => setEditing({ id: design.id, name: design.name })}>
              <Icon icon="pencil" size={13} aria-hidden="true" />
            </button>
            <button className={cn(ROW_ACTION, 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')} aria-label={`Delete ${design.name}`} title="Delete"
              onClick={() => setDeleting(design)}>
              <Icon icon="trash" size={13} aria-hidden="true" />
            </button>
          </div>)}
        {error && <p role="alert" className="px-4 py-2 text-xs text-danger">{error}</p>}
      </nav>
      <div className="mx-2.5 mt-2 mb-2 flex shrink-0 gap-1 border-t border-line pt-2">
        <button className="flex h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent"
          onClick={() => setSettingsOpen(true)}>
          <Icon icon="settings" size={16} className="shrink-0" aria-hidden="true" />
          <span className="truncate">Settings</span>
        </button>
      </div>
      {deleting && <DeleteConfirmationDialog title="Delete design" name={deleting.name} description="Delete {name}?"
        fileNotice="Its folder and every file in it are removed from Anvil's app data." confirmLabel="Delete design"
        onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
    </aside>
  )
}
