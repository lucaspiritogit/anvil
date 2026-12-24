import { FEATURE_ICON } from '../feature-icons'
import { Icon, type IconName } from '../icons'
import { cn } from '../ui'

const icons = {
  snoozed: 'clock',
  running: 'loader-circle',
  'needs-input': 'circle-alert',
  review: 'circle-dot',
  done: 'circle-check',
  failed: 'circle-x',
  idle: 'circle-dashed',
  check: 'check',
  factories: FEATURE_ICON.factories,
  board: FEATURE_ICON.board,
  analytics: FEATURE_ICON.analytics,
  settings: FEATURE_ICON.settings,
  collapse: 'arrow-left-to-line',
  expand: 'chevron-right',
  down: 'chevron-down',
  up: 'chevron-up',
  more: 'ellipsis',
  plus: 'plus',
  close: 'x',
  search: 'search',
  compose: FEATURE_ICON.newTask
} satisfies Record<string, IconName>

export type SidebarGlyphName = keyof typeof icons

export function SidebarGlyph({ icon, size = 16, className }: {
  icon: SidebarGlyphName
  size?: number
  className?: string
}) {
  return <Icon icon={icons[icon]} size={size} aria-hidden="true" className={cn('shrink-0', className)} />
}
