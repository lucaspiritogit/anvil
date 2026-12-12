import type { JSX } from 'react'
import { cn } from '../../ui'
import type { MediaGroup } from './media-bursts'
import { MediaThumb } from './MediaThumb'

export function MediaGroupView({ group, animate, onOpen, className }: {
  group: MediaGroup
  animate?: boolean
  onOpen: (key: string) => void
  className?: string
}): JSX.Element {
  const first = group.items[0]
  const last = group.items[group.items.length - 1]
  const count = group.items.length
  if (group.kind === 'single') {
    return (
      <div data-media-group={group.id} className={cn('flex w-fit max-w-full flex-wrap items-center gap-1.5', className)}>
        {group.items.map((item, index) => <MediaThumb key={index === 0 ? 'first' : item.key} item={item} animate={animate} onOpen={onOpen} />)}
      </div>
    )
  }
  return (
    <div data-media-group={group.id} data-media-burst role="group" aria-label={`${count} frames from ${first.source}`}
      className={cn('flex w-fit max-w-full items-center gap-1.5 border border-line bg-raised/60 p-1.5', className)}>
      <MediaThumb key="first" item={first} label={`first of ${count} frames from ${first.source}`} animate={animate} onOpen={onOpen} />
      <span aria-hidden="true" className="select-none font-mono text-[11px] text-faint">···</span>
      <MediaThumb key="last" item={last} label={`last of ${count} frames from ${last.source}`} animate={animate} onOpen={onOpen} />
      <span className="select-none px-1.5 font-mono text-[11px] text-dim tabular-nums">{count} frames</span>
    </div>
  )
}
