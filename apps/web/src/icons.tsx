import type { JSX, SVGProps } from 'react'
import anvil from './icons/anvil.svg?raw'
import archive from './icons/archive.svg?raw'
import arrowBigUp from './icons/arrow-big-up.svg?raw'
import arrowLeftToLine from './icons/arrow-left-to-line.svg?raw'
import arrowRightToLine from './icons/arrow-right-to-line.svg?raw'
import ban from './icons/ban.svg?raw'
import bellRing from './icons/bell-ring.svg?raw'
import bot from './icons/bot.svg?raw'
import users from './icons/users.svg?raw'
import brainCircuit from './icons/brain-circuit.svg?raw'
import brain from './icons/brain.svg?raw'
import check from './icons/check.svg?raw'
import chevronDown from './icons/chevron-down.svg?raw'
import chevronUp from './icons/chevron-up.svg?raw'
import chevronsUpDown from './icons/chevrons-up-down.svg?raw'
import code from './icons/code.svg?raw'
import coffee from './icons/coffee.svg?raw'
import command from './icons/command.svg?raw'
import copy from './icons/copy.svg?raw'
import download from './icons/download.svg?raw'
import fileCode from './icons/file-code.svg?raw'
import fileText from './icons/file-text.svg?raw'
import file from './icons/file.svg?raw'
import folderGit2 from './icons/folder-git-2.svg?raw'
import folderPlus from './icons/folder-plus.svg?raw'
import folder from './icons/folder.svg?raw'
import frame from './icons/frame.svg?raw'
import gitBranch from './icons/git-branch.svg?raw'
import keyboard from './icons/keyboard.svg?raw'
import layers from './icons/layers.svg?raw'
import loader from './icons/loader.svg?raw'
import merge from './icons/merge.svg?raw'
import monitor from './icons/monitor.svg?raw'
import moonStar from './icons/moon-star.svg?raw'
import paperclip from './icons/paperclip.svg?raw'
import pcCase from './icons/pc-case.svg?raw'
import server from './icons/server.svg?raw'
import pencil from './icons/pencil.svg?raw'
import plus from './icons/plus.svg?raw'
import rabbit from './icons/rabbit.svg?raw'
import search from './icons/search.svg?raw'
import settings from './icons/settings.svg?raw'
import chartNoAxesCombined from './icons/chart-no-axes-combined.svg?raw'
import sparkles from './icons/sparkles.svg?raw'
import squareKanban from './icons/square-kanban.svg?raw'
import terminal from './icons/terminal.svg?raw'
import shieldCheck from './icons/shield-check.svg?raw'
import trash from './icons/trash.svg?raw'
import upload from './icons/upload.svg?raw'
import tableOfContents from './icons/table-of-contents.svg?raw'
import waypoints from './icons/waypoints.svg?raw'
import x from './icons/x.svg?raw'
import wrench from './icons/wrench.svg?raw'
import plug from './icons/plug.svg?raw'
import info from './icons/info.svg?raw'
import triangleAlert from './icons/triangle-alert.svg?raw'
import user from './icons/user.svg?raw'

// Only bundled artwork enters this map. Inline SVG keeps currentColor and sizing
// consistent with the surrounding controls without an icon runtime dependency.
function body(svg: string): string {
  const start = svg.indexOf('<svg')
  const end = svg.indexOf('>', start)
  const stroke = svg.slice(start, end).includes('stroke="currentColor"') ? 'currentColor' : 'none'
  // Preserve the export's root stroke so transparent background rects stay invisible.
  return `<g stroke="${stroke}">${svg.slice(end + 1, svg.lastIndexOf('</svg>'))}</g>`
}

const artwork = {
  anvil: body(anvil),
  archive: body(archive),
  'arrow-big-up': body(arrowBigUp),
  'arrow-left-to-line': body(arrowLeftToLine),
  'arrow-right-to-line': body(arrowRightToLine),
  ban: body(ban),
  'bell-ring': body(bellRing),
  bot: body(bot),
  users: body(users),
  'brain-circuit': body(brainCircuit),
  brain: body(brain),
  check: body(check),
  'chevron-down': body(chevronDown),
  'chevron-up': body(chevronUp),
  'chevron-left': `<g transform="rotate(90 12 12)">${body(chevronDown)}</g>`,
  'chevron-right': `<g transform="rotate(-90 12 12)">${body(chevronDown)}</g>`,
  'chevrons-up-down': body(chevronsUpDown),
  code: body(code),
  coffee: body(coffee),
  command: body(command),
  copy: body(copy),
  download: body(download),
  file: body(file),
  'file-code': body(fileCode),
  'file-text': body(fileText),
  'folder-git-2': body(folderGit2),
  'folder-plus': body(folderPlus),
  folder: body(folder),
  frame: body(frame),
  'git-branch': body(gitBranch),
  keyboard: body(keyboard),
  layers: body(layers),
  loader: body(loader),
  merge: body(merge),
  monitor: body(monitor),
  'moon-star': body(moonStar),
  paperclip: body(paperclip),
  'pc-case': body(pcCase),
  server: body(server),
  pencil: body(pencil),
  plus: body(plus),
  minus: '<path stroke="currentColor" d="M5 12h14"/>',
  'arrow-up': '<path stroke="currentColor" d="M12 19V5m-6 6 6-6 6 6"/>',
  stop: '<rect stroke="currentColor" x="6" y="6" width="12" height="12" rx="2"/>',
  'list-end': '<path stroke="currentColor" d="M16 5H3m13 7H3m6 7H3m18-7v4a2 2 0 0 1-2 2h-5m3-3-3 3 3 3"/>',
  expand: '<path stroke="currentColor" d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  restore: '<path stroke="currentColor" d="M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5"/>',
  smartphone: '<rect stroke="currentColor" x="6" y="2" width="12" height="20" rx="2"/><path stroke="currentColor" d="M11 18h2"/>',
  reload: '<path stroke="currentColor" d="M20 10a8 8 0 1 0-.6 5M20 4v6h-6"/>',
  rabbit: body(rabbit),
  search: body(search),
  settings: body(settings),
  'chart-no-axes-combined': body(chartNoAxesCombined),
  sparkles: body(sparkles),
  'square-kanban': body(squareKanban),
  play: '<path stroke="currentColor" d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/>',
  terminal: body(terminal),
  trash: body(trash),
  upload: body(upload),
  'table-of-contents': body(tableOfContents),
  'shield-check': body(shieldCheck),
  waypoints: body(waypoints),
  x: body(x),
  wrench: body(wrench),
  plug: body(plug),
  info: body(info),
  'triangle-alert': body(triangleAlert),
  user: body(user),
  clock: '<circle stroke="currentColor" cx="12" cy="12" r="9"/><path stroke="currentColor" d="M12 7v5l3 2"/>',
  ellipsis: '<circle fill="currentColor" cx="5" cy="12" r="1.5"/><circle fill="currentColor" cx="12" cy="12" r="1.5"/><circle fill="currentColor" cx="19" cy="12" r="1.5"/>'
}

export type IconName = keyof typeof artwork

// Keep this prop stable across renders. Replacing the SVG children on input blur
// would remove the pointer target between mousedown and mouseup and lose clicks.
const markup = Object.fromEntries(
  Object.entries(artwork).map(([name, html]) => [name, { __html: html }])
) as Record<IconName, { __html: string }>

type IconProps = Omit<SVGProps<SVGSVGElement>, 'children' | 'dangerouslySetInnerHTML'> & {
  icon: IconName
  size?: number
}

export function Icon({ icon, size = 24, ...props }: IconProps): JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
      dangerouslySetInnerHTML={markup[icon]}
    />
  )
}
