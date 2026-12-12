import type { JSX } from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { CrewWorker } from '@anvil/protocol/crews'
import { isTaskSettled } from '@anvil/protocol/task-settlement'
import { cn } from '../../ui'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { askAboutScreenshot } from '../../state/composer-screenshots'
import type { MediaItem } from './media-bursts'

export interface MediaActionResult {
  ok: boolean
  text: string
}

export interface MediaActions {
  askDisabled: (item: MediaItem) => string | null
  ask: (item: MediaItem) => MediaActionResult
  jump?: (item: MediaItem) => void
  jumpFromThumb?: boolean
}

const MediaActionsContext = createContext<MediaActions | null>(null)
export const MediaActionsProvider = MediaActionsContext.Provider

const EXTENSIONS: Record<MediaItem['media']['mimeType'], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

export function mediaFilename(item: MediaItem): string {
  const tool = item.source.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'screenshot'
  const date = new Date(item.ts)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `${tool}-${stamp}.${EXTENSIONS[item.media.mimeType] ?? 'png'}`
}

async function mediaBlob(item: MediaItem): Promise<Blob> {
  const url = await window.anvil.tasks.mediaUrl(item.taskId, { id: item.media.id })
  const response = await fetch(url)
  if (!response.ok) throw new Error('Image unavailable')
  return response.blob()
}

async function pngBlob(item: MediaItem): Promise<Blob> {
  const blob = await mediaBlob(item)
  if (item.media.mimeType === 'image/png') return blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' })
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => png ? resolve(png) : reject(new Error('Image could not be converted')), 'image/png'))
  } finally {
    bitmap.close()
  }
}

export async function copyMedia(item: MediaItem): Promise<MediaActionResult> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    return { ok: false, text: 'Clipboard unavailable on this connection. Use Download instead.' }
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(item) })])
    return { ok: true, text: 'Copied' }
  } catch {
    return { ok: false, text: 'Could not copy the image. Use Download instead.' }
  }
}

export async function downloadMedia(item: MediaItem): Promise<MediaActionResult> {
  try {
    const url = URL.createObjectURL(await mediaBlob(item))
    const link = document.createElement('a')
    link.href = url
    link.download = mediaFilename(item)
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
    return { ok: true, text: 'Downloaded' }
  } catch {
    return { ok: false, text: 'Could not download the image' }
  }
}

export function useScreenshotAsk(taskId: string, workers?: readonly CrewWorker[]): Pick<MediaActions, 'ask' | 'askDisabled'> {
  const task = useStore((state) => state.tasks.find((candidate) => candidate.id === taskId))
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const switching = useStore((state) => state.workspaceSwitching)
  const modelsByAgent = useStore((state) => state.modelsByAgent)
  const loadAgentModels = useStore((state) => state.loadAgentModels)
  const agentIds = [...new Set([task?.agentId, ...(workers ?? []).map((worker) => worker.agentId)].filter(Boolean))].join('\n')

  useEffect(() => {
    if (!workspaceId || switching) return
    for (const agentId of agentIds.split('\n')) if (agentId && !modelsByAgent[agentId]) void loadAgentModels(agentId)
  }, [agentIds, loadAgentModels, modelsByAgent, switching, workspaceId])

  return useMemo(() => {
    const worker = (item: MediaItem): CrewWorker | undefined => workers?.find((candidate) => candidate.id === item.workerId)
    return {
      askDisabled: (item) => {
        if (!task || isTaskSettled(task)) return 'This task is archived and cannot receive messages'
        const owner = worker(item)
        const agentId = owner?.agentId ?? task.agentId
        const model = owner ? owner.model : task.model
        if (model && modelsByAgent[agentId]?.capabilitiesByModel?.[model]?.imageInput === false) return `${model} cannot read images`
        return null
      },
      ask: (item) => askAboutScreenshot({ taskId: item.taskId, media: item.media, ts: item.ts }, worker(item)?.id)
    }
  }, [modelsByAgent, task, workers])
}

const THUMB_BUTTON = 'flex size-[22px] items-center justify-center border border-line-strong bg-overlay text-dim outline-none hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:text-faint disabled:hover:text-faint'
const BAR_BUTTON = 'flex h-8 shrink-0 items-center gap-1.5 border border-line-strong bg-overlay px-2.5 text-dim outline-none hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:text-faint disabled:hover:text-faint'

export function MediaActionBar({ item, variant, onClose, className }: {
  item: MediaItem
  variant: 'thumb' | 'lightbox'
  onClose?: () => void
  className?: string
}): JSX.Element {
  const actions = useContext(MediaActionsContext)
  const [status, setStatus] = useState<MediaActionResult | null>(null)
  const [busy, setBusy] = useState(false)
  const timer = useRef(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(timer.current)
    }
  }, [])
  useEffect(() => setStatus(null), [item.key])

  const report = useCallback((result: MediaActionResult): void => {
    if (!mounted.current) return
    setStatus(result)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setStatus(null), result.ok ? 1600 : 4200)
  }, [])
  const run = (action: (item: MediaItem) => Promise<MediaActionResult>): void => {
    if (busy) return
    setBusy(true)
    void action(item).then(report).finally(() => {
      if (mounted.current) setBusy(false)
    })
  }
  const askReason = actions ? actions.askDisabled(item) : null
  const thumb = variant === 'thumb'
  const button = thumb ? THUMB_BUTTON : BAR_BUTTON
  const size = thumb ? 12 : 14
  const label = (text: string): JSX.Element | null => thumb ? null : <span>{text}</span>
  const showJump = actions?.jump && (!thumb || actions.jumpFromThumb)

  return (
    <div role="toolbar" aria-label={`Actions for screenshot from ${item.source}`} data-media-actions={item.key}
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => { if (thumb) event.stopPropagation() }}
      className={cn('flex items-center', thumb ? 'gap-px' : 'flex-wrap gap-1.5', className)}>
      {actions && <button type="button" className={button} disabled={askReason !== null}
        aria-label={askReason ? `Ask about this: ${askReason}` : 'Ask about this'}
        title={askReason ?? 'Ask about this: attach it to your next message'}
        onClick={() => {
          const result = actions.ask(item)
          if (result.ok && onClose) onClose()
          else report(result)
        }}>
        <Icon icon="paperclip" size={size} aria-hidden="true" />{label('Ask about this')}
      </button>}
      <button type="button" className={button} disabled={busy} aria-label="Copy image" title="Copy image" onClick={() => run(copyMedia)}>
        <Icon icon="copy" size={size} aria-hidden="true" />{label('Copy')}
      </button>
      <button type="button" className={button} disabled={busy} aria-label="Download image" title={`Download ${mediaFilename(item)}`} onClick={() => run(downloadMedia)}>
        <Icon icon="download" size={size} aria-hidden="true" />{label('Download')}
      </button>
      {showJump && <button type="button" className={button} aria-label="Jump to event" title="Jump to the event that produced this image"
        onClick={() => {
          onClose?.()
          actions.jump!(item)
        }}>
        <Icon icon="table-of-contents" size={size} aria-hidden="true" />{label('Jump to event')}
      </button>}
      <span role="status" className={cn('font-mono text-[11px]', status && !status.ok ? 'text-warn' : 'text-ok',
        thumb ? 'pointer-events-none absolute left-0 top-full z-20 mt-0.5 w-max max-w-[260px] bg-overlay px-1.5 py-0.5 empty:hidden' : 'min-w-0 px-1')}>
        {status?.text}
      </span>
    </div>
  )
}
