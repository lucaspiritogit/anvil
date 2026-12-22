import { Icon, type IconName } from '../icons'
import { cn } from '../ui'

const characters = {
  snoozed: '◷',
  running: '▶',
  'needs-input': '!',
  review: '◆',
  done: '✓',
  failed: '×',
  idle: '○'
}

const icons = {
  factories: 'waypoints',
  board: 'square-kanban',
  analytics: 'chart-no-axes-combined',
  settings: 'settings',
  collapse: 'arrow-left-to-line',
  expand: 'chevron-right',
  down: 'chevron-down',
  up: 'chevron-up',
  archive: 'archive',
  plus: 'plus',
  close: 'x',
  search: 'search',
  compose: 'pencil',
  light: 'monitor',
  dark: 'moon-star'
} satisfies Record<string, IconName>

export type SidebarGlyphName = keyof typeof characters | keyof typeof icons

export function SidebarGlyph({ icon, size = 16, className }: {
  icon: SidebarGlyphName
  size?: number
  className?: string
}) {
  if (icon in icons) return <Icon icon={icons[icon as keyof typeof icons]} size={size} aria-hidden="true" className={cn('shrink-0', className)} />
  return (
    <span aria-hidden="true" style={{ fontSize: size, width: size, height: size }}
      className={cn('inline-grid shrink-0 select-none place-items-center font-mono font-semibold leading-none', className)}>
      {characters[icon as keyof typeof characters]}
    </span>
  )
}
