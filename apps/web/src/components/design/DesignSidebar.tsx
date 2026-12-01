import type { JSX, ReactNode } from 'react'
import { useEffect, useState } from 'react'
import type { Design, DesignPage } from '@anvil/protocol/design'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { cn } from '../../ui'
import { DeleteConfirmationDialog } from '../DeleteConfirmationDialog'
import { DesignLibraryPanel } from './DesignLibraryPanel'
import { AnvilBrand, ModeSwitch, WindowTitlebar } from '../WindowTitlebar'

const ROW_ACTION = 'grid size-6 shrink-0 place-items-center text-faint opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline focus-visible:outline-accent'
const ADD = 'grid size-6 place-items-center text-faint hover:bg-hover hover:text-fg disabled:opacity-40 focus-visible:outline focus-visible:outline-accent'
const ROW = 'group flex h-7 items-center gap-1 pr-1.5'

type Editing = { kind: 'design' | 'page'; id: string; name: string }
type Deleting = { kind: 'design'; design: Design } | { kind: 'page'; page: DesignPage; frames: number }

function SectionHeader({ label, children }: { label: string; children?: ReactNode }): JSX.Element {
  return (
    <div className="flex h-8 shrink-0 items-center justify-between pr-1.5 pl-4">
      <span className="text-[11px] text-faint">{label}</span>
      {children}
    </div>
  )
}

function NameInput({ value, label, onChange, onDone, onCancel }: { value: string; label: string; onChange: (value: string) => void; onDone: () => void; onCancel: () => void }): JSX.Element {
  return (
    <input autoFocus aria-label={label} value={value} maxLength={80}
      className="mx-2 h-7 border border-accent bg-void px-2 text-xs text-fg outline-none"
      onChange={(event) => onChange(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={onDone}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') onCancel()
      }} />
  )
}

export function DesignSidebar(): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const activeDesignId = useStore((state) => state.activeDesignId)
  const setActiveDesign = useStore((state) => state.setActiveDesign)
  const setSettingsOpen = useStore((state) => state.setSettingsOpen)
  const projects = useStore((state) => state.projects)
  const canvas = useStore((state) => state.designCanvas)
  const setDesignCanvas = useStore((state) => state.setDesignCanvas)
  const pageId = useStore((state) => state.designPageId)
  const setDesignPage = useStore((state) => state.setDesignPage)
  const focusDesignFrame = useStore((state) => state.focusDesignFrame)
  const focusedFrameId = useStore((state) => state.designFocus?.frameId)
  const streamingFrameId = useStore((state) => state.designActivity?.streamingFrameId)
  const [designs, setDesigns] = useState<Design[]>([])
  const [tab, setTab] = useState<'layers' | 'library'>('layers')
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<Deleting | null>(null)
  const [error, setError] = useState<string | null>(null)
  const active = designs.find((design) => design.id === activeDesignId)
  const layers = canvas?.frames.filter((frame) => frame.page === pageId) ?? []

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

  const createDesign = (): Promise<void> => run(async () => {
    if (!workspaceId) return
    const design = await window.anvil.designs.create(workspaceId, 'Untitled design')
    setDesigns((list) => [...list, design])
    setActiveDesign(design.id)
    setEditing({ kind: 'design', id: design.id, name: design.name })
  })

  const createPage = (): Promise<void> => run(async () => {
    if (!workspaceId || !activeDesignId || !canvas) return
    const next = await window.anvil.designs.addPage(workspaceId, activeDesignId, `Page ${canvas.pages.length + 1}`)
    const page = next.pages.at(-1)!
    setDesignCanvas(next)
    setDesignPage(page.id)
    setEditing({ kind: 'page', id: page.id, name: page.name })
  })

  const rename = (): Promise<void> => run(async () => {
    const target = editing
    setEditing(null)
    const name = target?.name.trim()
    if (!workspaceId || !target || !name) return
    if (target.kind === 'design') {
      if (designs.find((design) => design.id === target.id)?.name === name) return
      const renamed = await window.anvil.designs.rename(workspaceId, target.id, name)
      setDesigns((list) => list.map((design) => design.id === renamed.id ? renamed : design))
    } else if (activeDesignId && canvas?.pages.find((page) => page.id === target.id)?.name !== name) {
      setDesignCanvas(await window.anvil.designs.renamePage(workspaceId, activeDesignId, target.id, name))
    }
  })

  const remove = async (target: Deleting): Promise<void> => {
    if (target.kind === 'page') {
      if (workspaceId && activeDesignId) setDesignCanvas(await window.anvil.designs.deletePage(workspaceId, activeDesignId, target.page.id))
      return
    }
    await window.anvil.designs.remove(target.design.workspaceId, target.design.id)
    const remaining = designs.filter((entry) => entry.id !== target.design.id)
    setDesigns(remaining)
    if (activeDesignId === target.design.id) setActiveDesign(remaining[0]?.id ?? null)
  }

  return (
    <aside aria-label="Design sidebar" className="flex min-h-0 flex-col border-r border-line bg-canvas max-[700px]:border-b max-[700px]:border-r-0">
      <WindowTitlebar>
        <AnvilBrand />
        <ModeSwitch className="ml-1.5" />
      </WindowTitlebar>
      <nav aria-label="Designs" className="flex max-h-[30%] shrink-0 flex-col border-b border-line pb-1.5">
        <SectionHeader label="Designs">
          <button type="button" className={ADD} aria-label="New design" title="New design" disabled={!workspaceId} onClick={() => void createDesign()}>
            <span aria-hidden="true">+</span>
          </button>
        </SectionHeader>
        <div className="min-h-0 overflow-y-auto">
          {designs.length === 0 && <p className="px-4 py-1 text-xs text-faint">No designs yet</p>}
          {designs.map((design) => editing?.kind === 'design' && editing.id === design.id
            ? <NameInput key={design.id} label="Design name" value={editing.name} onChange={(name) => setEditing({ ...editing, name })}
              onDone={() => void rename()} onCancel={() => setEditing(null)} />
            : <div key={design.id} className={cn(ROW, design.id === activeDesignId ? 'bg-overlay text-fg' : 'text-dim hover:bg-hover hover:text-fg')}>
              <button aria-current={design.id === activeDesignId ? 'page' : undefined}
                className="flex h-full min-w-0 flex-1 items-center gap-2 pl-4 text-left text-[13px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
                onClick={() => setActiveDesign(design.id)} onDoubleClick={() => setEditing({ kind: 'design', id: design.id, name: design.name })}>
                <span className="truncate">{design.name}</span>
              </button>
              <button className={ROW_ACTION} aria-label={`Rename ${design.name}`} title="Rename"
                onClick={() => setEditing({ kind: 'design', id: design.id, name: design.name })}>
                <Icon icon="pencil" size={12} aria-hidden="true" />
              </button>
              <button className={ROW_ACTION} aria-label={`Delete ${design.name}`} title="Delete"
                onClick={() => setDeleting({ kind: 'design', design })}>
                <Icon icon="trash" size={12} aria-hidden="true" />
              </button>
            </div>)}
        </div>
      </nav>
      {active && <>
        <div role="tablist" aria-label="Design panels" className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5">
          {(['layers', 'library'] as const).map((name) => (
            <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}
              className={cn('flex h-7 items-center gap-1.5 px-2.5 text-xs capitalize focus-visible:outline focus-visible:outline-accent',
                tab === name ? 'bg-overlay text-fg' : 'text-dim hover:text-fg')}>
              {name === 'layers' && <Icon icon="layers" size={13} aria-hidden="true" />}
              {name}
            </button>
          ))}
        </div>
        {tab === 'layers' ? <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
          <section aria-label="Pages" className="shrink-0 border-b border-line pb-1.5">
            <SectionHeader label="Pages">
              <button type="button" className={ADD} aria-label="New page" title="New page" disabled={!canvas} onClick={() => void createPage()}>
                <span aria-hidden="true">+</span>
              </button>
            </SectionHeader>
            <ul className="max-h-40 overflow-y-auto">
              {canvas?.pages.map((page) => <li key={page.id}>
                {editing?.kind === 'page' && editing.id === page.id
                  ? <NameInput label="Page name" value={editing.name} onChange={(name) => setEditing({ ...editing, name })}
                    onDone={() => void rename()} onCancel={() => setEditing(null)} />
                  : <div className={cn(ROW, page.id === pageId ? 'bg-overlay text-fg' : 'text-dim hover:bg-hover hover:text-fg')}>
                    <button aria-current={page.id === pageId ? 'page' : undefined}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 pl-4 text-left text-[13px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
                      onClick={() => setDesignPage(page.id)} onDoubleClick={() => setEditing({ kind: 'page', id: page.id, name: page.name })}>
                      <span className="truncate">{page.name}</span>
                    </button>
                    <button className={ROW_ACTION} aria-label={`Rename ${page.name}`} title="Rename"
                      onClick={() => setEditing({ kind: 'page', id: page.id, name: page.name })}>
                      <Icon icon="pencil" size={12} aria-hidden="true" />
                    </button>
                    {canvas.pages.length > 1 && <button className={ROW_ACTION} aria-label={`Delete ${page.name}`} title="Delete"
                      onClick={() => setDeleting({ kind: 'page', page, frames: canvas.frames.filter((frame) => frame.page === page.id).length })}>
                      <Icon icon="trash" size={12} aria-hidden="true" />
                    </button>}
                  </div>}
              </li>)}
            </ul>
          </section>
          <section aria-label="Layers" className="flex min-h-0 flex-1 flex-col">
            <SectionHeader label="Layers" />
            <ul className="min-h-0 flex-1 overflow-y-auto pb-2">
              {canvas && layers.length === 0 && <li className="px-4 py-1 text-xs text-faint">No frames on this page</li>}
              {layers.map((frame) => <li key={frame.id}>
                <button type="button" title={`${frame.name} · ${frame.width}×${frame.height}`}
                  className={cn('flex h-7 w-full items-center gap-2 px-4 text-left text-[13px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent',
                    frame.id === focusedFrameId ? 'bg-overlay text-fg' : 'text-dim hover:bg-hover hover:text-fg')}
                  onClick={() => focusDesignFrame(frame.id)}>
                  <span aria-hidden="true" className={cn('shrink-0 font-mono text-xs', frame.id === streamingFrameId ? 'text-accent motion-safe:animate-pulse' : 'text-faint')}>#</span>
                  <span className="min-w-0 flex-1 truncate">{frame.name}</span>
                  {frame.locked && <span className="shrink-0 font-mono text-[10px] text-faint">baseline</span>}
                </button>
              </li>)}
            </ul>
          </section>
        </div> : <div role="tabpanel" className="flex min-h-0 flex-1 flex-col"><DesignLibraryPanel /></div>}
      </>}
      {!active && <div className="flex-1" />}
      {error && <p role="alert" className="shrink-0 px-4 py-2 text-xs text-danger">{error}</p>}
      {active && workspaceId && <label className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2 text-[11px] text-faint"
        title="A linked project lets the design agent read its code and capture screens of the running app for a redesign.">
        Project
        <select value={active.projectId ?? ''} aria-label="Linked project"
          className="h-6 min-w-0 flex-1 border border-line-strong bg-void px-1 text-xs text-fg"
          onChange={(event) => void run(async () => {
            const linked = await window.anvil.designs.link(workspaceId, active.id, event.target.value || null)
            setDesigns((list) => list.map((design) => design.id === linked.id ? linked : design))
          })}>
          <option value="">none</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>}
      <div className="mx-2.5 mb-2 flex shrink-0 gap-1 border-t border-line pt-2">
        <button className="flex h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent"
          onClick={() => setSettingsOpen(true)}>
          <Icon icon="settings" size={16} className="shrink-0" aria-hidden="true" />
          <span className="truncate">Settings</span>
        </button>
      </div>
      {deleting?.kind === 'design' && <DeleteConfirmationDialog title="Delete design" name={deleting.design.name} description="Delete {name}?"
        fileNotice="Its folder and every file in it are removed from Anvil's app data." confirmLabel="Delete design"
        onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
      {deleting?.kind === 'page' && <DeleteConfirmationDialog title="Delete page" name={deleting.page.name} description="Delete {name}?"
        fileNotice={deleting.frames ? `Its ${deleting.frames === 1 ? 'frame is' : `${deleting.frames} frames are`} deleted with it.` : 'The page is empty.'}
        confirmLabel="Delete page" onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
    </aside>
  )
}
