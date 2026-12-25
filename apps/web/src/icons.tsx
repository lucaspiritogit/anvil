import type { JSX, SVGProps } from 'react'
import anvil from './icons/anvil.svg?raw'
import archive from './icons/archive.svg?raw'
import pin from './icons/pin.svg?raw'
import pinOff from './icons/pin-off.svg?raw'
import archiveRestore from './icons/archive-restore.svg?raw'
import mail from './icons/mail.svg?raw'
import mailOpen from './icons/mail-open.svg?raw'
import alarmClock from './icons/alarm-clock.svg?raw'
import alarmClockOff from './icons/alarm-clock-off.svg?raw'
import fileDiff from './icons/file-diff.svg?raw'
import arrowBigUp from './icons/arrow-big-up.svg?raw'
import arrowLeftToLine from './icons/arrow-left-to-line.svg?raw'
import arrowRightToLine from './icons/arrow-right-to-line.svg?raw'
import ban from './icons/ban.svg?raw'
import sun from './icons/sun.svg?raw'
import moon from './icons/moon.svg?raw'
import circleCheck from './icons/circle-check.svg?raw'
import circleX from './icons/circle-x.svg?raw'
import circleAlert from './icons/circle-alert.svg?raw'
import circleDashed from './icons/circle-dashed.svg?raw'
import circleDot from './icons/circle-dot.svg?raw'
import loaderCircle from './icons/loader-circle.svg?raw'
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
import factory from './icons/factory.svg?raw'
import gitPullRequest from './icons/git-pull-request.svg?raw'
import cpu from './icons/cpu.svg?raw'
import palette from './icons/palette.svg?raw'
import slidersHorizontal from './icons/sliders-horizontal.svg?raw'
import wandSparkles from './icons/wand-sparkles.svg?raw'
import userRound from './icons/user-round.svg?raw'
import clipboardCheck from './icons/clipboard-check.svg?raw'
import columns3 from './icons/columns-3.svg?raw'
import trophy from './icons/trophy.svg?raw'
import messagesSquare from './icons/messages-square.svg?raw'
import network from './icons/network.svg?raw'
import gauge from './icons/gauge.svg?raw'
import folderTree from './icons/folder-tree.svg?raw'
import laptop from './icons/laptop.svg?raw'
import globe from './icons/globe.svg?raw'
import layoutTemplate from './icons/layout-template.svg?raw'
import squarePen from './icons/square-pen.svg?raw'
import split from './icons/split.svg?raw'
import workflow from './icons/workflow.svg?raw'
import hand from './icons/hand.svg?raw'
import images from './icons/images.svg?raw'
import notebookText from './icons/notebook-text.svg?raw'
import pChev from './icons/prototype/chev.svg?raw'
import pShell from './icons/prototype/shell.svg?raw'
import pThought from './icons/prototype/thought.svg?raw'
import pTool from './icons/prototype/tool.svg?raw'
import pRead from './icons/prototype/read.svg?raw'
import pEdit from './icons/prototype/edit.svg?raw'
import pWrite from './icons/prototype/write.svg?raw'
import pSearch from './icons/prototype/search.svg?raw'
import pTodo from './icons/prototype/todo.svg?raw'
import pSystem from './icons/prototype/system.svg?raw'
import pAssistant from './icons/prototype/assistant.svg?raw'
import pUser from './icons/prototype/user.svg?raw'
import pCheck from './icons/prototype/check.svg?raw'
import pX from './icons/prototype/x.svg?raw'
import pFiles from './icons/prototype/files.svg?raw'
import pTest from './icons/prototype/test.svg?raw'
import pClock from './icons/prototype/clock.svg?raw'
import pCoin from './icons/prototype/coin.svg?raw'
import pCopy from './icons/prototype/copy.svg?raw'
import pBranch from './icons/prototype/branch.svg?raw'
import pCpu from './icons/prototype/cpu.svg?raw'
import pThread from './icons/prototype/thread.svg?raw'
import pOpen from './icons/prototype/open.svg?raw'
import pStop from './icons/prototype/stop.svg?raw'
import pRetry from './icons/prototype/retry.svg?raw'
import pInbox from './icons/prototype/inbox.svg?raw'
import pDiff from './icons/prototype/diff.svg?raw'
import pPr from './icons/prototype/pr.svg?raw'
import pAttach from './icons/prototype/attach.svg?raw'
import pCollapse from './icons/prototype/collapse.svg?raw'
import pExpand from './icons/prototype/expand.svg?raw'
import pLive from './icons/prototype/live.svg?raw'
import pWarn from './icons/prototype/warn.svg?raw'
import pPlus from './icons/prototype/plus.svg?raw'
import pMachine from './icons/prototype/machine.svg?raw'
import pPlay from './icons/prototype/play.svg?raw'
import pUp from './icons/prototype/up.svg?raw'
import pKcmd from './icons/prototype/kcmd.svg?raw'
import pKret from './icons/prototype/kret.svg?raw'
import pKshift from './icons/prototype/kshift.svg?raw'

// Only bundled artwork enters this map. Inline SVG keeps currentColor and sizing
// consistent with the surrounding controls without an icon runtime dependency.
function body(svg: string): string {
  const start = svg.indexOf('<svg')
  const end = svg.indexOf('>', start)
  const stroke = svg.slice(start, end).includes('stroke="currentColor"') ? 'currentColor' : 'none'
  // Preserve the export's root stroke so transparent background rects stay invisible.
  return `<g stroke="${stroke}">${svg.slice(end + 1, svg.lastIndexOf('</svg>'))}</g>`
}

const prototypeArtwork = {
  'p-grid': '<path fill="currentColor" shape-rendering="crispEdges" d="M1 1h6v6H1zm8 0h6v6H9zM1 9h6v6H1zm8 0h2v2H9zm4 0h2v2h-2zm-2 2h2v2h-2zm-2 2h2v2H9zm4 0h2v2h-2z"/>',
  'p-pulse': '<path fill="currentColor" shape-rendering="crispEdges" d="M0 7h3V5h1V2h2v3h1v3h1v3h1V8h1V5h2v2h4v2h-5v2h-1v3H7v-2H6V9H5V7H4v2H0z"/>',
  'p-alert': '<path fill="currentColor" fill-rule="evenodd" shape-rendering="crispEdges" d="M6 1h4v2h2v2h2v2h2v2h-2v2h-2v2h-2v2H6v-2H4v-2H2V9H0V7h2V5h2V3h2zm1 3v5h2V4zm0 6v2h2v-2z"/>',
  'p-complete': '<path fill="currentColor" shape-rendering="crispEdges" d="M13 2h2v3h-2v2h-2v2H9v2H7v2H5v-2H3V9H1V6h2v1h2v2h2V8h2V6h2V4h2z"/>',
  'p-session': '<g fill="currentColor" shape-rendering="crispEdges"><path fill-rule="evenodd" d="M3 1h10v1h2v2h1v6h-1v2h-2v1H7v1H5v1H2v-3H1v-2H0V4h1V2h2zM3 3v1H2v6h2v3h1v-1h1v-1h7v-1h1V4h-1V3z"/><path d="M4 6h2v2H4zm3 0h2v2H7zm3 0h2v2h-2z"/><path opacity=".55" d="M3 9h1v1H3zm2 0h1v1H5zm2 0h1v1H7zm2 0h1v1H9zm2 0h1v1h-1z"/></g>',
  'p-task': '<g fill="currentColor" shape-rendering="crispEdges"><path fill-rule="evenodd" d="M5 0h6v2h3v1h1v12h-1v1H2v-1H1V3h1V2h3zM3 4v10h10V4h-2v1H5V4zm4-2v1h2V2z"/><path d="M10 6h2v2h-1v1h-1v1H9v1H8v1H6v-1H5v-1H4V8h2v1h1v1h1V9h1V8h1z"/><path opacity=".55" d="M3 12h1v1H3zm1 1h1v1H4zm6 0h1v1h-1zm1-1h1v1h-1zm1 1h1v1h-1z"/></g>',
  'p-chev': body(pChev),
  'p-shell': body(pShell),
  'p-thought': body(pThought),
  'p-tool': body(pTool),
  'p-read': body(pRead),
  'p-edit': body(pEdit),
  'p-write': body(pWrite),
  'p-search': body(pSearch),
  'p-todo': body(pTodo),
  'p-system': body(pSystem),
  'p-assistant': body(pAssistant),
  'p-user': body(pUser),
  'p-check': body(pCheck),
  'p-x': body(pX),
  'p-files': body(pFiles),
  'p-test': body(pTest),
  'p-clock': body(pClock),
  'p-coin': body(pCoin),
  'p-copy': body(pCopy),
  'p-branch': body(pBranch),
  'p-cpu': body(pCpu),
  'p-thread': body(pThread),
  'p-open': body(pOpen),
  'p-stop': body(pStop),
  'p-retry': body(pRetry),
  'p-inbox': body(pInbox),
  'p-diff': body(pDiff),
  'p-pr': body(pPr),
  'p-attach': body(pAttach),
  'p-collapse': body(pCollapse),
  'p-expand': body(pExpand),
  'p-live': body(pLive),
  'p-warn': body(pWarn),
  'p-plus': body(pPlus),
  'p-machine': body(pMachine),
  'p-play': body(pPlay),
  'p-up': body(pUp),
  'p-kcmd': body(pKcmd),
  'p-kret': body(pKret),
  'p-kshift': body(pKshift)
}

const artwork = {
  anvil: body(anvil),
  archive: body(archive),
  'pin': body(pin),
  'pin-off': body(pinOff),
  'archive-restore': body(archiveRestore),
  'mail': body(mail),
  'mail-open': body(mailOpen),
  'alarm-clock': body(alarmClock),
  'alarm-clock-off': body(alarmClockOff),
  'file-diff': body(fileDiff),
  'arrow-big-up': body(arrowBigUp),
  'arrow-left-to-line': body(arrowLeftToLine),
  'arrow-right-to-line': body(arrowRightToLine),
  ban: body(ban),
  sun: body(sun),
  moon: body(moon),
  'circle-check': body(circleCheck),
  'circle-x': body(circleX),
  'circle-alert': body(circleAlert),
  'circle-dashed': body(circleDashed),
  'circle-dot': body(circleDot),
  'loader-circle': body(loaderCircle),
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
  factory: body(factory),
  'git-pull-request': body(gitPullRequest),
  cpu: body(cpu),
  palette: body(palette),
  'sliders-horizontal': body(slidersHorizontal),
  'wand-sparkles': body(wandSparkles),
  'user-round': body(userRound),
  'clipboard-check': body(clipboardCheck),
  'columns-2': '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/>',
  'columns-3': body(columns3),
  trophy: body(trophy),
  'messages-square': body(messagesSquare),
  network: body(network),
  gauge: body(gauge),
  'folder-tree': body(folderTree),
  laptop: body(laptop),
  globe: body(globe),
  'layout-template': body(layoutTemplate),
  'square-pen': body(squarePen),
  split: body(split),
  workflow: body(workflow),
  hand: body(hand),
  images: body(images),
  'notebook-text': body(notebookText),
  clock: '<circle stroke="currentColor" cx="12" cy="12" r="9"/><path stroke="currentColor" d="M12 7v5l3 2"/>',
  ellipsis: '<circle fill="currentColor" cx="5" cy="12" r="1.5"/><circle fill="currentColor" cx="12" cy="12" r="1.5"/><circle fill="currentColor" cx="19" cy="12" r="1.5"/>',
  ...prototypeArtwork
}

export type PrototypeIconName = keyof typeof prototypeArtwork

export type IconName = keyof typeof artwork

const prototypeNames = new Set<string>(Object.keys(prototypeArtwork))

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
  const grid16 = prototypeNames.has(icon)
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox={grid16 ? '0 0 16 16' : '0 0 24 24'}
      fill="none"
      strokeWidth={grid16 ? 1.5 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
      dangerouslySetInnerHTML={markup[icon]}
    />
  )
}
