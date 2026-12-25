import { memo, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type JSX, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { taskEventEditLines, type TaskEventEdit } from '@anvil/protocol/task-event-edits'
import { Icon } from '../../icons'
import { cn } from '../../ui'
import { ConversationBranch } from '../ConversationBranch'
import { MessageMarkdown } from '../MessageMarkdown'
import type { MediaGroup } from '../media/media-bursts'
import { MediaGroupView } from '../media/MediaGroupView'
import { firstLine, isCompaction, isMcpTool, rowHead, rowId, isFailedRow, rowStepKind, tailLines, toolKind, toolName, type Permission, type Row, type StepKind, type StreamItem } from '../output-steps'
import { ChainNode, type ChainLinks } from './ChainNode'
import { Fold } from './Fold'
import { countLines, formatDuration, headLines, relativePath, splitPath } from './text'

const OUTPUT_PREVIEW_LINES = 4
const PREVIEW_CHARS_PER_LINE = 600
const EXPANDED_LINES = 400
const EXPANDED_CHARS = 40_000
const EDIT_PREVIEW_LINES = 12
const LIVE_TAIL_LINES = 3
const NOTICE_LINES = 3
const COLLAPSED_MESSAGE_LINES = 15
const COLLAPSIBLE_CHARS = 1500

const LINE_CLAMP: Record<number, string> = { 1: 'line-clamp-1', 3: 'line-clamp-3', 4: 'line-clamp-4' }
const FOCUS = 'outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent'
const ROW = 'group relative rounded-ui-sm pl-7 text-[13.5px]'
const LINE = 'flex min-h-7 min-w-0 items-center gap-2'
const META = 'flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-faint'
const REVEAL = 'transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:hover)]:opacity-0'
const PANEL = 'my-1 overflow-clip rounded-ui-lg bg-raised font-mono text-xs leading-5'
const PANEL_TOGGLE = 'flex h-7 w-full items-center gap-1.5 rounded-none px-3.5 text-left font-sans text-xs text-dim hover:bg-hover hover:text-fg focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-accent'

const KIND_LABEL: Record<StepKind, string> = {
  think: 'Thought', search: 'Search', read: 'Read', edit: 'Edit', shell: 'Shell', msg: 'Message', tool: 'Tool', mcp: 'MCP',
  system: 'System', error: 'Error', note: 'Note', result: 'Result'
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
const exactTimeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

function Time({ ts, className }: { ts: number; className?: string }): JSX.Element {
  return <time dateTime={new Date(ts).toISOString()} title={exactTimeFormat.format(ts)} className={cn('select-none text-xs tabular-nums text-faint', className)}>{timeFormat.format(ts)}</time>
}

function Chevron({ open, className }: { open: boolean; className?: string }): JSX.Element {
  return <Icon icon="chevron-right" size={13} aria-hidden="true" className={cn('shrink-0 text-faint transition-[transform,opacity] duration-200', open && 'rotate-90', className)} />
}

export function CopyButton({ copied, onCopy, className }: { copied: boolean; onCopy: () => void; className?: string }): JSX.Element {
  return (
    <button type="button" aria-label={copied ? 'Copied' : 'Copy event'} title="Copy"
      onClick={(event) => {
        event.stopPropagation()
        onCopy()
      }}
      className={cn('flex size-6 shrink-0 items-center justify-center rounded-ui-sm text-dim transition-[opacity,color] hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline focus-visible:outline-accent', className, copied && 'text-ok-text !opacity-100')}>
      <Icon icon={copied ? 'check' : 'copy'} size={13} aria-hidden="true" />
    </button>
  )
}

function toggleFromClick(event: MouseEvent<HTMLElement>, onToggle: () => void): void {
  if (event.defaultPrevented) return
  const target = event.target as HTMLElement
  const interactive = target.closest('a, button, input, textarea, select, summary, [tabindex]')
  if (interactive && interactive !== event.currentTarget) return
  const detached = target.closest('[data-no-toggle]')
  if (detached && event.currentTarget.contains(detached)) return
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return
  event.stopPropagation()
  onToggle()
}

function toggleFromKey(event: KeyboardEvent<HTMLElement>, onToggle: () => void): void {
  if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
  event.preventDefault()
  onToggle()
}

function toggleProps(expandable: boolean, expanded: boolean, onToggle: () => void): HTMLAttributes<HTMLElement> {
  if (!expandable) return {}
  return {
    tabIndex: 0,
    'aria-expanded': expanded,
    onClick: (event) => toggleFromClick(event, onToggle),
    onKeyDown: (event) => toggleFromKey(event, onToggle)
  }
}

export function PromptBubble({ text, ts, label, note }: { text: string; ts: number; label: string; note?: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => {
      if (!expanded) setClamped(element.scrollHeight > element.clientHeight + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [expanded, text])

  return (
    <section role="region" aria-label={label} tabIndex={0}
      className={cn('group relative ml-auto w-fit max-w-[min(82%,68ch)] rounded-ui-xl bg-overlay px-4 py-2.5', FOCUS)}>
      <div ref={ref} className={cn('whitespace-pre-wrap text-[14.5px] leading-[1.55] text-fg [overflow-wrap:anywhere]', !expanded && 'line-clamp-6')}>{text}</div>
      {(clamped || expanded) && <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}
        className="mt-1 rounded-ui-xs text-xs text-dim hover:text-fg focus-visible:outline focus-visible:outline-accent">
        {expanded ? 'Show less' : 'Show more'}
      </button>}
      <span className={cn('absolute bottom-3 right-full mr-3 flex gap-1.5 whitespace-nowrap text-xs text-faint max-[700px]:sr-only', REVEAL)}>{note}<Time ts={ts} /></span>
    </section>
  )
}

export function MessageRow({ event, task, cwd, live, fresh, expanded, copied, highlight, media, result, onToggle, onCopy }: {
  event: TaskEvent
  task: Task
  cwd: string
  live: boolean
  fresh: boolean
  expanded: boolean
  copied: boolean
  highlight: boolean
  media?: ReactNode
  result: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
}): JSX.Element {
  const collapsible = !live && (event.text.length > COLLAPSIBLE_CHARS || countLines(event.text) > COLLAPSED_MESSAGE_LINES)
  const collapsed = collapsible && !expanded
  return (
    <div role={result ? 'region' : undefined} aria-label={result ? 'Result' : undefined}
      data-event-id={event.id} data-output-category="message" data-jump-highlight={highlight ? '' : undefined}
      className={cn('group relative text-[15px] text-fg', highlight && HIGHLIGHT)} tabIndex={-1}>
      <div className={collapsed ? 'line-clamp-15' : undefined}>
        <MessageMarkdown text={event.text} cwd={cwd} live={live} fresh={fresh} />
      </div>
      {collapsed && <button type="button" aria-expanded="false" onClick={() => onToggle(event.id)}
        className="mt-1 rounded-ui-xs text-[13px] text-dim hover:text-fg focus-visible:outline focus-visible:outline-accent">Show more</button>}
      {media}
      {!live && <div className={cn('flex h-7 items-center gap-0.5 text-xs text-dim', result ? 'mt-2 -ml-1.5' : ['absolute right-0 top-full z-10 bg-canvas pl-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100', '[@media(hover:none)]:static [@media(hover:none)]:justify-end [@media(hover:none)]:opacity-100'].join(' '))}>
        <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
        {event.sequence !== undefined && <ConversationBranch task={task} sequence={event.sequence} />}
        {collapsible && !collapsed && <button type="button" aria-expanded="true" onClick={() => onToggle(event.id)}
          className="rounded-ui-sm px-2 py-1 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent">Show less</button>}
        <Time ts={event.ts} className="px-1.5" />
      </div>}
    </div>
  )
}

export const HIGHLIGHT = 'rounded-ui-md bg-hover shadow-[0_0_0_6px_var(--color-hover)]'

function ClampedText({ text, lines, expanded, className, onTruncated }: {
  text: string
  lines: number
  expanded: boolean
  className?: string
  onTruncated?: (truncated: boolean) => void
}): JSX.Element {
  const textRef = useRef<HTMLDivElement>(null)
  const [complete, setComplete] = useState(false)
  const shown = useMemo(() => {
    if (expanded && complete) return text
    return expanded ? headLines(text, EXPANDED_LINES, EXPANDED_CHARS) : headLines(text, lines + 1, lines * PREVIEW_CHARS_PER_LINE)
  }, [complete, expanded, text, lines])
  const shortened = shown.length < text.length
  const remainingLines = useMemo(() => expanded && shortened ? countLines(text) - countLines(shown) : 0, [expanded, shortened, shown, text])
  useLayoutEffect(() => {
    const element = textRef.current
    if (!element || !onTruncated) return
    let clamped = shortened
    if (!clamped && expanded) {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight)
      clamped = Number.isFinite(lineHeight) && element.scrollHeight > lineHeight * lines + 1
    } else if (!clamped) {
      clamped = element.scrollHeight > element.clientHeight + 1
    }
    onTruncated(clamped)
  }, [expanded, shown, shortened, lines, onTruncated])
  return <>
    <div ref={textRef} className={cn('whitespace-pre-wrap break-words [overflow-wrap:anywhere]', !expanded && LINE_CLAMP[lines], className)}>{shown || ' '}</div>
    {expanded && shortened && <button type="button"
      onClick={(event) => {
        event.stopPropagation()
        setComplete(true)
      }}
      className="mt-0.5 block font-sans text-xs text-dim hover:text-fg">
      … {remainingLines > 0 ? `${remainingLines} more line${remainingLines === 1 ? '' : 's'}` : 'more'} · show all
    </button>}
  </>
}

function EditDiff({ edits, cwd, onOpenChanges }: { edits: TaskEventEdit[]; cwd: string; onOpenChanges?: () => void }): JSX.Element {
  const [complete, setComplete] = useState<ReadonlySet<string>>(new Set())
  return (
    <div data-no-toggle className={cn(PANEL, 'cursor-default')}>
      {edits.map((edit) => {
        const lines = taskEventEditLines(edit)
        const shown = complete.has(edit.path) ? lines : lines.slice(0, EDIT_PREVIEW_LINES)
        const hiddenChanges = lines.slice(shown.length).filter((line) => line.kind !== 'hunk').length
        const omitted = edit.omitted ?? 0
        return <div key={edit.path} aria-label={`Changes in ${relativePath(edit.path, cwd)}`} role="group" className={cn('py-1.5', (hiddenChanges > 0 || omitted > 0) && 'pb-0')}>
          {edits.length > 1 && <div className="flex h-6 min-w-0 items-center gap-2.5 px-3.5 text-dim">
            <span className="min-w-0 truncate">{relativePath(edit.path, cwd)}</span>
            <EditCounts edits={[edit]} />
          </div>}
          {shown.map((line, index) => line.kind === 'hunk'
            ? index > 0 && <div key={index} aria-hidden="true" className="px-3.5 text-faint">⋯</div>
            : <div key={index} className={cn('grid grid-cols-[28px_minmax(0,1fr)] whitespace-pre pr-3.5',
              line.kind === 'add' ? 'bg-ok/9 text-fg' : line.kind === 'delete' ? 'bg-danger/9 text-soft' : 'text-dim')}>
              <span aria-hidden="true" className={cn('select-none text-center', line.kind === 'add' ? 'text-ok-text' : line.kind === 'delete' ? 'text-danger-text' : '')}>
                {line.kind === 'add' ? '+' : line.kind === 'delete' ? '−' : ' '}
              </span>
              <span className="sr-only">{line.kind === 'add' ? 'Added: ' : line.kind === 'delete' ? 'Removed: ' : ''}</span>
              <code className="overflow-hidden text-ellipsis font-[inherit]" title={line.text}>{line.text || ' '}</code>
            </div>)}
          {hiddenChanges > 0 && <button type="button" onClick={() => setComplete((current) => new Set(current).add(edit.path))} className={cn(PANEL_TOGGLE, 'mt-1')}>
            Show {hiddenChanges} more line{hiddenChanges === 1 ? '' : 's'}
          </button>}
          {hiddenChanges === 0 && omitted > 0 && <div className="mt-1 flex h-7 items-center gap-3 px-3.5 font-sans text-xs text-dim">
            <span>… {omitted} more lines</span>
            {onOpenChanges && <button type="button" className="text-soft underline decoration-faint underline-offset-2 hover:text-fg" onClick={onOpenChanges}>open in Diff ↗</button>}
          </div>}
        </div>
      })}
    </div>
  )
}

function ToolOutput({ result, input, copied, onCopy }: {
  result: TaskEvent
  input?: string
  copied: boolean
  onCopy: (id: string, text: string) => void
}): JSX.Element {
  const [more, setMore] = useState(false)
  const failed = result.category === 'error'
  const extra = useMemo(() => countLines(result.text), [result.text]) - OUTPUT_PREVIEW_LINES
  return (
    <div data-event-id={result.id} data-output-category={result.category} data-no-toggle role="group" aria-label={failed ? 'Error output' : 'Tool output'}
      className={cn('group/result relative cursor-default py-2', PANEL, (extra > 0 || more) && 'pb-0')}>
      {input && <div className={cn('whitespace-pre-wrap break-words px-3.5 text-dim [overflow-wrap:anywhere]', result.text && 'mb-1.5')}>{input}</div>}
      {result.text && <div className="px-3.5 pr-10">
        <ClampedText text={result.text} lines={OUTPUT_PREVIEW_LINES} expanded={more} className={failed ? 'text-danger-text' : 'text-soft'} />
      </div>}
      {(extra > 0 || more) && <button type="button" aria-expanded={more} className={cn(PANEL_TOGGLE, 'mt-1')} onClick={() => setMore((value) => !value)}>
        {more ? 'Show less' : `Show ${extra} more line${extra === 1 ? '' : 's'}`}
      </button>}
      <CopyButton copied={copied} onCopy={() => onCopy(result.id, result.text)} className="absolute right-1.5 top-1.5 bg-raised opacity-0 group-hover/result:opacity-100" />
    </div>
  )
}

function EditCounts({ edits }: { edits: TaskEventEdit[] }): JSX.Element {
  const additions = edits.reduce((sum, edit) => sum + edit.additions, 0)
  const deletions = edits.reduce((sum, edit) => sum + edit.deletions, 0)
  return <>
    {additions > 0 && <span className="text-ok-text">+{additions}</span>}
    {deletions > 0 && <span className="text-danger-text">−{deletions}</span>}
  </>
}

function describeTool(use: TaskEvent, cwd: string): { kind: StepKind; verb: string; subject: string; detail?: string; mono: boolean; input?: string } {
  const [first, ...rest] = use.text.split('\n')
  const name = first.trim()
  const description = rest.join('\n')
  const target = relativePath(firstLine(description), cwd)
  const kind = toolKind(name, isMcpTool(use), !!use.edits?.length)
  const verb = KIND_LABEL[kind]
  const intent = use.title
  const long = description.includes('\n') || description.length > 120 ? description : undefined
  if (kind === 'edit' || kind === 'read') {
    const paths = use.edits?.length ? use.edits.map((edit) => relativePath(edit.path, cwd))
      : description.split('\n').map((line) => relativePath(line.trim(), cwd)).filter(Boolean).slice(0, kind === 'read' ? undefined : 1)
    const only = paths.length === 1 ? splitPath(paths[0]) : undefined
    const files = only ? [only.name, only.folder].filter(Boolean).join('  ') : paths.map((path) => splitPath(path).name).join(', ')
    if (intent) return { kind, verb, subject: intent, detail: files, mono: false }
    if (only) return { kind, verb, subject: only.name, detail: only.folder, mono: false }
    return { kind, verb, subject: paths.length ? `${paths.length} files` : name, detail: files, mono: false }
  }
  if (kind === 'shell') return { kind, verb, subject: intent ?? (target || name), detail: intent && target, mono: !intent, input: description.trim() ? `$ ${description}` : undefined }
  if (kind === 'search') return { kind, verb, subject: intent ?? (target || name), detail: intent && target, mono: false, input: long }
  const { server, tool } = toolName(name)
  return { kind: server ? 'mcp' : kind, verb: server ?? verb, subject: intent ?? tool, detail: intent ? [tool, target].filter(Boolean).join(' ') : target, mono: !intent && !server, input: long }
}

export const ToolRow = memo(function ToolRow({ use, result, permission, cwd, running, active, onOpenChanges, open, resultOpen, resultHidden, useCopied, resultCopied, animate, highlight, up, down, onToggle, onCopy, media, mediaAnimate, onOpenMedia }: ChainLinks & {
  use: TaskEvent
  result?: TaskEvent
  permission?: Permission
  cwd: string
  running: boolean
  active: boolean
  onOpenChanges?: () => void
  open: boolean
  resultOpen: boolean
  resultHidden: boolean
  useCopied: boolean
  resultCopied: boolean
  animate: boolean
  highlight: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
  media?: MediaGroup
  mediaAnimate: boolean
  onOpenMedia: (key: string) => void
}): JSX.Element {
  const edits = use.edits?.length ? use.edits : undefined
  const { kind, verb, subject, detail, mono, input } = useMemo(() => describeTool(use, cwd), [use, cwd])
  const failed = result?.category === 'error'
  const working = running && !failed && !result?.text && !result?.media?.length
  const lineCount = useMemo(() => countLines(result?.text ?? ''), [result?.text])
  const duration = result ? result.ts - use.ts : 0
  const tail = active && kind === 'shell' && !failed && !resultHidden && result?.text ? tailLines(result.text, LIVE_TAIL_LINES) : null
  const toggleId = edits || !result ? use.id : result.id
  const expandable = !!(edits || result || input)
  const outputOpen = !resultHidden && (edits ? failed && resultOpen : resultOpen) && !!(result?.text || input)
  return (
    <div data-output-category={isMcpTool(use) ? 'mcp_tool' : 'tool_use'} data-event-id={use.id} data-jump-highlight={highlight ? '' : undefined} data-fresh={animate ? '' : undefined}
      {...toggleProps(expandable, open, () => onToggle(toggleId))}
      className={cn(ROW, FOCUS, expandable && 'cursor-pointer', highlight && HIGHLIGHT)}>
      <ChainNode kind={kind} state={failed ? 'failed' : working ? 'running' : 'done'} up={up} down={down} />
      <div className={LINE}>
        <span className={cn('shrink-0', working ? 'transcript-shimmer' : 'text-dim')}>{verb}</span>
        <span title={subject} className={cn('min-w-0 truncate text-soft group-hover:text-fg', mono && 'font-mono text-[12.5px]')}>{subject}</span>
        {detail && <span title={detail} className={cn('min-w-0 shrink-[999] truncate text-xs text-faint', kind !== 'read' && kind !== 'edit' && 'font-mono')}>{detail}</span>}
        <span className={META}>
          {edits && <EditCounts edits={edits} />}
          {failed && <span className="text-danger-text">failed</span>}
          {working && <span className="sr-only">running</span>}
          {!failed && !edits && lineCount > 1 && <span>{lineCount} {kind === 'search' ? 'results' : 'lines'}</span>}
          {duration >= 1000 && <span>{formatDuration(duration)}</span>}
          {permission && <span className={permission === 'allowed' ? undefined : 'text-danger-text'}>{permission === 'allowed' ? 'allowed' : 'denied'}</span>}
        </span>
        {expandable && <Chevron open={open} className={open ? undefined : REVEAL} />}
        <span className={cn('ml-auto flex shrink-0 items-center gap-1', REVEAL)}>
          <Time ts={use.ts} className="max-[700px]:hidden" />
          <CopyButton copied={useCopied} onCopy={() => onCopy(use.id, use.text)} />
        </span>
      </div>
      {tail && tail.lines.length > 0 && <Fold open={!resultOpen}>
        <div aria-label="Latest output" className="mb-1 whitespace-pre-wrap break-words font-mono text-xs leading-5 text-faint [overflow-wrap:anywhere]">{tail.lines.join('\n')}</div>
      </Fold>}
      {edits && <Fold open={open}><EditDiff edits={edits} cwd={cwd} onOpenChanges={onOpenChanges} /></Fold>}
      {result && <Fold open={outputOpen} keep><ToolOutput result={result} input={edits ? undefined : input} copied={resultCopied} onCopy={onCopy} /></Fold>}
      {!result && input && <Fold open={open}><div data-no-toggle className={cn(PANEL, 'cursor-default whitespace-pre-wrap break-words px-3.5 py-2 text-dim [overflow-wrap:anywhere]')}>{input}</div></Fold>}
      {media && !resultHidden && <div data-no-toggle className="cursor-default">
        <MediaGroupView group={media} animate={mediaAnimate} onOpen={onOpenMedia} className="mb-1 mt-1.5" />
      </div>}
    </div>
  )
})

export const ThinkingRow = memo(function ThinkingRow({ event, label, active, fresh, expanded, cwd, copied, animate, highlight, up, down, onToggle, onCopy }: ChainLinks & {
  event: TaskEvent
  label: string
  active: boolean
  fresh: boolean
  expanded: boolean
  cwd: string
  copied: boolean
  animate: boolean
  highlight: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
}): JSX.Element {
  return (
    <div data-output-category="thinking" data-event-id={event.id} data-jump-highlight={highlight ? '' : undefined} data-fresh={animate ? '' : undefined}
      {...toggleProps(true, expanded, () => onToggle(event.id))}
      className={cn(ROW, FOCUS, 'cursor-pointer', highlight && HIGHLIGHT)}>
      <ChainNode kind="think" state={active ? 'running' : 'done'} up={up} down={down} />
      <div className={LINE}>
        <span className={active ? 'transcript-shimmer' : 'text-dim group-hover:text-fg'}>{label}</span>
        {!expanded && <span className="min-w-0 truncate text-faint">{thoughtLine(event)}</span>}
        <Chevron open={expanded} className={expanded ? undefined : REVEAL} />
        <span className={cn('ml-auto flex shrink-0 items-center gap-1', REVEAL)}>
          <Time ts={event.ts} className="max-[700px]:hidden" />
          <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
        </span>
      </div>
      <Fold open={expanded}><div className="pb-1.5 text-[13.5px] text-dim"><MessageMarkdown text={event.text} cwd={cwd} live={active} fresh={fresh} /></div></Fold>
    </div>
  )
})

export const NoticeRow = memo(function NoticeRow({ event, expanded, copied, animate, highlight, up, down, onToggle, onCopy }: ChainLinks & {
  event: TaskEvent
  expanded: boolean
  copied: boolean
  animate: boolean
  highlight: boolean
  onToggle: (id: string) => void
  onCopy: (id: string, text: string) => void
}): JSX.Element {
  const kind = rowStepKind({ kind: 'event', event })
  const [truncated, setTruncated] = useState(false)
  const result = kind === 'result' || event.id.startsWith('tool-result:')
  const lines = result ? 1 : NOTICE_LINES
  const error = event.category === 'error'
  const mono = result || kind === 'shell'
  if (isCompaction(event)) {
    return <div data-output-category={event.category} data-event-id={event.id} data-jump-highlight={highlight ? '' : undefined} title={event.text}
      className={cn('my-2.5 flex items-center gap-3 text-xs text-dim before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line', animate && 'transcript-enter', highlight && HIGHLIGHT)}>{event.text.split('.', 1)[0]}</div>
  }
  return (
    <div data-output-category={event.category} data-event-id={event.id} data-jump-highlight={highlight ? '' : undefined} data-fresh={animate ? '' : undefined}
      {...toggleProps(truncated, expanded, () => onToggle(event.id))}
      className={cn(ROW, FOCUS, 'flex min-w-0 items-start gap-2', truncated && 'cursor-pointer', highlight && HIGHLIGHT)}>
      <ChainNode kind={kind} state={error ? 'failed' : 'done'} up={up} down={down} />
      {mono && <span className="shrink-0 leading-7 text-dim">{KIND_LABEL[kind]}</span>}
      <div className="min-w-0 flex-1 py-1">
        <ClampedText text={event.text} lines={lines} expanded={expanded} onTruncated={setTruncated}
          className={cn('leading-5', mono && 'font-mono text-[12.5px]', error || kind === 'note' || mono ? 'text-soft' : 'text-dim')} />
      </div>
      <span className={cn('flex h-7 shrink-0 items-center gap-1', REVEAL)}>
        <Time ts={event.ts} className="max-[700px]:hidden" />
        <CopyButton copied={copied} onCopy={() => onCopy(event.id, event.text)} />
      </span>
    </div>
  )
})

function thoughtLine(event: TaskEvent): string {
  return (/\S.*/.exec(event.text)?.[0] ?? '').replace(/[*`#]+/g, '').trim()
}

export function stepName(row: Row, cwd: string): string {
  const head = rowHead(row)
  const failed = isFailedRow(row) ? ' · failed' : ''
  if (head.category !== 'tool_use') return `${KIND_LABEL[rowStepKind(row)]} · ${thoughtLine(head)}`
  const { verb, subject } = describeTool(head, cwd)
  return `${verb} · ${subject}${failed}`
}

const GROUP_SUBJECTS = 4

export function FoldRow({ fold, cwd, running, up, down, onToggle }: ChainLinks & {
  fold: Extract<StreamItem, { type: 'fold' }>
  cwd: string
  running: boolean
  onToggle: (key: string) => void
}): JSX.Element {
  const { rows, kind } = fold
  const last = rows[rows.length - 1]
  const duration = (last.kind === 'tool' ? last.result : last.event).ts - rowHead(rows[0]).ts
  const working = running && last.kind === 'event'
  const shown = kind === 'think' ? rows.slice(0, 1).map((row) => thoughtLine(rowHead(row))) : kind ? rows.slice(0, GROUP_SUBJECTS).map((row) => describeTool(rowHead(row), cwd).subject) : []
  const lines = kind === 'think' ? 0 : rows.reduce((sum, row) => sum + (row.kind === 'tool' ? countLines(row.result.text) : 0), 0)
  return (
    <button type="button" aria-expanded={fold.open} data-event-id={fold.open ? undefined : rowId(rows[0])}
      onClick={() => onToggle(fold.key)} className={cn(ROW, FOCUS, LINE, 'w-full text-left')}>
      <ChainNode kind={kind} state={working ? 'running' : 'done'} up={up} down={down} />
      {kind ? <>
        <span className={cn('shrink-0', working ? 'transcript-shimmer' : 'text-dim')}>{KIND_LABEL[kind]}</span>
        <span className={cn('min-w-0 truncate', kind === 'think' ? 'text-faint' : 'text-soft group-hover:text-fg')}>{shown.join(', ')}</span>
        {rows.length > shown.length && <span className="shrink-0 tabular-nums text-dim">+{rows.length - shown.length}</span>}
        {lines > 1 && <span className={META}>{lines} {kind === 'search' ? 'results' : 'lines'}</span>}
      </> : <>
        <span className="shrink-0 tabular-nums text-soft group-hover:text-fg">{rows.length} earlier steps</span>
        <span className="min-w-0 truncate text-xs text-faint">{fold.label}</span>
      </>}
      {duration >= 1000 && <span className={META}>{formatDuration(duration)}</span>}
      <Chevron open={fold.open} />
    </button>
  )
}
