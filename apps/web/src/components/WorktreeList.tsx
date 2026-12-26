import type { JSX, ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { Project, WorktreeEntry } from '@anvil/protocol/types'
import { useStore } from '../state/store'
import { btn, cn } from '../ui'
import { DeleteConfirmationDialog } from './DeleteConfirmationDialog'
import { SettingsPanel, SettingRow } from './settings-controls'

const SIZE_REQUESTS = 3

interface Listing {
  loading: boolean
  entries: WorktreeEntry[]
  error?: string
}

interface Row {
  project: Project
  entry: WorktreeEntry
}

interface Outcome {
  message: string
  failures: string[]
}

type Sizes = Record<string, number | null>
type Confirmation = { kind: 'single'; row: Row } | { kind: 'bulk'; rows: Row[] }

const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)
const count = (amount: number, noun: string): string => `${amount} ${noun}${amount === 1 ? '' : 's'}`
const isSafe = ({ entry }: Row): boolean => !entry.blocker && !entry.softBlockers.length

function formatSize(bytes: number | null | undefined): string {
  if (bytes === undefined) return 'Calculating size…'
  if (bytes === null) return 'Size unavailable'
  if (bytes < 1024 ** 2) return `${Math.ceil(bytes / 1024)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

function totalSize(rows: Row[], sizes: Sizes): string {
  const values = rows.map(({ entry }) => sizes[entry.path])
  if (values.some((bytes) => bytes === undefined)) return formatSize(undefined)
  const total = formatSize(values.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0))
  return values.includes(null) ? `${total}, some sizes unavailable` : total
}

function groupByProject(rows: Row[]): { project: Project; rows: Row[] }[] {
  const groups = new Map<string, { project: Project; rows: Row[] }>()
  for (const row of rows) {
    const group = groups.get(row.project.id) ?? { project: row.project, rows: [] }
    group.rows.push(row)
    groups.set(row.project.id, group)
  }
  return [...groups.values()]
}

const STATE: Record<WorktreeEntry['state'], { label: string; tone: string }> = {
  clean: { label: 'Clean', tone: 'text-ok' },
  uncommitted: { label: 'Uncommitted files', tone: 'text-warn' },
  running: { label: 'Running', tone: 'text-run' },
  blocked: { label: 'Blocked', tone: 'text-danger' }
}

function Badge({ tone, children }: { tone: string; children: ReactNode }): JSX.Element {
  return <span className={cn('inline-flex border border-current/35 px-1.5 text-[11px] font-normal leading-[18px]', tone)}>{children}</span>
}

function WorktreeRow({ row, size, onOpenTask, onDelete }: {
  row: Row
  size: number | null | undefined
  onOpenTask: () => void
  onDelete: (trigger: HTMLButtonElement) => void
}): JSX.Element {
  const { entry } = row
  const state = STATE[entry.state]
  const notes = [
    entry.blocker && `Cannot be deleted: ${entry.blocker}`,
    entry.uncommittedFiles > 0 && count(entry.uncommittedFiles, 'uncommitted file'),
    !entry.blocker && entry.softBlockers.includes('awaiting') && 'Awaiting merge or archive'
  ].filter(Boolean)
  const name = `${entry.title} (${entry.branch || entry.taskId})`
  return <li>
    <SettingRow
      title={<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 break-words">{entry.title}</span>
        <Badge tone={state.tone}>{state.label}</Badge>
        {entry.orphan && <Badge tone="text-warn">Orphaned</Badge>}
      </span>}
      description={<>
        <span className="block break-all font-mono text-soft">{entry.branch || 'No branch'}</span>
        <span className="block break-all font-mono text-[11px]">{entry.path}</span>
        <span className="mt-1 block break-words">{[formatSize(size), ...notes].join(' · ')}</span>
      </>}
    >
      {!entry.orphan && <button type="button" className={btn.ghost} aria-label={`Open task ${name}`} onClick={onOpenTask}>Open task</button>}
      {!entry.blocker && <button type="button" className={btn.danger}
        aria-label={`${entry.softBlockers.length ? 'Force delete' : 'Delete'} worktree ${name}`}
        onClick={(event) => onDelete(event.currentTarget)}>{entry.softBlockers.length ? 'Force delete…' : 'Delete…'}</button>}
    </SettingRow>
  </li>
}

function ConfirmDelete({ row: { project, entry }, onConfirm, onClose }: { row: Row; onConfirm: () => Promise<void>; onClose: () => void }): JSX.Element {
  const uncommitted = entry.softBlockers.includes('uncommitted')
  const awaiting = entry.softBlockers.includes('awaiting')
  const details = [['Task', entry.orphan ? 'None (orphaned)' : entry.title], ['Project', project.name], ['Branch', entry.branch], ['Path', entry.path]]
  return <DeleteConfirmationDialog
    title={uncommitted ? 'Delete worktree and lose uncommitted work?' : awaiting ? 'Delete worktree of an open task?' : 'Delete worktree?'}
    name=""
    description={uncommitted || awaiting ? 'This worktree is not safe to remove. Read what happens before you delete it.' : 'This removes the worktree folder from disk.'}
    fileNotice="Ignored files, such as installed dependencies, are deleted too. The branch and its commits are kept."
    confirmLabel={uncommitted ? 'Delete and lose changes' : awaiting ? 'Delete anyway' : 'Delete worktree'}
    onConfirm={onConfirm}
    onClose={onClose}
  >
    <dl className="mb-3.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {details.map(([label, value]) => <div key={label} className="contents">
        <dt className="text-dim">{label}</dt>
        <dd className={cn(label === 'Branch' || label === 'Path' ? 'break-all font-mono' : 'break-words')}>{value}</dd>
      </div>)}
    </dl>
    {(uncommitted || awaiting) && <ul className="mb-3.5 space-y-2 border border-danger/40 bg-danger-tint px-3 py-2.5 text-xs leading-normal text-danger-text">
      {uncommitted && <li><strong>{count(entry.uncommittedFiles, 'uncommitted file')} will be permanently lost.</strong> These changes are not on the branch.</li>}
      {awaiting && <li><strong>This task is not merged or archived yet.</strong> It stays open, and you can still view and ship its committed work. Checks cannot run until a follow-up recreates the worktree.</li>}
    </ul>}
  </DeleteConfirmationDialog>
}

function ConfirmBulk({ rows, onConfirm, onClose }: { rows: Row[]; onConfirm: () => Promise<void>; onClose: () => void }): JSX.Element {
  return <DeleteConfirmationDialog
    title={`Remove ${count(rows.length, 'safe worktree')}?`}
    name=""
    description="These have no uncommitted files, and no open task uses them. Worktrees that changed since they were listed are skipped."
    fileNotice="Ignored files, such as installed dependencies, are deleted too. Branches and their commits are kept."
    confirmLabel={`Remove ${count(rows.length, 'worktree')}`}
    onConfirm={onConfirm}
    onClose={onClose}
  >
    <div role="region" aria-label="Worktrees to remove" tabIndex={0} className="mb-3.5 max-h-[35vh] space-y-3 overflow-y-auto border border-line p-3 text-xs">
      {groupByProject(rows).map((group) => <div key={group.project.id}>
        <p className="font-medium">{group.project.name} · {count(group.rows.length, 'worktree')}</p>
        <ul className="mt-1 space-y-1 text-dim">
          {group.rows.map(({ entry }) => <li key={entry.path} className="break-words">{entry.title} <span className="break-all font-mono">{entry.branch}</span></li>)}
        </ul>
      </div>)}
    </div>
  </DeleteConfirmationDialog>
}

export function WorktreeList({ onOpenProfile }: { onOpenProfile: (projectId: string) => void }): JSX.Element {
  const projects = useStore((state) => state.projects)
  const openTask = useStore((state) => state.openTask)
  const setSettingsOpen = useStore((state) => state.setSettingsOpen)
  const [listings, setListings] = useState<Record<string, Listing>>({})
  const [sizes, setSizes] = useState<Sizes>({})
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const mounted = useRef(false)
  const requests = useRef<Record<string, number>>({})
  const sizing = useRef({ run: 0, active: 0, queue: [] as { projectId: string; entry: WorktreeEntry }[], requested: new Set<string>() })
  const summary = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)

  const measure = (): void => {
    const state = sizing.current
    while (mounted.current && state.active < SIZE_REQUESTS && state.queue.length) {
      const { projectId, entry } = state.queue.shift()!
      const run = state.run
      state.active++
      void window.anvil.projects.worktreeSize({ projectId, taskId: entry.taskId }).catch(() => null).then((bytes) => {
        state.active--
        if (mounted.current && state.run === run) setSizes((current) => ({ ...current, [entry.path]: bytes }))
        measure()
      })
    }
  }

  const load = async (projectId: string): Promise<void> => {
    const request = (requests.current[projectId] ?? 0) + 1
    requests.current[projectId] = request
    setListings((current) => ({ ...current, [projectId]: { entries: current[projectId]?.entries ?? [], loading: true } }))
    let listing: Listing
    try {
      listing = { loading: false, entries: await window.anvil.projects.worktrees(projectId) }
    } catch (cause) {
      listing = { loading: false, entries: [], error: errorMessage(cause) }
    }
    if (!mounted.current || requests.current[projectId] !== request) return
    setListings((current) => ({ ...current, [projectId]: listing }))
    for (const entry of listing.entries) {
      if (sizing.current.requested.has(entry.path)) continue
      sizing.current.requested.add(entry.path)
      sizing.current.queue.push({ projectId, entry })
    }
    measure()
  }

  const loadAll = (): void => { for (const project of projects) void load(project.id) }

  const refresh = (): void => {
    const state = sizing.current
    state.run++
    state.queue = []
    state.requested.clear()
    setSizes({})
    setOutcome(null)
    loadAll()
  }

  const projectIds = projects.map((project) => project.id).join('\n')
  useEffect(() => {
    mounted.current = true
    loadAll()
    return () => { mounted.current = false }
  }, [projectIds])

  useEffect(() => {
    if (confirmation || !returnFocus.current) return
    const target = returnFocus.current
    returnFocus.current = null
    if (target.isConnected) target.focus()
    else summary.current?.focus()
  }, [confirmation])

  const seen = new Set<string>()
  const rows = projects.flatMap((project) => (listings[project.id]?.entries ?? []).flatMap((entry): Row[] => {
    if (seen.has(entry.path)) return []
    seen.add(entry.path)
    return [{ project, entry }]
  }))
  const safe = rows.filter(isSafe)
  const groups = groupByProject(rows)
  const loading = projects.filter((project) => listings[project.id]?.loading ?? true)
  const failed = projects.filter((project) => listings[project.id]?.error !== undefined)
  const orphans = rows.filter(({ entry }) => entry.orphan).length

  const remove = async (targets: Row[]): Promise<void> => {
    const removed: Row[] = []
    const failures: string[] = []
    for (const row of targets) {
      if (!mounted.current) return
      const { taskId, branch, fingerprint, softBlockers, title, path } = row.entry
      try {
        await window.anvil.projects.cleanWorktree({ projectId: row.project.id, taskId, branch, fingerprint,
          ...(softBlockers.length ? { accept: softBlockers } : {}) })
        removed.push(row)
        sizing.current.requested.delete(path)
      } catch (cause) {
        failures.push(`${title} (${branch}): ${errorMessage(cause)}`)
      }
    }
    if (!mounted.current) return
    const paths = new Set(removed.map(({ entry }) => entry.path))
    setListings((current) => Object.fromEntries(Object.entries(current).map(([id, listing]) =>
      [id, { ...listing, entries: listing.entries.filter((entry) => !paths.has(entry.path)) }])))
    setSizes((current) => Object.fromEntries(Object.entries(current).filter(([path]) => !paths.has(path))))
    setOutcome({
      message: removed.length ? `Removed ${count(removed.length, 'worktree')}. ${removed.length === 1 ? 'Its branch was' : 'Their branches were'} kept.` : 'No worktree was removed.',
      failures
    })
    returnFocus.current = summary.current
    loadAll()
  }

  const confirm = (next: Confirmation, trigger: HTMLElement): void => {
    returnFocus.current = trigger
    setConfirmation(next)
  }

  return <>
    <SettingsPanel title="Managed worktrees" aside={rows.length > 0 && totalSize(rows, sizes)}>
      <div ref={summary} tabIndex={-1} role="group" aria-label="Worktree summary" className="focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        <SettingRow
          title={rows.length || !loading.length ? `${count(rows.length, 'worktree')}${orphans ? ` · ${orphans} orphaned` : ''}` : 'Finding worktrees'}
          description="Each task works in its own folder and branch. Deleting a worktree frees disk space and keeps the branch."
        >
          <button type="button" className={btn.ghost} onClick={refresh}>Refresh</button>
          {safe.length > 0 && <button type="button" className={btn.ghost}
            onClick={(event) => confirm({ kind: 'bulk', rows: safe }, event.currentTarget)}>Remove safe worktrees ({safe.length})</button>}
        </SettingRow>
        <div role="status" className="text-xs text-dim">
          {loading.length > 0 && <p className="break-words px-4 pb-3">Loading worktrees for {loading.length > 3 ? count(loading.length, 'project') : loading.map((project) => project.name).join(', ')}…</p>}
          {outcome && <p className="px-4 pb-3 text-soft">{outcome.message}</p>}
        </div>
        {outcome && outcome.failures.length > 0 && <div role="alert" className="px-4 pb-3 text-xs text-danger-text">
          <p>Could not remove {count(outcome.failures.length, 'worktree')}:</p>
          <ul className="mt-1 space-y-1">{outcome.failures.map((failure) => <li key={failure} className="break-words">{failure}</li>)}</ul>
        </div>}
      </div>
      {!rows.length && !loading.length && !failed.length && <p className="px-4 py-6 text-center text-sm text-dim">
        {projects.length ? 'No worktrees yet. Anvil creates one when you start a task in a Git project.' : 'Add a project to see its worktrees here.'}
      </p>}
    </SettingsPanel>
    {failed.map((project) => <SettingsPanel key={project.id} title={project.name}>
      <SettingRow title="Could not load worktrees" description={<span role="alert" className="break-words text-danger-text">{listings[project.id]?.error}</span>}>
        <button type="button" className={btn.ghost} aria-label={`Retry loading worktrees for ${project.name}`} onClick={() => {
          summary.current?.focus()
          void load(project.id)
        }}>Retry</button>
      </SettingRow>
    </SettingsPanel>)}
    {groups.map((group) => <SettingsPanel key={group.project.id} title={group.project.name} aside={<span className="flex flex-wrap items-center gap-x-3">
      <span>{count(group.rows.length, 'worktree')} · {totalSize(group.rows, sizes)}</span>
      <button type="button" className={btn.text} aria-label={`Worktree profile for ${group.project.name}`} onClick={() => onOpenProfile(group.project.id)}>Profile</button>
    </span>}>
      <ul aria-label={`Worktrees in ${group.project.name}`} className="divide-y divide-line">
        {group.rows.map((row) => <WorktreeRow key={row.entry.path} row={row} size={sizes[row.entry.path]}
          onOpenTask={() => { setSettingsOpen(false); void openTask(row.entry.taskId) }}
          onDelete={(trigger) => confirm({ kind: 'single', row }, trigger)} />)}
      </ul>
    </SettingsPanel>)}
    {confirmation?.kind === 'single' && <ConfirmDelete row={confirmation.row} onConfirm={() => remove([confirmation.row])} onClose={() => setConfirmation(null)} />}
    {confirmation?.kind === 'bulk' && <ConfirmBulk rows={confirmation.rows} onConfirm={() => remove(confirmation.rows)} onClose={() => setConfirmation(null)} />}
  </>
}
