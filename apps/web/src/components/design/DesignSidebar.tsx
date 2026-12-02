import type { JSX, ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { Design, DesignPage } from '@anvil/protocol/design'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { cn } from '../../ui'
import { DeleteConfirmationDialog } from '../DeleteConfirmationDialog'
import { DesignLibraryPanel } from './DesignLibraryPanel'
import { DesignLayerTree } from './DesignLayerTree'
import { DesignProjectPicker } from './DesignProjectPicker'
import { DesignExportMenu, type DesignExportMenuState } from './DesignExportMenu'
import { DesignPdfDialog } from './DesignPdfDialog'
import { DESIGN_BUNDLE_ACCEPT, draggingFiles, droppedDesignBundle } from '../../state/design-bundle-file'
import { AnvilBrand, ModeSwitch, WindowTitlebar } from '../WindowTitlebar'

const ROW_ACTION = 'grid size-6 shrink-0 place-items-center text-faint opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:text-faint disabled:hover:bg-transparent focus-visible:opacity-100 focus-visible:outline focus-visible:outline-accent'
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
  const designs = useStore((state) => state.designs)
  const setDesigns = useStore((state) => state.setDesigns)
  const activeProjectId = useStore((state) => state.activeProjectId)
  const linkDesign = useStore((state) => state.linkDesign)
  const focusDesignProject = useStore((state) => state.focusDesignProject)
  const canvas = useStore((state) => state.designCanvas)
  const setDesignCanvas = useStore((state) => state.setDesignCanvas)
  const pageId = useStore((state) => state.designPageId)
  const setDesignPage = useStore((state) => state.setDesignPage)
  const setInspectorSlot = useStore((state) => state.setDesignInspectorSlot)
  const [tab, setTab] = useState<'layers' | 'library'>('layers')
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<Deleting | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [projectPickerOpen, setProjectPickerOpen] = useState(false)
  const active = designs.find((design) => design.id === activeDesignId)
  const drafts = useStore((state) => state.designActivity?.drafts)
  const transfer = useStore((state) => state.designTransfer)
  const agentWriting = useStore((state) => Boolean(state.designActivity))
  const exportDesign = useStore((state) => state.exportDesign)
  const importDesign = useStore((state) => state.importDesign)
  const dismissTransferError = useStore((state) => state.dismissDesignTransferError)
  const importInput = useRef<HTMLInputElement>(null)
  const [dropping, setDropping] = useState(false)
  const [exportMenu, setExportMenu] = useState<DesignExportMenuState | null>(null)
  const [pdfDesign, setPdfDesign] = useState<Design | null>(null)
  const importBlocked = !workspaceId || transfer.busy !== null || agentWriting
  const exportBlocked = (designId: string): boolean => transfer.busy !== null || (agentWriting && designId === activeDesignId)
  const layers = canvas?.frames.filter((frame) => frame.page === pageId && !drafts?.includes(frame.id)) ?? []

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
  }, [workspaceId, setActiveDesign, setDesigns])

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
    const created = await window.anvil.designs.create(workspaceId, 'Untitled design')
    const design = activeProjectId && projects.some((project) => project.id === activeProjectId)
      ? await linkDesign(created.id, activeProjectId).catch(() => created)
      : created
    setDesigns((list) => [...list, design])
    setActiveDesign(design.id)
    setEditing({ kind: 'design', id: design.id, name: design.name })
    focusDesignProject()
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
    <aside aria-label="Design sidebar" aria-busy={transfer.busy !== null}
      className={cn('flex min-h-0 flex-col border-r border-line bg-canvas max-[700px]:border-b max-[700px]:border-r-0', dropping && 'outline outline-2 -outline-offset-2 outline-accent')}
      onDragOver={(event) => {
        if (!draggingFiles(event.dataTransfer) || importBlocked) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        setDropping(true)
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false) }}
      onDrop={(event) => {
        setDropping(false)
        const file = droppedDesignBundle(event.dataTransfer)
        if (!file || importBlocked) return
        event.preventDefault()
        void importDesign(file)
      }}>
      <WindowTitlebar>
        <AnvilBrand />
      </WindowTitlebar>
      <ModeSwitch className="mb-1.5" />
      <nav aria-label="Designs" className="flex max-h-[30%] shrink-0 flex-col border-b border-line pb-1.5">
        <SectionHeader label="Designs">
          <span className="flex items-center">
            <input ref={importInput} type="file" accept={DESIGN_BUNDLE_ACCEPT} className="hidden" aria-label="Design bundle file" tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void importDesign(file)
              }} />
            <button type="button" className={ADD} aria-label="Import design…" title={agentWriting ? 'Wait for the design agent to finish' : 'Import design…'}
              disabled={importBlocked} onClick={() => importInput.current?.click()}>
              <Icon icon="upload" size={12} aria-hidden="true" />
            </button>
            <button type="button" className={ADD} aria-label="New design" title="New design" disabled={!workspaceId} onClick={() => void createDesign()}>
              <span aria-hidden="true">+</span>
            </button>
          </span>
        </SectionHeader>
        {transfer.busy && <p role="status" className="flex items-center gap-1.5 px-4 py-1 text-xs text-dim">
          <Icon icon="loader" size={12} className="animate-spin" aria-hidden="true" />
          {transfer.busy === 'importing' ? 'Importing design…' : 'Exporting design…'}
        </p>}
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
              <button className={cn(ROW_ACTION, exportMenu?.design.id === design.id && 'opacity-100')} aria-label={`Export ${design.name}`}
                aria-haspopup="menu" aria-expanded={exportMenu?.design.id === design.id}
                title={exportBlocked(design.id) && agentWriting ? 'Wait for the design agent to finish' : 'Export…'}
                disabled={exportBlocked(design.id)} onClick={(event) => {
                  const trigger = event.currentTarget
                  const box = trigger.getBoundingClientRect()
                  setExportMenu((current) => current?.design.id === design.id ? null : { design, x: box.left, y: box.bottom + 2, trigger })
                }}>
                <Icon icon="download" size={12} aria-hidden="true" />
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
        {tab === 'layers' ? <div role="tabpanel" className="flex min-h-0 flex-1 flex-col overflow-hidden">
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
            {canvas && layers.length === 0
              ? <p className="px-4 py-1 text-xs text-faint">No frames on this page</p>
              : <DesignLayerTree frames={layers} />}
          </section>
        </div> : <div role="tabpanel" className="flex min-h-0 flex-1 flex-col"><DesignLibraryPanel /></div>}
        <div ref={setInspectorSlot} className="max-h-[40vh] shrink-0 overflow-y-auto border-t border-line empty:hidden" />
      </>}
      {!active && <div className="flex-1" />}
      {error && <p role="alert" className="shrink-0 px-4 py-2 text-xs text-danger">{error}</p>}
      {transfer.error && <div role="alert" className="flex shrink-0 items-start gap-1 py-2 pr-1.5 pl-4 text-xs text-danger">
        <span className="min-w-0 flex-1 break-words">{transfer.error}</span>
        <button type="button" className={ADD} aria-label="Dismiss error" onClick={dismissTransferError}>
          <Icon icon="x" size={12} aria-hidden="true" />
        </button>
      </div>}
      {active && workspaceId && <div className="flex shrink-0 items-center border-t border-line px-2 py-1.5">
        <DesignProjectPicker designId={active.id} projectId={active.projectId}
          open={projectPickerOpen} onOpenChange={setProjectPickerOpen} onError={setError}
          className="min-w-0 flex-1" />
      </div>}
      <div className="mx-2.5 mb-2 flex shrink-0 gap-1 border-t border-line pt-2">
        <button className="flex h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent"
          onClick={() => setSettingsOpen(true)}>
          <Icon icon="settings" size={16} className="shrink-0" aria-hidden="true" />
          <span className="truncate">Settings</span>
        </button>
      </div>
      {exportMenu && <DesignExportMenu menu={exportMenu} onClose={() => setExportMenu(null)}
        onExportDesign={() => void exportDesign(exportMenu.design.id)} onExportPdf={() => setPdfDesign(exportMenu.design)} />}
      {pdfDesign && workspaceId && <DesignPdfDialog workspaceId={workspaceId} design={pdfDesign} onClose={() => setPdfDesign(null)} />}
      {deleting?.kind === 'design' && <DeleteConfirmationDialog title="Delete design" name={deleting.design.name} description="Delete {name}?"
        fileNotice="Its folder and every file in it are removed from Anvil's app data." confirmLabel="Delete design"
        onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
      {deleting?.kind === 'page' && <DeleteConfirmationDialog title="Delete page" name={deleting.page.name} description="Delete {name}?"
        fileNotice={deleting.frames ? `Its ${deleting.frames === 1 ? 'frame is' : `${deleting.frames} frames are`} deleted with it.` : 'The page is empty.'}
        confirmLabel="Delete page" onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
    </aside>
  )
}
