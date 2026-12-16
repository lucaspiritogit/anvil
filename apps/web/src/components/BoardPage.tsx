import type { DragEvent, JSX, MouseEvent, ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BoardCard, BoardCardPriority, BoardCardStatus } from '@anvil/protocol/board'
import type { Issue, Project, Task } from '@anvil/protocol/types'
import { Icon } from '../icons'
import { IS_MAC } from '../keys'
import { useStore } from '../state/store'
import { useComposerPreferences } from '../state/composer-preferences'
import { useToasts } from '../state/toasts'
import { useSidebarIssueSnapshots } from '../hooks/use-task-issues'
import { useMachineNames } from '../hooks/use-machine-names'
import { taskName } from '../task-name'
import { btn, cn, ISSUE_STATUS, modal } from '../ui'
import { AgentIcon } from './AgentIcon'
import { StatusGlyph, type StatusGlyphName } from './StatusGlyph'
import { openTaskContextMenu } from './TaskContextMenu'
import { readCheckoutMode } from './TaskComposer'
import { useComposerMachine } from './ComposerMachinePicker'
import { BOARD_COLUMNS, boardItems, boardKey, placeBoardItems, taskFailed, type BoardPlacements, type WorkItem, type BoardColumnId, type BoardItem } from './board-items'

const COLUMN_LIMIT = 40

function columnLabel(column: BoardColumnId): string {
  return BOARD_COLUMNS.find(({ id }) => id === column)!.label
}

function readPlacements(key: string): BoardPlacements {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  return {}
}

const COLUMN_GLYPH: Record<BoardColumnId, { glyph: StatusGlyphName | 'backlog'; tone: string }> = {
  backlog: { glyph: 'backlog', tone: 'text-faint' },
  todo: { glyph: 'queued', tone: 'text-dim' },
  'in-progress': { glyph: 'running', tone: 'text-run' },
  'in-review': { glyph: 'review', tone: 'text-review' },
  done: { glyph: 'done', tone: 'text-ok' },
  canceled: { glyph: 'cancelled', tone: 'text-faint' }
}

const ISSUE_GLYPH: Record<Issue['status'], StatusGlyphName> = {
  queued: 'queued',
  working: 'running',
  blocked: 'failed',
  complete: 'done'
}

const PRIORITIES: { id: BoardCardPriority; label: string }[] = [
  { id: 'none', label: 'No priority' },
  { id: 'urgent', label: 'Urgent' },
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' }
]

const failure = (error: unknown): string => error instanceof Error ? error.message : String(error)

function Glyph({ glyph, tone, label }: { glyph: StatusGlyphName | 'backlog'; tone: string; label: string }): JSX.Element {
  return <span title={label} className={cn('inline-grid w-3 shrink-0 place-items-center leading-none', tone)}>
    {glyph === 'backlog'
      ? <span aria-hidden="true" className="size-[9px] border border-dashed border-current" />
      : <StatusGlyph glyph={glyph} />}
    <span className="sr-only">{label}</span>
  </span>
}

function taskGlyph(task: Task, column: BoardColumnId): { glyph: StatusGlyphName; tone: string; label: string } {
  if (task.status === 'pending') return { glyph: 'queued', tone: 'text-idle', label: 'Queued' }
  if (column === 'in-progress') return { glyph: 'running', tone: 'text-run', label: 'Working' }
  if (taskFailed(task)) return { glyph: 'failed', tone: 'text-danger', label: 'Failed' }
  if (column === 'in-review') return { glyph: 'review', tone: 'text-review', label: 'Needs review' }
  if (column === 'canceled') return { glyph: 'cancelled', tone: 'text-faint', label: 'Canceled' }
  return { glyph: 'done', tone: 'text-ok', label: 'Done' }
}

function PriorityIcon({ priority }: { priority: BoardCardPriority | Issue['priority'] }): JSX.Element | null {
  const label = PRIORITIES.find((entry) => entry.id === priority)?.label ?? priority
  if (priority === 'none') return null
  if (priority === 'urgent') {
    return <span title={label} className="grid size-3.5 shrink-0 place-items-center bg-danger font-mono text-[10px] font-bold leading-none text-canvas">!<span className="sr-only">{label}</span></span>
  }
  const level = { high: 3, medium: 2, low: 1 }[priority]
  return <span title={label} className="flex h-3 shrink-0 items-end gap-[2px]">
    {['h-1', 'h-2', 'h-3'].map((height, index) => <span key={height} aria-hidden="true" className={cn('w-[3px]', height, index < level ? 'bg-soft' : 'bg-line-strong')} />)}
    <span className="sr-only">{label} priority</span>
  </span>
}

function useBoardCards(workspaceId: string | null): { cards: BoardCard[]; error: string | null } {
  const [cards, setCards] = useState<BoardCard[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!workspaceId) return
    let live = true
    const off = window.anvil.board.onChanged((change) => {
      if (change.workspaceId !== workspaceId) return
      setCards((current) => {
        const rest = current.filter((card) => card.id !== change.id)
        return change.card ? [change.card, ...rest] : rest
      })
    })
    window.anvil.board.list(workspaceId).then(
      (list) => { if (live) setCards(list) },
      (cause: unknown) => { if (live) setError(failure(cause)) }
    )
    return () => {
      live = false
      off()
    }
  }, [workspaceId])
  return { cards, error }
}

function useStartCard(): { starting: ReadonlySet<string>; start: (card: BoardCard, openOutput?: boolean) => Promise<void> } {
  const startTask = useStore((state) => state.startTask)
  const [machineId] = useComposerMachine()
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set())
  const start = async (card: BoardCard, openOutput = false): Promise<void> => {
    const { agentId, modelsByAgent, reasoningByAgentModel } = useComposerPreferences.getState()
    const agent = useStore.getState().agents.find((entry) => entry.id === agentId)
    const model = modelsByAgent[agentId]?.trim()
    if (!agent || !model) {
      useToasts.getState().show({ id: `board-start-${card.id}`, title: 'Choose an agent first', body: 'Pick an agent and model in the task composer, then start the card again.' })
      return
    }
    const reasoningEffort = reasoningByAgentModel[JSON.stringify([agentId, model])]
    setStarting((current) => new Set(current).add(card.id))
    try {
      const task = await startTask({
        projectId: card.projectId ?? null,
        ...(machineId ? { machineId } : {}),
        agentId,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        checkoutMode: card.projectId ? readCheckoutMode() : 'local',
        prompt: [card.title, card.description.trim()].filter(Boolean).join('\n\n')
      })
      if (!task) return
      await window.anvil.board.delete({ workspaceId: card.workspaceId, id: card.id })
      if (openOutput) await useStore.getState().openTask(task.id, 'output')
    } catch (cause) {
      useToasts.getState().show({ id: `board-start-${card.id}`, title: `Could not start ${card.title}`, body: failure(cause) })
    } finally {
      setStarting((current) => {
        const next = new Set(current)
        next.delete(card.id)
        return next
      })
    }
  }
  return { starting, start }
}

function BoardCardView({ itemKey, label, onOpen, onContextMenu, draggable, onDragStart, onDragEnd, top, avatar, glyph, title, chips, action }: {
  itemKey: string
  label: string
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void
  draggable?: boolean
  onDragStart?: (event: DragEvent<HTMLLIElement>) => void
  onDragEnd?: () => void
  top: ReactNode
  avatar?: ReactNode
  glyph: ReactNode
  title: string
  chips?: ReactNode
  action?: ReactNode
}): JSX.Element {
  return <li data-board-item={itemKey} draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd}
    className="group relative border border-line bg-raised transition-colors duration-100 hover:border-line-strong hover:bg-overlay">
    <button type="button" aria-label={label} className={cn('absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
      draggable && 'cursor-grab active:cursor-grabbing')}
      onClick={onOpen} onContextMenu={onContextMenu} />
    <div className="pointer-events-none relative px-3 pt-2.5 pb-2">
      <div className="flex h-4 min-w-0 items-center gap-2 font-mono text-[11px] text-faint">
        <span className="min-w-0 flex-1 truncate">{top}</span>
        {avatar}
      </div>
      <div className="mt-1.5 flex min-w-0 items-start gap-2">
        <span className="mt-[3px]">{glyph}</span>
        <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-5 font-medium text-fg [overflow-wrap:anywhere]">{title}</span>
      </div>
      {(chips || action) && <div className="mt-2 flex min-h-5 min-w-0 items-center gap-2 font-mono text-[11px] text-dim">
        {chips}
        {action && <span className="pointer-events-auto ml-auto">{action}</span>}
      </div>}
    </div>
  </li>
}

function Chip({ children, title }: { children: ReactNode; title?: string }): JSX.Element {
  return <span title={title} className="inline-flex h-5 min-w-0 items-center gap-1 border border-line px-1.5 tabular-nums">{children}</span>
}

export function BoardPage({ sessionId }: { sessionId?: string }): JSX.Element {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const tasks = useStore((state) => state.tasks)
  const projects = useStore((state) => state.projects)
  const activeProjectId = useStore((state) => state.activeProjectId)
  const openTask = useStore((state) => state.openTask)
  const showBoard = useStore((state) => state.showBoard)
  const snapshots = useSidebarIssueSnapshots(false)
  const { cards, error } = useBoardCards(workspaceId)
  const { starting, start } = useStartCard()
  const { machineName } = useMachineNames()
  const [editing, setEditing] = useState<{ card?: BoardCard; status: BoardCardStatus } | null>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<BoardColumnId>>(new Set())
  const placementKey = `anvil.board.placements.${workspaceId}`
  const [placements, setPlacements] = useState(() => readPlacements(placementKey))
  const [detailsKey, setDetailsKey] = useState<string | null>(null)
  const [dragging, setDragging] = useState<{ key: string; kind: BoardItem['kind']; column: BoardColumnId } | null>(null)
  const [movedKey, setMovedKey] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<BoardColumnId | null>(null)
  const session = sessionId ? tasks.find((task) => task.id === sessionId) : undefined
  const original = useMemo(() => boardItems({ workspaceId, tasks, cards, snapshots, sessionId: session?.id }),
    [workspaceId, tasks, cards, snapshots, session?.id])
  const { columns, stale } = useMemo(() => placeBoardItems(original, placements), [original, placements])
  const detailsColumn = detailsKey === null ? undefined : BOARD_COLUMNS.find(({ id }) => columns[id].some((item) => boardKey(item) === detailsKey))
  const details = detailsColumn && columns[detailsColumn.id].find((item) => boardKey(item) === detailsKey)

  useEffect(() => {
    if (stale.length) {
      const next = { ...placements }
      for (const key of stale) delete next[key]
      setPlacements(next)
    }
  }, [placements, stale])

  useEffect(() => {
    try {
      localStorage.setItem(placementKey, JSON.stringify(placements))
    } catch {
      useToasts.getState().show({ id: 'board-storage', title: 'Could not save board positions', body: 'Changes will only last while this board is open.' })
    }
  }, [placementKey, placements])

  useEffect(() => {
    if (!movedKey) return
    document.querySelector(`[data-board-item="${CSS.escape(movedKey)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    setMovedKey(null)
  }, [movedKey])

  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects])
  const total = Object.values(columns).reduce((sum, items) => sum + items.length, 0)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'c' || event.metaKey || event.ctrlKey || event.altKey || event.repeat || editing || detailsKey || !workspaceId) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable], [data-terminal]') || document.querySelector('dialog[open]') || useStore.getState().settingsOpen) return
      event.preventDefault()
      setEditing({ status: 'todo' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, detailsKey, workspaceId])

  const moveItem = async (item: BoardItem, column: BoardColumnId): Promise<void> => {
    setExpanded((current) => new Set(current).add(column))
    if (item.kind !== 'card') {
      const key = boardKey(item)
      const source = BOARD_COLUMNS.find(({ id }) => original[id].includes(item))
      if (!source) return
      const next = { ...placements }
      if (source.id === column) delete next[key]
      else next[key] = { source: source.id, target: column }
      setPlacements(next)
      setMovedKey(key)
      return
    }
    const { card } = item
    if (column === 'in-progress') return start(card)
    if (column === card.status) return
    try {
      await window.anvil.board.update({ workspaceId: card.workspaceId, id: card.id, status: column })
      setMovedKey(boardKey(item))
    } catch (cause) {
      useToasts.getState().show({ id: `board-move-${card.id}`, title: `Could not move ${card.title}`, body: failure(cause) })
    }
  }

  const renderItem = (item: BoardItem, column: BoardColumnId): JSX.Element => {
    const key = boardKey(item)
    const dragProps = {
      itemKey: key,
      draggable: !starting.has(item.id),
      onDragStart: (event: DragEvent<HTMLLIElement>) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-anvil-board-item', key)
        setDragging({ key, kind: item.kind, column })
      },
      onDragEnd: () => { setDragging(null); setDropTarget(null) }
    }
    if (item.kind === 'card') {
      const { card } = item
      const project = card.projectId ? projectById.get(card.projectId) : undefined
      const busy = starting.has(card.id)
      return <BoardCardView key={key} {...dragProps} label={`Edit card: ${card.title}`} title={card.title}
        onOpen={() => setEditing({ card, status: card.status })}
        top={project?.name ?? 'No project'}
        glyph={<Glyph {...COLUMN_GLYPH[card.status]} label={columnLabel(card.status)} />}
        chips={<PriorityIcon priority={card.priority} />}
        action={<button type="button" disabled={busy} aria-label={`Start card: ${card.title}`} title="Start with the composer's agent"
          className={cn('inline-flex h-5 items-center gap-1 border border-line-strong px-1.5 text-dim transition-opacity hover:border-accent/60 hover:text-accent focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-100',
            busy ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}
          onClick={() => void start(card)}>
          {busy ? <StatusGlyph glyph="running" /> : <Icon icon="play" size={10} aria-hidden="true" />}
          {busy ? 'Starting' : 'Start'}
        </button>}
      />
    }
    if (item.kind === 'task') {
      const { task, issues } = item
      const project = task.projectId ? projectById.get(task.projectId) : undefined
      const done = issues?.filter((issue) => issue.status === 'complete').length ?? 0
      const pullRequest = task.pullRequest
      return <BoardCardView key={key} {...dragProps} label={`Open task: ${taskName(task)}`} title={taskName(task)}
        onOpen={(event) => {
          if (pullRequest && (IS_MAC ? event.metaKey : event.ctrlKey)) {
            void window.anvil.github.openUrl(pullRequest.url).catch((cause: unknown) => {
              useToasts.getState().show({ id: `board-pr-${task.id}`, title: 'Could not open the pull request', body: failure(cause) })
            })
            return
          }
          setDetailsKey(key)
        }}
        onContextMenu={(event) => openTaskContextMenu(event, task.id)}
        top={`${project?.name ?? 'No project'} · ${machineName(task.machineId)}`}
        avatar={<AgentIcon agentId={task.agentId} label={task.agentLabel} size={14} />}
        glyph={<Glyph {...taskGlyph(task, item.column)} />}
        chips={(issues?.length || task.filesChanged > 0 || pullRequest) ? <>
          {issues?.length ? <Chip title={`${done} of ${issues.length} sub-issues done`}><Icon icon="table-of-contents" size={11} aria-hidden="true" />{done}/{issues.length}</Chip> : null}
          {task.filesChanged > 0 && <Chip title={`${task.filesChanged} files changed`}><span className="text-ok">+{task.additions}</span><span className="text-danger">−{task.deletions}</span></Chip>}
          {pullRequest && <Chip title={`${pullRequest.url}\n${IS_MAC ? '⌘' : 'Ctrl'}+click to open pull request`}><Icon icon="git-branch" size={11} aria-hidden="true" />#{pullRequest.number}</Chip>}
        </> : undefined}
      />
    }
    const { issue, task, step } = item
    return <BoardCardView key={key} {...dragProps} label={`Open sub-issue: ${issue.title}`} title={issue.title}
      onOpen={() => setDetailsKey(key)}
      onContextMenu={(event) => openTaskContextMenu(event, task.id)}
      top={<><span aria-hidden="true">↳ </span>{taskName(task)}</>}
      avatar={<AgentIcon agentId={task.agentId} label={task.agentLabel} size={14} />}
      glyph={<Glyph glyph={ISSUE_GLYPH[issue.status]} tone={ISSUE_STATUS[issue.status].tone} label={ISSUE_STATUS[issue.status].label} />}
      chips={<>
        <span className="tabular-nums text-faint">#{String(step + 1).padStart(2, '0')}</span>
        <PriorityIcon priority={issue.priority} />
        {issue.labels.slice(0, 2).map((label) => <Chip key={label}>{label}</Chip>)}
      </>}
    />
  }

  return <div className="flex h-full min-h-0 min-w-0 flex-col">
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-5">
      <Icon icon="square-kanban" size={16} className="shrink-0 text-dim" aria-hidden="true" />
      <h1 className="font-mono text-[15px] font-semibold tracking-[-0.01em]">Board</h1>
      <span className="font-mono text-[11px] tabular-nums text-faint">{total}</span>
      {session && <button type="button" title="Show all tasks"
        aria-label={`Showing tasks started by ${taskName(session)}. Show all tasks.`}
        className="flex h-[22px] min-w-0 items-center gap-1 border border-line-strong px-1.5 font-mono text-[11px] text-dim hover:border-accent/60 hover:text-fg focus-visible:outline focus-visible:outline-accent"
        onClick={() => showBoard()}>
        <span className="truncate">from {taskName(session)}</span>
        <Icon icon="x" size={11} className="shrink-0" aria-hidden="true" />
      </button>}
      <button type="button" disabled={!workspaceId} className={cn(btn.primary, 'ml-auto inline-flex h-7 items-center gap-1.5 px-2.5 py-0 text-xs')}
        onClick={() => setEditing({ status: 'todo' })}>
        <Icon icon="plus" size={13} aria-hidden="true" />
        New task
        <kbd aria-hidden="true" className="ml-1 font-mono text-[10px] opacity-70">C</kbd>
      </button>
    </header>
    {error && <p role="alert" className="shrink-0 bg-danger/8 px-5 py-2 text-xs text-danger">Could not load board cards. {error}</p>}
    <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto overscroll-contain p-3">
      {BOARD_COLUMNS.map((column) => {
        const items = columns[column.id]
        const shown = expanded.has(column.id) ? items : items.slice(0, COLUMN_LIMIT)
        const creatable = column.id === 'backlog' || column.id === 'todo'
        const accepts = dragging !== null && column.id !== dragging.column
        return <section key={column.id} aria-label={column.label}
          className={cn('flex w-[296px] shrink-0 flex-col border transition-colors duration-100',
            accepts && dropTarget === column.id ? 'border-accent/70 bg-ember-950/60' : cn('bg-canvas/70', accepts ? 'border-dashed border-line-strong' : 'border-transparent'))}
          onDragOver={(event) => {
            if (!accepts) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setDropTarget(column.id)
          }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null) }}
          onDrop={(event) => {
            event.preventDefault()
            const item = dragging && columns[dragging.column].find((entry) => boardKey(entry) === dragging.key)
            setDragging(null)
            setDropTarget(null)
            if (item && accepts) void moveItem(item, column.id)
          }}>
          <header className="flex h-9 shrink-0 items-center gap-2 pr-1 pl-2.5">
            <Glyph {...COLUMN_GLYPH[column.id]} label={column.label} />
            <h2 className="text-[13px] font-medium text-fg">{column.label}</h2>
            <span className="font-mono text-[11px] tabular-nums text-faint">{items.length}</span>
            {creatable && !session && <button type="button" aria-label={`New task in ${column.label}`} title={`New task in ${column.label}`}
              className="ml-auto grid size-7 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => setEditing({ status: column.id as BoardCardStatus })}>
              <Icon icon="plus" size={14} aria-hidden="true" />
            </button>}
          </header>
          <ol className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-1.5 pb-1.5">
            {accepts && column.id === 'in-progress' && dragging.kind === 'card' && <li className="border border-dashed border-accent/60 p-2 text-center text-xs text-accent">Drop to start agent</li>}
            {shown.map((item) => renderItem(item, column.id))}
            {shown.length < items.length && <li>
              <button type="button" className="h-8 w-full font-mono text-[11px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                onClick={() => setExpanded((current) => new Set(current).add(column.id))}>
                Show {items.length - shown.length} more
              </button>
            </li>}
          </ol>
        </section>
      })}
    </div>
    {details && details.kind !== 'card' && detailsColumn && <BoardWorkDialog item={details} column={detailsColumn.id}
      project={details.task.projectId ? projectById.get(details.task.projectId) : undefined}
      onMove={(column) => void moveItem(details, column)} onClose={() => setDetailsKey(null)}
      onOutput={() => void openTask(details.task.id, 'output')} />}
    {editing && workspaceId && <BoardCardDialog key={editing.card?.id ?? 'new'} workspaceId={workspaceId} card={editing.card} status={editing.status}
      projectId={activeProjectId} projects={projects} starting={editing.card ? starting.has(editing.card.id) : false}
      onStart={start} onClose={() => setEditing(null)} />}
  </div>
}

function Pill({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return <label className="relative inline-flex h-7 items-center gap-1.5 border border-line-strong bg-raised pr-6 pl-2 text-xs text-soft hover:bg-hover focus-within:border-accent">
    <span className="sr-only">{label}</span>
    {children}
    <Icon icon="chevron-down" size={12} className="pointer-events-none absolute right-1.5 text-dim" aria-hidden="true" />
  </label>
}

const PILL_SELECT = 'appearance-none bg-transparent outline-none [&>option]:bg-overlay'

function BoardCardDialog({ workspaceId, card, status: initialStatus, projectId, projects, starting, onStart, onClose }: {
  workspaceId: string
  card?: BoardCard
  status: BoardCardStatus
  projectId: string | null
  projects: Project[]
  starting: boolean
  onStart: (card: BoardCard, openOutput?: boolean) => Promise<void>
  onClose: () => void
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState(card?.title ?? '')
  const [description, setDescription] = useState(card?.description ?? '')
  const [status, setStatus] = useState<BoardCardStatus>(card?.status ?? initialStatus)
  const [priority, setPriority] = useState<BoardCardPriority>(card?.priority ?? 'none')
  const [project, setProject] = useState(card ? card.projectId ?? '' : projectId ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const projectName = projects.find((entry) => entry.id === project)?.name ?? 'No project'

  useEffect(() => {
    dialog.current?.showModal()
    titleRef.current?.focus()
    return () => dialog.current?.close()
  }, [])

  const save = async (andStart: boolean): Promise<void> => {
    if (!title.trim() || busy || starting) return
    setBusy(true)
    setError(null)
    try {
      const fields = { title: title.trim(), description, status, priority }
      const saved = card
        ? await window.anvil.board.update({ workspaceId, id: card.id, ...fields, projectId: project || null })
        : await window.anvil.board.create({ workspaceId, ...fields, ...(project ? { projectId: project } : {}) })
      onClose()
      if (andStart) await onStart(saved, Boolean(card))
    } catch (cause) {
      setError(failure(cause))
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!card || busy) return
    setBusy(true)
    try {
      await window.anvil.board.delete({ workspaceId, id: card.id })
      onClose()
    } catch (cause) {
      setError(failure(cause))
      setBusy(false)
    }
  }

  return <dialog ref={dialog} aria-labelledby="board-card-dialog-title"
    className={cn(modal.panel, modal.width.wide, 'no-drag m-auto p-0 text-fg backdrop:bg-black/55')}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={(event) => { event.preventDefault(); void save(false) }}
      onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(false) } }}>
      <div className="flex h-11 items-center gap-2 border-b border-line px-4 font-mono text-[11px] text-dim">
        <Icon icon="p-task" size={16} className="shrink-0 text-accent" />
        <span className="truncate text-soft">{projectName}</span>
        <span aria-hidden="true">›</span>
        <h2 id="board-card-dialog-title" className="truncate">{card ? 'Edit task' : 'New task'}</h2>
        <button type="button" aria-label="Close" className={cn(btn.icon, 'ml-auto grid place-items-center')} onClick={onClose}>
          <Icon icon="x" size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="px-6 pt-5">
        <input ref={titleRef} aria-label="Task title" placeholder="Task title" value={title} maxLength={500}
          onChange={(event) => setTitle(event.target.value)}
          className="w-full bg-transparent text-xl font-semibold tracking-[-0.01em] text-fg outline-none placeholder:text-faint" />
        <textarea aria-label="Description" placeholder="Add description…" rows={6} value={description} maxLength={20_000}
          onChange={(event) => setDescription(event.target.value)}
          className="mt-2 w-full resize-none bg-transparent text-sm leading-relaxed text-soft outline-none placeholder:text-faint" />
        <div className="mt-2 mb-4 flex flex-wrap gap-2">
          <Pill label="Status">
            <Glyph {...COLUMN_GLYPH[status]} label={columnLabel(status)} />
            <select aria-label="Status" value={status} onChange={(event) => setStatus(event.target.value as BoardCardStatus)} className={PILL_SELECT}>
              {BOARD_COLUMNS.filter(({ id }) => id !== 'in-progress').map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </Pill>
          <Pill label="Priority">
            {priority !== 'none' && <PriorityIcon priority={priority} />}
            <select aria-label="Priority" value={priority} onChange={(event) => setPriority(event.target.value as BoardCardPriority)} className={PILL_SELECT}>
              {PRIORITIES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </select>
          </Pill>
          <Pill label="Project">
            <Icon icon="folder" size={12} className="text-dim" aria-hidden="true" />
            <select aria-label="Project" value={project} onChange={(event) => setProject(event.target.value)} className={PILL_SELECT}>
              <option value="">No project</option>
              {projects.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </Pill>
        </div>
        {error && <p role="alert" className="mb-3 text-xs text-danger [overflow-wrap:anywhere]">{error}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        {card && <button type="button" className={btn.danger} disabled={busy || starting} onClick={() => void remove()}>Delete</button>}
        <kbd aria-hidden="true" className="ml-auto font-mono text-[11px] text-faint">{IS_MAC ? '⌘↵' : 'Ctrl+↵'}</kbd>
        <button type="button" className={cn(btn.ghost, 'inline-flex items-center gap-1.5')} disabled={!title.trim() || busy || starting}
          onClick={() => void save(true)}>
          <Icon icon="play" size={11} aria-hidden="true" />
          {card ? 'Start & open output' : 'Create & start'}
        </button>
        <button type="submit" className={btn.primary} disabled={!title.trim() || busy || starting}>{card ? 'Save' : 'Create task'}</button>
      </div>
    </form>
  </dialog>
}

function BoardWorkDialog({ item, column, project, onMove, onClose, onOutput }: {
  item: WorkItem
  column: BoardColumnId
  project?: Project
  onMove: (column: BoardColumnId) => void
  onClose: () => void
  onOutput: () => void
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const { task } = item
  const issue = item.kind === 'issue' ? item.issue : undefined
  const title = issue?.title ?? taskName(task)
  const issues = item.kind === 'task' ? item.issues : undefined
  const status = item.kind === 'task' ? taskGlyph(task, item.column) : {
    glyph: ISSUE_GLYPH[item.issue.status],
    tone: ISSUE_STATUS[item.issue.status].tone,
    label: ISSUE_STATUS[item.issue.status].label
  }

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return <dialog ref={dialog} aria-labelledby="board-detail-title"
    className={cn(modal.panel, modal.width.wide, 'no-drag m-auto overflow-hidden p-0 text-fg shadow-2xl backdrop:bg-black/55')}
    onCancel={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="flex max-h-[86vh] flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4 text-xs text-dim">
        <Icon icon="p-task" size={16} className="shrink-0 text-accent" />
        <span className="truncate">{project?.name ?? 'No project'}</span>
        <span aria-hidden="true">/</span>
        <span className="truncate">{issue ? taskName(task) : 'Task'}</span>
        {item.kind === 'issue' && <span className="shrink-0 font-mono">/ #{item.step + 1}</span>}
        <button type="button" aria-label="Close" className={cn(btn.icon, 'ml-auto shrink-0')} onClick={onClose}>
          <Icon icon="x" size={14} />
        </button>
      </header>
      <div className="min-h-0 overflow-y-auto px-6 py-5 [overflow-wrap:anywhere]">
        <h2 id="board-detail-title" className="text-xl font-semibold leading-snug tracking-tight">{title}</h2>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-soft">
          <Pill label="Board lane">
            <Glyph {...COLUMN_GLYPH[column]} label={columnLabel(column)} />
            <select aria-label="Board lane" value={column} className={PILL_SELECT}
              onChange={(event) => onMove(event.target.value as BoardColumnId)}>
              {BOARD_COLUMNS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </Pill>
          <span className="inline-flex h-7 items-center gap-1.5 border border-line px-2">
            <AgentIcon agentId={task.agentId} label={task.agentLabel} size={14} />{task.agentLabel}
          </span>
          {issue && <span className="inline-flex items-center gap-1.5 capitalize"><PriorityIcon priority={issue.priority} />{issue.priority}</span>}
          {issue?.labels.map((label) => <Chip key={label}>{label}</Chip>)}
        </div>
        <p className="mt-5 whitespace-pre-wrap text-sm leading-relaxed text-soft">{(issue?.description ?? task.prompt).trim() || 'No description'}</p>
        {issues && issues.length > 0 && <section className="mt-6 border-t border-line pt-4">
          <h3 className="mb-2 text-xs font-medium text-dim">Sub-issues · {issues.filter((entry) => entry.status === 'complete').length}/{issues.length}</h3>
          <ul className="space-y-2">{issues.map((entry) => <li key={entry.id} className="flex items-center gap-2 text-[13px]">
            <Glyph glyph={ISSUE_GLYPH[entry.status]} tone={ISSUE_STATUS[entry.status].tone} label={ISSUE_STATUS[entry.status].label} />
            {entry.title}
          </li>)}</ul>
        </section>}
        {issue && issue.checklist.length > 0 && <section className="mt-5">
          <h3 className="text-xs font-medium text-dim">Checklist</h3>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-sm">{issue.checklist.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        </section>}
        {issue?.validation && <p className="mt-4 whitespace-pre-wrap text-sm text-soft">{issue.validation}</p>}
        <dl className="mt-6 grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-2 border-t border-line pt-4 text-xs text-soft">
          <dt className="text-dim">{issue ? 'Issue status' : 'Task status'}</dt>
          <dd className="flex items-center gap-2"><Glyph {...status} />{status.label}</dd>
          {task.model && <><dt className="text-dim">Model</dt><dd className="font-mono">{task.model}</dd></>}
          {task.branchName && <><dt className="text-dim">Branch</dt><dd className="font-mono">{task.branchName}</dd></>}
          <dt className="text-dim">Task started</dt><dd>{new Date(task.startedAt).toLocaleString()}</dd>
        </dl>
      </div>
      <footer className="flex shrink-0 justify-end border-t border-line px-4 py-3">
        <button type="button" className={cn(btn.primary, 'inline-flex items-center gap-2')} onClick={onOutput}>
          <Icon icon="terminal" size={14} />Open output
        </button>
      </footer>
    </div>
  </dialog>
}
