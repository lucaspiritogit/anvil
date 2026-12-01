import type { JSX, RefObject } from 'react'
import { useRef } from 'react'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { cn } from '../../ui'
import { ProjectPicker } from '../ProjectPicker'

const CHIP = 'inline-flex h-6 min-w-0 items-center gap-1.5 border px-2 text-[11px] focus-visible:outline focus-visible:outline-accent'

export function DesignProjectPicker({ designId, projectId, open, onOpenChange, onError, className, buttonRef }: {
  designId: string
  projectId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onError: (message: string | null) => void
  className?: string
  buttonRef?: RefObject<HTMLButtonElement | null>
}): JSX.Element {
  const projects = useStore((state) => state.projects)
  const linkDesign = useStore((state) => state.linkDesign)
  const importProject = useStore((state) => state.importProject)
  const addProjectFolder = useStore((state) => state.addProjectFolder)
  const cloneProject = useStore((state) => state.cloneProject)
  const removeProject = useStore((state) => state.removeProject)
  const localRef = useRef<HTMLButtonElement>(null)
  const anchorRef = buttonRef ?? localRef
  const project = projects.find((entry) => entry.id === projectId)
  const describe = (cause: unknown): void => onError(cause instanceof Error ? cause.message : String(cause))

  const link = async (id: string | null): Promise<void> => {
    onError(null)
    try {
      await linkDesign(designId, id)
    } catch (cause) {
      describe(cause)
    }
  }

  const add = async (onProgress: (done: number, total: number) => void) => {
    const added = await importProject(onProgress)
    if (added) await linkDesign(designId, added.id)
    return added
  }

  const addFolder = async (path: string) => {
    const added = await addProjectFolder(path)
    if (added) await linkDesign(designId, added.id)
    return added
  }

  const clone = async (url: string) => {
    const added = await cloneProject(url)
    if (added) await linkDesign(designId, added.id)
    return added
  }

  const remove = async (id: string): Promise<void> => {
    await removeProject(id)
    if (projectId !== id) return
    try {
      await linkDesign(designId, null)
    } catch (cause) {
      describe(cause)
    }
  }

  return <>
    <button ref={anchorRef} type="button" data-design-project-chip
      aria-label={project ? `Design project: ${project.name}` : 'Design project: no project'}
      aria-haspopup="dialog" aria-expanded={open}
      title={project ? `Designing with ${project.name} (${project.path})` : 'No project linked. The design agent will design from scratch.'}
      onClick={() => { onError(null); onOpenChange(true) }}
      className={cn(CHIP, project
        ? 'border-line bg-overlay text-fg hover:bg-hover'
        : 'border-warn/40 bg-warn-tint text-warn-text hover:bg-warn/12', className)}>
      <Icon icon="folder" size={12} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-left">
        {project
          ? <>Project · {project.name}</>
          : <>No project <span className="text-warn-text/70">· design from scratch</span></>}
      </span>
      <Icon icon="chevron-down" size={11} className="shrink-0" aria-hidden="true" />
    </button>
    {open && <ProjectPicker
      anchorRef={anchorRef}
      projects={projects}
      value={projectId}
      noneDescription="Design from scratch without reading a project"
      onChange={(id) => { onOpenChange(false); void link(id) }}
      onImport={add}
      onAddFolder={addFolder}
      onClone={clone}
      onRemove={remove}
      onBusyChange={() => {}}
      onClose={() => onOpenChange(false)}
    />}
  </>
}
