import type { JSX } from 'react'
import { useState } from 'react'
import { cn } from '../../ui'
import type { MediaItem } from './media-bursts'
import { useTaskMediaUrl } from './use-task-media-url'
import { MediaActionBar } from './media-actions'

export const MEDIA_THUMB_HEIGHT = 96
const MIN_ASPECT = 0.5
const MAX_ASPECT = 2.4
const DEFAULT_ASPECT = 1.6

function thumbAspect(item: MediaItem): number {
  const { width, height } = item.media
  if (!width || !height) return DEFAULT_ASPECT
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, width / height))
}

const FRAME = 'relative block shrink-0 overflow-hidden border border-line bg-raised'

export function MediaThumb({ item, label, animate, onOpen }: {
  item: MediaItem
  label?: string
  animate?: boolean
  onOpen: (key: string) => void
}): JSX.Element {
  const expired = item.media.expired === true
  const { url, failed, onError } = useTaskMediaUrl(item.taskId, item.media.id, !expired)
  const [entering] = useState(animate === true)
  const style = { height: MEDIA_THUMB_HEIGHT, aspectRatio: String(thumbAspect(item)) }
  const name = label ?? `Screenshot from ${item.source}`
  if (expired || failed) {
    return (
      <span role="img" aria-label={`${name} ${expired ? 'expired' : 'unavailable'}`} data-media-state={expired ? 'expired' : 'error'} style={style}
        className={cn(FRAME, 'flex items-center justify-center border-dashed px-2 text-center font-mono text-[10px] text-faint')}>
        {expired ? 'expired' : 'unavailable'}
      </span>
    )
  }
  return (
    <span className="group/media relative block shrink-0">
    <button type="button" aria-label={`Open ${name}`} aria-haspopup="dialog" data-media-key={item.key} style={style}
      onClick={(event) => {
        event.stopPropagation()
        onOpen(item.key)
      }}
      className={cn(FRAME, 'cursor-zoom-in outline-none transition-colors hover:border-line-strong focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-accent',
        entering && 'motion-safe:animate-media-in')}>
      {url && <img src={url} alt="" loading="lazy" decoding="async" draggable={false}
        width={item.media.width} height={item.media.height} onError={onError}
        className="size-full object-cover" />}
    </button>
    <MediaActionBar item={item} variant="thumb"
      className="absolute left-1 top-1 z-10 opacity-0 transition-opacity focus-within:opacity-100 group-hover/media:opacity-100" />
    </span>
  )
}
