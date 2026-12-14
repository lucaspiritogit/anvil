import type { JSX } from 'react'
import { useEffect, useState } from 'react'
import type { Task } from '@anvil/protocol/types'
import { taskName } from '../task-name'

const GLYPHS = '/\\|_-=+*<>:#%~^░▒▓'
const FRAME_MS = 55
const DRAFT_WIDTHS = [14, 19, 11, 16]
const HOLD_FRAMES = 8
const DECODE_TAIL = 6

function scramble(length: number, frame: number): string {
  return Array.from({ length }, (_, index) => {
    const noise = Math.sin(index * 127.1 + Math.floor((frame + index) / 3) * 311.7) * 43_758.5453
    return GLYPHS[Math.floor((noise - Math.floor(noise)) * GLYPHS.length)]
  }).join('')
}

function draftLength(frame: number): number {
  let step = frame % DRAFT_WIDTHS.reduce((total, width) => total + width * 2 + HOLD_FRAMES, 0)
  for (const width of DRAFT_WIDTHS) {
    if (step < width) return step + 1
    if (step < width + HOLD_FRAMES) return width
    if (step < width * 2 + HOLD_FRAMES) return width * 2 + HOLD_FRAMES - step
    step -= width * 2 + HOLD_FRAMES
  }
  return 1
}

export function SessionTitle({ task }: { task: Pick<Task, 'title' | 'titlePending'> }): JSX.Element {
  const pending = task.titlePending === true
  const [wasPending, setWasPending] = useState(pending)
  const [revealing, setRevealing] = useState(false)
  const [frame, setFrame] = useState(0)
  const [reducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  if (pending !== wasPending) {
    setWasPending(pending)
    setRevealing(!pending && !reducedMotion)
    setFrame(0)
  }

  const characters = Array.from(task.title)
  const decoding = revealing && frame < characters.length
  const animated = !reducedMotion && (pending || decoding)

  useEffect(() => {
    if (!animated) return
    const timer = setInterval(() => setFrame((current) => current + 1), FRAME_MS)
    return () => clearInterval(timer)
  }, [animated])

  if (!animated) return <>{taskName(task)}</>

  const written = pending ? '' : characters.slice(0, frame).join('')
  const length = pending ? draftLength(frame) : Math.min(DECODE_TAIL, characters.length - frame)

  return (
    <>
      <span className="sr-only">{taskName(task)}</span>
      <span aria-hidden="true" className="whitespace-pre" data-testid="session-title-animation">
        {written}
        <span className="font-mono leading-none text-dim">{scramble(length, frame)}</span>
        <span className="font-mono leading-none text-ember-400">▌</span>
      </span>
    </>
  )
}
