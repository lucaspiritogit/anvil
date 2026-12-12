import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import type { CrewWorker } from '@anvil/protocol/crews'
import type { TaskEvent, TaskMediaEntry } from '@anvil/protocol/types'
import { cn } from '../ui'
import { CAP, CARD, SMALL, shortLabel } from './CrewTimeline'
import { CrewWorkerChip } from './CrewWorkerChip'
import { groupMediaBursts, type MediaItem } from './media/media-bursts'
import { MediaLightbox } from './media/MediaLightbox'
import { MediaThumb } from './media/MediaThumb'
import { useTaskMedia } from './media/use-task-media'
import { MediaActionsProvider, useScreenshotAsk, type MediaActions } from './media/media-actions'
import { requestOutputJump } from '../state/composer-screenshots'

const DEFAULT_TILES = 6
const CREW_ROW = ''

interface Tile {
  key: string
  item: MediaItem
  frames: number
}

interface Row {
  id: string
  worker?: CrewWorker
  label: string
  tiles: Tile[]
  items: MediaItem[]
}

function relativeTime(ts: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - ts) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.max(1, Math.round(seconds / 60))
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

function toEvent(taskId: string, entry: TaskMediaEntry): TaskEvent {
  return {
    id: entry.eventId, taskId, ts: entry.ts, stream: 'stdout', kind: 'output', category: 'tool_result', text: '', media: entry.media,
    ...(entry.workerId ? { workerId: entry.workerId } : {})
  }
}

function buildRows(taskId: string, entries: TaskMediaEntry[], workers: CrewWorker[]): Row[] {
  const byWorker = new Map<string, TaskEvent[]>()
  for (const entry of entries) {
    const id = entry.workerId ?? CREW_ROW
    const events = byWorker.get(id) ?? []
    events.push(toEvent(taskId, entry))
    byWorker.set(id, events)
  }
  const known = new Map(workers.map((worker) => [worker.id, worker]))
  const order = [...workers.map((worker) => worker.id), ...[...byWorker.keys()].filter((id) => !known.has(id))]
  return order.flatMap((id) => {
    const events = byWorker.get(id)
    if (!events) return []
    const groups = groupMediaBursts(events)
    const tiles = groups.flatMap((group): Tile[] => group.kind === 'burst'
      ? [{ key: `burst:${group.id}`, item: group.items[group.items.length - 1], frames: group.items.length }]
      : group.items.map((item) => ({ key: item.key, item, frames: 1 }))).reverse()
    const worker = known.get(id)
    return [{ id, worker, label: worker ? shortLabel(worker) : id === CREW_ROW ? 'Crew' : 'Agent', tiles, items: groups.flatMap((group) => group.items) }]
  })
}

function ScreenshotTile({ tile, now, onOpen }: { tile: Tile; now: number; onOpen: (key: string) => void }): JSX.Element {
  const { item, frames } = tile
  const burst = frames > 1
  return (
    <li className="shrink-0">
      <figure data-media-burst={burst ? '' : undefined} className="flex flex-col gap-1.5">
        <div className={cn('relative w-fit', burst && 'mb-1.5 mr-1.5 shadow-[3px_3px_0_0_var(--color-line),6px_6px_0_0_var(--color-line)]')}>
          <MediaThumb item={item} label={burst ? `${frames} frames from ${item.source}` : undefined} onOpen={onOpen} />
          {burst && <span className="pointer-events-none absolute bottom-1 right-1 bg-overlay px-1.5 py-0.5 font-mono text-[11px] text-fg tabular-nums">{frames} frames</span>}
        </div>
        <figcaption className="flex w-0 min-w-full items-baseline gap-1.5 font-mono text-[11px] text-dim">
          <span className="min-w-0 truncate text-soft" title={item.source}>{item.source}</span>
          <time dateTime={new Date(item.ts).toISOString()} className="shrink-0 text-faint">{relativeTime(item.ts, now)}</time>
        </figcaption>
      </figure>
    </li>
  )
}

export function CrewScreenshots({ taskId, workers, agentFilter, onOpenWorker }: {
  taskId: string
  workers: CrewWorker[]
  agentFilter: string | null
  onOpenWorker: (workerId: string) => void
}): JSX.Element | null {
  const entries = useTaskMedia(taskId)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [lightboxKey, setLightboxKey] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const openMedia = useCallback((key: string): void => setLightboxKey(key), [])
  const closeMedia = useCallback((): void => setLightboxKey(null), [])
  const rows = useMemo(() => buildRows(taskId, entries, workers), [taskId, entries, workers])
  const shown = agentFilter ? rows.filter((row) => row.id === agentFilter) : rows
  const items = useMemo(() => shown.flatMap((row) => row.items.filter((item) => !item.media.expired)), [shown])
  const any = entries.length > 0
  const screenshotAsk = useScreenshotAsk(taskId, workers)
  const mediaActions = useMemo<MediaActions>(() => ({
    ...screenshotAsk,
    jumpFromThumb: true,
    jump: (item) => requestOutputJump({ taskId, eventId: item.eventId, sequence: entries.find((entry) => entry.eventId === item.eventId)?.sequence })
  }), [entries, screenshotAsk, taskId])

  useEffect(() => {
    if (!any) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [any, entries])

  if (!any) return null
  const total = shown.reduce((count, row) => count + row.items.length, 0)

  return (
    <MediaActionsProvider value={mediaActions}>
    <section aria-label="Screenshots" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-2.5">
        <h3 className="text-base font-semibold">Screenshots</h3>
        <span className="font-mono text-[13px] text-dim tabular-nums" aria-label={`${total} screenshot${total === 1 ? '' : 's'}`}>{total}</span>
      </div>
      {shown.length === 0 && <p className="border border-dashed border-line-strong px-4 py-5 text-sm text-dim">This agent took no screenshots.</p>}
      {shown.length > 0 && <ul className="flex flex-col gap-3">
        {shown.map((row) => {
          const all = expanded[row.id] === true
          const tiles = all ? row.tiles : row.tiles.slice(0, DEFAULT_TILES)
          const name = `${row.label} screenshots`
          return (
            <li key={row.id} data-screenshot-row={row.id}
              className={cn(CARD, 'flex items-start gap-4 px-4 py-3.5 @max-[720px]/crew:flex-col @max-[720px]/crew:gap-3')}>
              <div className="flex w-[200px] shrink-0 flex-col items-start gap-2 @max-[720px]/crew:w-full @max-[720px]/crew:flex-row @max-[720px]/crew:flex-wrap @max-[720px]/crew:items-center">
                {row.worker
                  ? <CrewWorkerChip worker={row.worker} label={row.label} onOpen={() => onOpenWorker(row.id)} />
                  : <span className="text-[13px] font-semibold">{row.label}</span>}
                <p className={CAP}>{row.items.length} {row.items.length === 1 ? 'image' : 'images'}</p>
                {row.tiles.length > DEFAULT_TILES && <button type="button" className={SMALL} aria-expanded={all}
                  onClick={() => setExpanded((current) => ({ ...current, [row.id]: !all }))}>
                  {all ? `Show latest ${DEFAULT_TILES}` : `Show all ${row.tiles.length}`}
                </button>}
              </div>
              <ul aria-label={name} className="flex min-w-0 flex-1 gap-3 overflow-x-auto pb-2 pr-1.5 @max-[720px]/crew:w-full @max-[720px]/crew:flex-none">
                {tiles.map((tile) => <ScreenshotTile key={tile.key} tile={tile} now={now} onOpen={openMedia} />)}
              </ul>
            </li>
          )
        })}
      </ul>}
      {lightboxKey !== null && <MediaLightbox items={items} currentKey={lightboxKey} onChange={openMedia} onClose={closeMedia} />}
    </section>
    </MediaActionsProvider>
  )
}
