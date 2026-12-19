import { cn } from '../ui'

const characters = {
  all: '*',
  snoozed: '◷',
  running: '▶',
  'needs-input': '!',
  review: '◆',
  done: '✓',
  failed: '×',
  idle: '○',
  session: '@',
  factories: '≡',
  board: '#',
  analytics: '∑',
  settings: '⚙',
  collapse: '‹',
  expand: '›',
  down: '▾',
  up: '▴',
  archive: '↓',
  plus: '+',
  close: '×',
  search: '/'
}

export type SidebarGlyphName = keyof typeof characters

export function SidebarGlyph({ icon, size = 16, className }: {
  icon: SidebarGlyphName
  size?: number
  className?: string
}) {
  return (
    <span aria-hidden="true" style={{ fontSize: size, width: size, height: size }}
      className={cn('inline-grid shrink-0 select-none place-items-center font-mono font-semibold leading-none', className)}>
      {characters[icon]}
    </span>
  )
}
