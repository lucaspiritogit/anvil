import type { JSX, ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { ProjectBranches, TaskCheckoutMode } from '@anvil/protocol/types'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { useStore } from '../state/store'
import { ChoicePickerDialog } from './ChoicePickerDialog'
import { ProjectPicker } from './ProjectPicker'

interface Props {
  projectId: string | null
  checkoutMode: TaskCheckoutMode
  startBase?: string
  disabled: boolean
  onCheckoutModeChange: (checkoutMode: TaskCheckoutMode) => void
  onStartBaseChange: (startBase?: string) => void
  onTransitioning: (transitioning: boolean) => void
  leading?: ReactNode
  session?: boolean
}

type OpenPicker = 'project' | 'location' | 'branch' | null

const triggerClass = 'inline-flex min-w-0 max-w-full items-center gap-1.5 px-2 py-1.5 text-[13px] text-soft hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-wait disabled:opacity-45 aria-disabled:cursor-wait aria-disabled:opacity-45'
const BRANCH_RECOVERY_INTERVAL_MS = 60_000
const BRANCH_RETRY_INTERVAL_MS = 1_000
const BRANCH_RETRY_LIMIT = 5

export function ProjectBranchSelector({ projectId, checkoutMode, startBase, disabled,
  onCheckoutModeChange, onStartBaseChange, onTransitioning, leading, session = false }: Props): JSX.Element {
  const projects = useStore((state) => state.projects)
  const project = projects.find((project) => project.id === projectId)
  const selectProject = useStore((state) => state.selectProject)
  const importProject = useStore((state) => state.importProject)
  const addProjectFolder = useStore((state) => state.addProjectFolder)
  const cloneProject = useStore((state) => state.cloneProject)
  const removeProject = useStore((state) => state.removeProject)
  const gitStatus = useStore((state) => projectId ? state.gitStatusByProject[projectId] : undefined)
  const isRepository = gitStatus?.isRepository
  const taskRevision = useStore((state) => state.tasks
    .filter((task) => task.projectId === projectId)
    .map((task) => [task.id, task.branchName, task.status, task.deliveryStatus, task.settledAt].join(':'))
    .join('|'))
  const loadGitStatus = useStore((state) => state.loadGitStatus)
  const workspaceSwitching = useStore((state) => state.workspaceSwitching)
  const [open, setOpen] = useState<OpenPicker>(null)
  const projectRef = useRef<HTMLButtonElement>(null)
  const locationRef = useRef<HTMLButtonElement>(null)
  const branchRef = useRef<HTMLButtonElement>(null)
  const [branches, setBranches] = useState<ProjectBranches | null>(null)
  const [branchError, setBranchError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [newBranch, setNewBranch] = useState('')
  const error = checkoutError ?? branchError ?? statusError
  const [transitioning, setTransitioning] = useState(false)
  const changing = useRef(false)
  const request = useRef(0)
  const retryTimer = useRef<number | null>(null)
  const retryCount = useRef(0)

  const setTransition = (value: boolean): void => {
    setTransitioning(value)
    onTransitioning(value)
  }

  const refresh = async (): Promise<void> => {
    if (changing.current || workspaceSwitching || !projectId || !isRepository) return
    const version = ++request.current
    try {
      const result = await window.anvil.projects.branches(projectId)
      if (version === request.current) {
        retryCount.current = 0
        if (retryTimer.current !== null) window.clearTimeout(retryTimer.current)
        retryTimer.current = null
        setBranches(result)
        setBranchError(null)
      }
    } catch (error) {
      if (version !== request.current) return
      retryCount.current += 1
      if (retryCount.current > BRANCH_RETRY_LIMIT) setBranchError(error instanceof Error ? error.message : String(error))
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current)
      retryTimer.current = window.setTimeout(() => { void refresh() }, retryCount.current > BRANCH_RETRY_LIMIT ? 5_000 : BRANCH_RETRY_INTERVAL_MS)
    }
  }

  useEffect(() => {
    if (!projectId || workspaceSwitching) return
    let active = true
    let attempts = 0
    let timer: number | null = null
    const load = (): void => {
      void loadGitStatus(projectId).then(() => {
        if (active) setStatusError(null)
      }).catch((error: unknown) => {
        if (!active) return
        attempts += 1
        if (attempts > BRANCH_RETRY_LIMIT) setStatusError(error instanceof Error ? error.message : String(error))
        timer = window.setTimeout(load, attempts > BRANCH_RETRY_LIMIT ? 5_000 : BRANCH_RETRY_INTERVAL_MS)
      })
    }
    load()
    return () => {
      active = false
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [projectId, workspaceSwitching, loadGitStatus, isRepository ? null : taskRevision])

  useEffect(() => {
    if (workspaceSwitching) return
    void refresh()
    const update = (): void => { if (document.visibilityState === 'visible') void refresh() }
    window.addEventListener('focus', update)
    const unsubscribe = window.anvil.projects.onChanged(update)
    const timer = window.setInterval(update, BRANCH_RECOVERY_INTERVAL_MS)
    return () => {
      ++request.current
      retryCount.current = 0
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current)
      retryTimer.current = null
      window.removeEventListener('focus', update)
      unsubscribe()
      window.clearInterval(timer)
    }
  }, [projectId, isRepository, taskRevision, workspaceSwitching])

  useEffect(() => {
    if (checkoutMode !== 'worktree') return
    if (startBase || !branches) return
    onStartBaseChange(branches.defaultWorktreeBase?.ref)
  }, [checkoutMode, startBase, branches, onStartBaseChange])

  const checkout = async (branchName: string): Promise<void> => {
    if (!projectId || changing.current || disabled || branchName === branches?.currentBranch || branches?.branches.find((branch) => branch.name === branchName)?.checkedOut) return
    changing.current = true
    const version = ++request.current
    setTransition(true)
    setCheckoutError(null)
    try {
      const result = await window.anvil.projects.checkout({ projectId, branchName })
      if (version === request.current) setBranches(result)
    } catch (error) {
      if (version === request.current) setCheckoutError(error instanceof Error ? error.message : String(error))
    } finally {
      changing.current = false
      if (version === request.current) {
        setTransition(false)
        void refresh()
      }
    }
  }

  const createBranch = async (branchName: string): Promise<void> => {
    if (!projectId || changing.current || disabled || !branchName.trim()) return
    changing.current = true
    const version = ++request.current
    setTransition(true)
    setCheckoutError(null)
    try {
      const result = await window.anvil.projects.createBranch({ projectId, branchName: branchName.trim() })
      if (version === request.current) {
        setBranches(result)
        setOpen(null)
        setCreating(false)
        setNewBranch('')
      }
    } catch (error) {
      if (version === request.current) setCheckoutError(error instanceof Error ? error.message : String(error))
    } finally {
      changing.current = false
      if (version === request.current) {
        setTransition(false)
      }
    }
  }

  const focusProjectTrigger = (): void => {
    window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-project-selector]')?.focus())
  }

  const chooseProject = (id: string | null): void => {
    selectProject(id)
    focusProjectTrigger()
  }

  const add = async (onProgress: (done: number, total: number) => void) => {
    const added = await importProject(onProgress)
    if (added) focusProjectTrigger()
    return added
  }

  const addFolder = async (path: string) => {
    const added = await addProjectFolder(path)
    if (added) focusProjectTrigger()
    return added
  }

  const clone = async (url: string) => {
    const added = await cloneProject(url)
    if (added) focusProjectTrigger()
    return added
  }

  const current = branches?.currentBranch ?? ''
  const localBranchLabel = !projectId || isRepository === false ? 'No Git branch'
    : current || (branches ? 'Detached HEAD' : error ? 'Branch unavailable' : 'Loading branch…')
  const base = branches?.worktreeBases?.find((candidate) => candidate.ref === startBase)
    ?? (!startBase ? branches?.defaultWorktreeBase : null) ?? null
  const baseLabel = base?.name ?? (startBase ? 'unavailable branch' : branches ? 'default branch' : 'Loading base…')
  const worktree = checkoutMode === 'worktree'
  const branchLabel = !worktree ? localBranchLabel
    : gitStatus?.pathExists === false ? 'Folder unavailable'
    : gitStatus?.gitAvailable === false ? 'Git unavailable'
    : isRepository === false ? 'Initialize Git on start'
    : `starting from ${baseLabel}`
  const locationLabel = worktree ? 'Isolated worktree' : 'Local checkout'
  const controlsDisabled = disabled || transitioning
  const branchDisabled = disabled || !projectId || !isRepository || !branches

  return (
    <div className="mb-3 min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 text-sm text-fg">
        {leading}
        <button
          ref={projectRef}
          data-project-selector
          type="button"
          aria-label="Project"
          aria-description={project ? `${project.name}, ${project.path}` : 'No project, task in this workspace'}
          aria-haspopup="dialog"
          aria-expanded={open === 'project'}
          title={project?.path ?? 'No project. Choose or add a project'}
          className={triggerClass}
          disabled={controlsDisabled}
          onClick={() => setOpen('project')}
        >
          <Icon icon={FEATURE_ICON.project} size={15} className="shrink-0" aria-hidden="true" />
          <span data-testid="composer-project-name" className="max-w-56 truncate font-semibold text-fg">{project?.name ?? 'No project'}</span>
          <Icon icon="chevron-down" size={12} className="shrink-0" aria-hidden="true" />
        </button>
        {projectId && <>
        <button
          ref={locationRef}
          type="button"
          aria-label="Execution location"
          aria-description={locationLabel}
          aria-haspopup="dialog"
          aria-expanded={open === 'location'}
          title={session ? 'Sessions run in the project’s current checkout and start separate tasks for changes' : worktree ? 'Runs on a dedicated branch in an isolated worktree, then lands through Ship' : 'Runs in the project’s current checkout as a single turn'}
          className={triggerClass}
          disabled={controlsDisabled || session}
          onClick={() => setOpen('location')}
        >
          <Icon icon={worktree ? FEATURE_ICON.worktree : FEATURE_ICON.localCheckout} size={15} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{locationLabel}</span>
          <Icon icon="chevron-down" size={12} className="shrink-0" aria-hidden="true" />
        </button>
        <span aria-hidden="true" className="text-sm text-faint">·</span>
        </>}
        {projectId && <button
          ref={branchRef}
          type="button"
          aria-label="Project branch"
          aria-description={branchLabel}
          aria-haspopup="dialog"
          aria-expanded={open === 'branch'}
          title={worktree ? `${branchLabel}. This selects the new worktree’s base; it does not switch your current checkout.` : `${branchLabel}. Choosing another branch switches the current checkout.`}
          className={triggerClass}
          disabled={branchDisabled}
          aria-disabled={transitioning}
          onClick={() => {
            if (transitioning) return
            void refresh()
            setOpen('branch')
          }}
        >
          <Icon icon={FEATURE_ICON.branch} size={14} className="shrink-0" aria-hidden="true" />
          <span className="max-w-64 truncate">{branchLabel}</span>
          <Icon icon="chevron-down" size={12} className="shrink-0" aria-hidden="true" />
        </button>}
      </div>
      {open === 'project' && <ProjectPicker
        anchorRef={projectRef}
        projects={projects}
        value={projectId}
        onChange={chooseProject}
        onImport={add}
        onAddFolder={addFolder}
        onClone={clone}
        onRemove={removeProject}
        onBusyChange={setTransition}
        onClose={() => setOpen(null)}
      />}
      {open === 'location' && <ChoicePickerDialog
        dropdown
        anchorRef={locationRef}
        label="Choose execution location"
        noun="locations"
        value={checkoutMode}
        choices={[
          { id: 'local', label: 'Local checkout', icon: <Icon icon={FEATURE_ICON.localCheckout} size={14} aria-hidden="true" /> },
          { id: 'worktree', label: 'Isolated worktree', icon: <Icon icon={FEATURE_ICON.worktree} size={14} aria-hidden="true" /> }
        ]}
        onClose={() => setOpen(null)}
        onSelect={(id) => { setOpen(null); onCheckoutModeChange(id as TaskCheckoutMode) }}
      />}
      {open === 'branch' && !worktree && <ChoicePickerDialog
        dropdown
        anchorRef={branchRef}
        label="Choose local branch"
        noun="branches"
        value={current}
        header={
          creating ? (
            <form
              className="flex items-center gap-2 border-b border-line px-3 py-2"
              onSubmit={(event) => { event.preventDefault(); void createBranch(newBranch) }}
            >
              <input
                autoFocus
                aria-label="New branch name"
                placeholder="New branch name"
                className="min-w-0 flex-1 bg-transparent py-1.5 text-xs outline-none placeholder:text-dim"
                value={newBranch}
                onChange={(event) => setNewBranch(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setCreating(false); setNewBranch('') } }}
              />
              <button type="submit" className="shrink-0 px-2 py-1 text-xs font-medium text-accent disabled:opacity-45" disabled={!newBranch.trim()}>Create</button>
            </form>
          ) : (
            <button
              type="button"
              aria-label="Create branch"
              className="flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => setCreating(true)}
            >
              <Icon icon="plus" size={14} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate text-xs">New branch from {current || 'HEAD'}</span>
            </button>
          )
        }
        choices={[
          ...(current && !branches?.branches.some((branch) => branch.name === current) ? [{ id: current, label: current }] : []),
          ...(branches?.branches.map((branch) => ({
            id: branch.name,
            label: branch.name,
            disabled: branch.checkedOut && branch.name !== current,
            description: branch.checkedOut && branch.name !== current ? 'In use' : undefined
          })) ?? [])
        ]}
        onClose={() => { setOpen(null); setCreating(false); setNewBranch('') }}
        onSelect={(name) => { setOpen(null); void checkout(name) }}
      />}
      {open === 'branch' && worktree && <ChoicePickerDialog
        dropdown
        anchorRef={branchRef}
        label="Choose worktree base"
        noun="base branches"
        value={base?.ref ?? ''}
        choices={(branches?.worktreeBases ?? []).map((candidate) => ({
          id: candidate.ref,
          label: candidate.name,
          description: candidate.remote ? 'Remote' : 'Local'
        }))}
        onClose={() => setOpen(null)}
        onSelect={(ref) => { setOpen(null); onStartBaseChange(ref) }}
      />}
      {transitioning && <p role="status" className="px-2 pt-1 text-xs text-dim">Updating checkout…</p>}
      {error && <p role="alert" className="mx-2 mt-1 max-w-full border border-danger/40 bg-danger-tint px-3 py-2 text-xs text-danger-text shadow-[0_0_0_1px_var(--color-void)]">{error}</p>}
    </div>
  )
}
