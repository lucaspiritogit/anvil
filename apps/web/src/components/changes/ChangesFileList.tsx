import type { JSX } from 'react'
import { memo, useState } from 'react'
import { Icon, type IconName } from '../../icons'
import { cn } from '../../ui'
import { asciiBar } from '../AsciiMeter'
import { splitPath, type FileChangeKind } from './review-state'

export interface ChangedFile {
  name: string
  kind: FileChangeKind
  additions: number
  deletions: number
}

export const CHANGE_KIND_TONE: Record<FileChangeKind, string> = {
  A: 'text-ok',
  M: 'text-warn',
  D: 'text-danger',
  R: 'text-review'
}

const CHANGE_KIND_LABEL: Record<FileChangeKind, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed'
}

const CHANGE_KIND_ICON: Record<FileChangeKind, IconName> = {
  A: 'p-plus',
  M: 'p-edit',
  D: 'p-x',
  R: 'p-chev'
}

export function ViewedCheckbox({ checked, label, title, onChange }: {
  checked: boolean
  label?: string
  title?: string
  onChange: (checked: boolean) => void
}): JSX.Element {
  return <span className="relative grid size-3.5 shrink-0 place-items-center">
    <input
      type="checkbox"
      aria-label={label}
      title={title}
      className="peer size-3.5 cursor-pointer appearance-none rounded-ui-xs border-[1.5px] border-line-strong transition-colors duration-[120ms] checked:border-ok checked:bg-ok hover:border-dim focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
    />
    <Icon icon="p-check" size={10} aria-hidden="true" strokeWidth={2.4} className="pointer-events-none absolute hidden text-canvas peer-checked:block" />
  </span>
}

export function ChangeKindMarker({ kind }: { kind: FileChangeKind }): JSX.Element {
  return <span title={CHANGE_KIND_LABEL[kind]} className={cn('flex shrink-0 items-center gap-0.5 font-mono text-[11px] font-semibold', CHANGE_KIND_TONE[kind])}>
    <Icon icon={CHANGE_KIND_ICON[kind]} size={14} aria-hidden="true" />
    <span className="w-[1ch] text-center">{kind}</span>
    <span className="sr-only"> {CHANGE_KIND_LABEL[kind]}</span>
  </span>
}

export function LineStats({ additions, deletions, className }: { additions: number; deletions: number; className?: string }): JSX.Element {
  return <span className={cn('shrink-0 font-mono text-[11.5px] tabular-nums', className)}>
    <span className="text-ok">+{additions}</span>
    {' '}
    <span className="text-danger">−{deletions}</span>
  </span>
}

export function FilePath({ name, dimmed, className }: { name: string; dimmed?: boolean; className?: string }): JSX.Element {
  const { dir, base } = splitPath(name)
  return <span title={name} className={cn('flex min-w-0 font-mono', className)}>
    {dir && <span className="min-w-0 shrink truncate text-faint">{dir}</span>}
    <span className={cn('min-w-[3ch] shrink-[0.25] truncate', dimmed ? 'text-dim line-through decoration-faint' : 'text-fg')}>{base}</span>
  </span>
}

export function ReviewProgress({ viewed, total }: { viewed: number; total: number }): JSX.Element {
  const bar = asciiBar(total === 0 ? 0 : viewed / total, 12)
  const filled = bar.indexOf('░') < 0 ? bar.length : bar.indexOf('░')
  const complete = total > 0 && viewed === total
  return <span className="flex items-center gap-2">
    <span
      role="progressbar"
      aria-label="Files viewed"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={viewed}
      className="select-none text-[11px] leading-none tracking-[-0.04em]"
    >
      <span className="text-ok">{bar.slice(0, filled)}</span>
      <span className="text-line-strong">{bar.slice(filled)}</span>
    </span>
    <span className={cn('tabular-nums', complete ? 'text-ok' : 'text-soft')}>{viewed} of {total} viewed</span>
  </span>
}

export const ChangesFileList = memo(function ChangesFileList({
  files, viewed, active, onJump, onMarkViewed
}: {
  files: readonly ChangedFile[]
  viewed: ReadonlySet<string>
  active: string | null
  onJump: (name: string) => void
  onMarkViewed: (name: string, checked: boolean) => void
}): JSX.Element {
  const [open, setOpen] = useState(files.length <= 3)
  return (
    <nav
      aria-label="Changed files"
      className="flex shrink-0 flex-col border-b border-line @min-[900px]/changes:w-[280px] @min-[900px]/changes:border-r @min-[900px]/changes:border-b-0"
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex h-8 shrink-0 items-center gap-1.5 px-4 text-left text-xs text-dim hover:text-fg @min-[900px]/changes:hidden"
        onClick={() => setOpen((value) => !value)}
      >
        <Icon icon="p-chev" size={14} aria-hidden="true" className={cn('transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-90')} />
        Files
        <span className="tabular-nums text-faint">{files.length}</span>
      </button>
      <ul className={cn(
        'max-h-[30vh] min-h-0 overflow-auto overscroll-contain px-2 pb-2 @min-[900px]/changes:block @min-[900px]/changes:max-h-none @min-[900px]/changes:flex-1 @min-[900px]/changes:py-2',
        !open && 'hidden'
      )}>
        {files.map((file) => {
          const isViewed = viewed.has(file.name)
          return <li
            key={file.name}
            className={cn('group flex items-center gap-2 rounded-ui-md px-2 hover:bg-hover', active === file.name && 'bg-overlay')}
          >
            <ViewedCheckbox
              label={`Viewed ${file.name}`}
              title="Viewed"
              checked={isViewed}
              onChange={(checked) => onMarkViewed(file.name, checked)}
            />
            <button
              type="button"
              aria-label={`${file.name}, ${CHANGE_KIND_LABEL[file.kind].toLowerCase()}, +${file.additions} −${file.deletions}`}
              className="flex min-w-0 flex-1 items-center gap-2 py-[5px] text-left text-[12.5px] focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => onJump(file.name)}
            >
              <ChangeKindMarker kind={file.kind} />
              <FilePath name={file.name} dimmed={isViewed} className="flex-1" />
              <LineStats additions={file.additions} deletions={file.deletions} />
            </button>
          </li>
        })}
      </ul>
    </nav>
  )
})
