import type { DragEvent, JSX, MouseEvent, ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BoardCard, BoardCardPriority, BoardCardStatus } from '@anvil/protocol/board'
import type { Issue, Project, Task } from '@anvil/protocol/types'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { IS_MAC } from '../keys'
import { useStore } from '../state/store'
import { useComposerPreferences } from '../state/composer-preferences'
import { useToasts } from '../state/toasts'
import { useSidebarIssueSnapshots } from '../hooks/use-task-issues'
import { useMachineNames } from '../hooks/use-machine-names'
import { taskName } from '../task-name'
import { btn, cn, ISSUE_STATUS } from '../ui'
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
  return <span title={label} className={cn('inline-grid w-4 shrink-0 place-items-center leading-none', tone)}>
    {glyph === 'backlog'
      ? <span aria-hidden="true" className="size-3 rounded-full border border-dashed border-current" />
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
    return <span title={label} className="grid size-3.5 shrink-0 place-items-center rounded-ui-xs bg-danger font-mono text-[10px] font-bold leading-none text-canvas">!<span className="sr-only">{label}</span></span>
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
    className="group relative rounded-ui-xl border border-line bg-raised transition-colors duration-100 hover:border-line-strong hover:bg-overlay">
    <button type="button" aria-label={label} className={cn('absolute inset-0 rounded-ui-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
      draggable && 'cursor-grab active:cursor-grabbing')}
      onClick={onOpen} onContextMenu={onContextMenu} />
    <div className="pointer-events-none relative px-3.5 pt-3 pb-3">
      <div className="flex h-4 min-w-0 items-center gap-2 text-[12px] text-dim">
        <span className="min-w-0 flex-1 truncate">{top}</span>
        {avatar}
      </div>
      <div className="mt-1.5 flex min-w-0 items-start gap-2">
        <span className="mt-0.5">{glyph}</span>
        <span className="line-clamp-2 min-w-0 flex-1 text-[13.5px] leading-5 font-medium text-fg [overflow-wrap:anywhere]">{title}</span>
      </div>
      {(chips || action) && <div className="mt-2 flex min-h-5 min-w-0 items-center gap-2 font-mono text-[11px] text-dim">
        {chips}
        {action && <span className="pointer-events-auto ml-auto">{action}</span>}
      </div>}
    </div>
  </li>
}

function Chip({ children, title }: { children: ReactNode; title?: string }): JSX.Element {
  return <span title={title} className="inline-flex h-5 min-w-0 items-center gap-1 rounded-ui-sm bg-overlay px-1.5 tabular-nums">{children}</span>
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
          className={cn('inline-flex h-5 items-center gap-1 rounded-ui-sm border border-line-strong px-1.5 text-dim transition-opacity hover:border-accent/60 hover:text-accent focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-100',
            busy ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}
          onClick={() => void start(card)}>
          {busy ? <StatusGlyph glyph="running" size={12} /> : <Icon icon="play" size={10} aria-hidden="true" />}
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
          {pullRequest && <Chip title={`${pullRequest.url}\n${IS_MAC ? '⌘' : 'Ctrl'}+click to open pull request`}><Icon icon="p-pr" size={11} aria-hidden="true" />#{pullRequest.number}</Chip>}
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
    <header className="flex h-14 shrink-0 items-center gap-3 px-5">
      <h1 className="text-[18px] font-semibold tracking-[-0.01em]">Board</h1>
      <span className="font-mono text-[11px] tabular-nums text-faint">{total}</span>
      {session && <button type="button" title="Show all tasks"
        aria-label={`Showing tasks started by ${taskName(session)}. Show all tasks.`}
        className="flex h-[22px] min-w-0 items-center gap-1 rounded-ui-sm border border-line-strong px-1.5 text-[12px] text-dim hover:border-accent/60 hover:text-fg focus-visible:outline focus-visible:outline-accent"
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
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto overscroll-contain px-5 pb-4">
      {BOARD_COLUMNS.map((column) => {
        const items = columns[column.id]
        const shown = expanded.has(column.id) ? items : items.slice(0, COLUMN_LIMIT)
        const creatable = column.id === 'backlog' || column.id === 'todo'
        const accepts = dragging !== null && column.id !== dragging.column
        return <section key={column.id} aria-label={column.label}
          className={cn('flex w-[296px] shrink-0 flex-col rounded-ui-xl border transition-colors duration-100',
            accepts && dropTarget === column.id ? 'border-accent/70 bg-ember-950/60' : cn(accepts ? 'border-dashed border-line-strong' : 'border-transparent'))}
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
          <header className="flex h-9 shrink-0 items-center gap-2 px-1">
            <Glyph {...COLUMN_GLYPH[column.id]} label={column.label} />
            <h2 className="text-[13.5px] font-semibold text-fg">{column.label}</h2>
            <span className="font-mono text-[11px] tabular-nums text-faint">{items.length}</span>
            {creatable && !session && <button type="button" aria-label={`New task in ${column.label}`} title={`New task in ${column.label}`}
              className="ml-auto grid size-7 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => setEditing({ status: column.id as BoardCardStatus })}>
              <Icon icon="plus" size={14} aria-hidden="true" />
            </button>}
          </header>
          <span aria-hidden="true" className={cn('dither-tail mx-1 mb-2.5 h-1 shrink-0 rounded-full [--tail:96px]', COLUMN_GLYPH[column.id].tone)} />
          <ol className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-1 pb-1.5">
            {accepts && column.id === 'in-progress' && dragging.kind === 'card' && <li className="border border-dashed border-accent/60 p-2 text-center text-xs text-accent">Drop to start agent</li>}
            {shown.map((item) => renderItem(item, column.id))}
            {shown.length < items.length && <li>
              <button type="button" className="h-8 w-full text-[12.5px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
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

const ticketPanel = 'no-drag m-auto w-[min(980px,95vw)] overflow-hidden rounded-xl border border-line-strong bg-overlay p-0 text-fg shadow-2xl backdrop:bg-black/60'
const ticketBody = 'grid min-h-0 overflow-y-auto sm:grid-cols-[minmax(0,1fr)_clamp(236px,30vw,290px)] sm:overflow-hidden'
const ticketContent = 'min-w-0 px-5 py-6 [overflow-wrap:anywhere] sm:overflow-y-auto lg:px-9 lg:py-8'
const ticketTitle = 'text-[24px] font-semibold leading-tight tracking-tight'
const propertySelect = 'min-w-0 flex-1 cursor-pointer appearance-none truncate bg-transparent pr-5 outline-none [&>option]:bg-overlay'

function Properties({ children }: { children: ReactNode }): JSX.Element {
  return <aside className="border-t border-line bg-raised/60 px-3 py-6 sm:overflow-y-auto sm:border-t-0 sm:border-l lg:px-5 lg:py-8">
    <h3 className="mb-4 text-sm font-semibold">Properties</h3>
    <dl className="grid grid-cols-[70px_minmax(0,1fr)] items-center gap-x-1 gap-y-1.5 text-[13px]">{children}</dl>
  </aside>
}

function Property({ label, editable, children }: { label: string; editable?: boolean; children: ReactNode }): JSX.Element {
  const Tag = editable ? 'label' : 'div'
  return <>
    <dt className="text-dim">{label}</dt>
    <dd className="min-w-0">
      <Tag className={cn('relative flex min-h-8 items-center gap-2 rounded-md px-2 text-soft [overflow-wrap:anywhere] [&>svg]:shrink-0',
        editable && 'cursor-pointer hover:bg-hover focus-within:ring-1 focus-within:ring-accent')}>
        {children}
        {editable && <Icon icon="chevron-down" size={12} className="pointer-events-none absolute right-2 text-dim" />}
      </Tag>
    </dd>
  </>
}

function Description({ text }: { text: string }): JSX.Element {
  const ref = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [long, setLong] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(() => setLong(element.scrollHeight > 132))
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])
  return <>
    <div className={cn(!expanded && 'max-h-[132px] overflow-hidden')}>
      <p ref={ref} className="whitespace-pre-wrap text-sm leading-[22px] text-soft">{text || 'No description'}</p>
    </div>
    {long && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
      className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-dim hover:text-fg">
      Show {expanded ? 'less' : 'more'}<Icon icon={expanded ? 'chevron-up' : 'chevron-down'} size={14} />
    </button>}
  </>
}

function Activity({ events }: { events: [number | undefined, string, ReactNode][] }): JSX.Element {
  return <section className="mt-7 border-t border-line pt-5">
    <h3 className="mb-3 text-sm font-semibold">Activity</h3>
    <ol>{events.filter(([at]) => at !== undefined).sort(([a], [b]) => a! - b!).map(([at, label, icon]) =>
      <li key={label} className="relative flex min-h-9 items-center gap-3 text-[13px] text-soft before:absolute before:top-1/2 before:left-3 before:h-full before:w-px before:bg-line-strong last:before:hidden">
        <span className="relative grid size-6 shrink-0 place-items-center rounded-full border border-line-strong bg-overlay text-dim">{icon}</span>
        {label}
        <time className="ml-auto text-right text-xs tabular-nums text-dim" title={new Date(at!).toLocaleString()}>
          {new Date(at!).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
        </time>
      </li>)}</ol>
  </section>
}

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
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const [title, setTitle] = useState(card?.title ?? '')
  const [writing, setWriting] = useState(!card)
  const [description, setDescription] = useState(card?.description ?? '')
  const [status, setStatus] = useState<BoardCardStatus>(card?.status ?? initialStatus)
  const [priority, setPriority] = useState<BoardCardPriority>(card?.priority ?? 'none')
  const [project, setProject] = useState(card ? card.projectId ?? '' : projectId ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const projectName = projects.find((entry) => entry.id === project)?.name ?? 'No project'

  useEffect(() => {
    dialog.current?.showModal()
    if (!card) titleRef.current?.focus()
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
    className={ticketPanel}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form className="flex max-h-[88dvh] flex-col" onSubmit={(event) => { event.preventDefault(); void save(false) }}
      onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(false) } }}>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-5 text-xs text-dim">
        <Icon icon="p-task" size={16} className="shrink-0 text-accent" />
        <span className="truncate text-soft">{projectName}</span>
        <span aria-hidden="true">›</span>
        <h2 id="board-card-dialog-title" className="truncate">{card ? 'Edit task' : 'New task'}</h2>
        <button type="button" aria-label="Close" className={cn(btn.icon, 'ml-auto grid place-items-center')} onClick={onClose}>
          <Icon icon="x" size={14} aria-hidden="true" />
        </button>
      </div>
      <div className={ticketBody}>
        <div className={ticketContent}>
          <textarea ref={titleRef} aria-label="Task title" placeholder="Task title" value={title} maxLength={500} rows={1}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing) { event.preventDefault(); void save(false) } }}
            onChange={(event) => setTitle(event.target.value.replace(/[\r\n]+/g, ' '))}
            className={cn(ticketTitle, 'block w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-faint [field-sizing:content]')} />
          <div className="mt-5 min-h-32">
            {writing ? <>
              {card && <button type="button" onClick={() => setWriting(false)} className="mb-2 flex items-center gap-1.5 text-xs text-dim hover:text-fg">
                <Icon icon="check" size={12} />Done editing
              </button>}
              <textarea aria-label="Description" placeholder="Add description…" rows={5} value={description} maxLength={20_000}
              autoFocus={Boolean(card)}
              onChange={(event) => setDescription(event.target.value)}
              className="block min-h-32 w-full resize-none bg-transparent text-sm leading-[22px] text-soft outline-none placeholder:text-faint [field-sizing:content]" />
            </> : <>
                <button type="button" onClick={() => setWriting(true)} className="mb-2 flex items-center gap-1.5 text-xs text-dim hover:text-fg">
                  <Icon icon="pencil" size={12} />Edit description
                </button>
                <Description text={description} />
              </>}
          </div>
          {card && <Activity events={[[card.createdAt, 'Task created', <Icon icon="plus" size={13} />]]} />}
        </div>
        <Properties>
          <Property editable label="Status">
            <Glyph {...COLUMN_GLYPH[status]} label={columnLabel(status)} />
            <select aria-label="Status" value={status} onChange={(event) => setStatus(event.target.value as BoardCardStatus)} className={propertySelect}>
              {BOARD_COLUMNS.filter(({ id }) => id !== 'in-progress').map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </Property>
          <Property editable label="Priority">
            {priority === 'none' ? <Icon icon="minus" size={14} /> : <PriorityIcon priority={priority} />}
            <select aria-label="Priority" value={priority} onChange={(event) => setPriority(event.target.value as BoardCardPriority)} className={propertySelect}>
              {PRIORITIES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </select>
          </Property>
          <Property editable label="Project">
            <Icon icon={FEATURE_ICON.project} size={12} className="text-dim" aria-hidden="true" />
            <select aria-label="Project" value={project} onChange={(event) => setProject(event.target.value)} className={propertySelect}>
              <option value="">No project</option>
              {projects.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </Property>
        </Properties>
      </div>
      {error && <p role="alert" className="p-3 text-xs text-danger [overflow-wrap:anywhere]">{error}</p>}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-4 py-3">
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
    className={ticketPanel}
    onCancel={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div className="flex max-h-[88dvh] flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-5 text-xs text-dim">
        <Icon icon="p-task" size={16} className="shrink-0 text-accent" />
        <span className="truncate">{project?.name ?? 'No project'}</span>
        <span aria-hidden="true">/</span>
        <span className="truncate">{issue ? taskName(task) : 'Task'}</span>
        {item.kind === 'issue' && <span className="shrink-0 font-mono">/ #{item.step + 1}</span>}
        <button type="button" aria-label="Close" className={cn(btn.icon, 'ml-auto shrink-0')} onClick={onClose}>
          <Icon icon="x" size={14} />
        </button>
      </header>
      <div className={ticketBody}>
        <div className={ticketContent}>
          <h2 id="board-detail-title" className={ticketTitle}>{title}</h2>
          <div className="mt-5">
            <Description text={(issue?.description ?? task.prompt).trim()} />
          </div>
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
          <Activity events={issue ? [
            [task.startedAt, 'Parent task started', <Icon icon="play" size={13} />],
            [issue.startedAt, 'Issue started', <Icon icon="play" size={11} />],
            [issue.completedAt, 'Issue completed', <Icon icon="check" size={14} className="text-ok" />]
          ] : [
            [task.startedAt, 'Task started', <Icon icon="play" size={11} />],
            [task.endedAt, 'Agent run ended', <Icon icon="terminal" size={13} />],
            [task.reviewedAt, 'Task reviewed', <Icon icon="shield-check" size={14} />],
            [task.settledAt, 'Task settled', <Icon icon="check" size={14} className="text-ok" />]
          ]} />
        </div>
        <Properties>
          <Property editable label="Board lane">
            <Glyph {...COLUMN_GLYPH[column]} label={columnLabel(column)} />
            <select aria-label="Board lane" value={column} className={propertySelect}
              onChange={(event) => onMove(event.target.value as BoardColumnId)}>
              {BOARD_COLUMNS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </Property>
          <Property label="Status"><Glyph {...status} />{status.label}</Property>
          {issue && <Property label="Priority"><PriorityIcon priority={issue.priority} /><span className="capitalize">{issue.priority}</span></Property>}
          <Property label="Project"><Icon icon={FEATURE_ICON.project} size={14} />{project?.name ?? 'No project'}</Property>
          <Property label="Agent"><AgentIcon agentId={task.agentId} label={task.agentLabel} size={14} />{task.agentLabel}</Property>
          {task.model && <Property label="Model"><Icon icon={FEATURE_ICON.model} size={14} />{task.model}</Property>}
          {task.branchName && <Property label="Branch"><Icon icon={FEATURE_ICON.branch} size={14} /><span className="font-mono text-xs">{task.branchName}</span></Property>}
          {!!issue?.labels.length && <Property label="Labels"><div className="flex flex-wrap gap-1">{issue.labels.map((label) => <Chip key={label}>{label}</Chip>)}</div></Property>}
        </Properties>
      </div>
      <footer className="flex shrink-0 justify-end border-t border-line px-4 py-3">
        <button type="button" className={cn(btn.primary, 'inline-flex items-center gap-2')} onClick={onOutput}>
          <Icon icon="terminal" size={14} />Open output
        </button>
      </footer>
    </div>
  </dialog>
}
