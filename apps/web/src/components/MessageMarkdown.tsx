import { createContext, memo, useContext, useEffect, useRef, useState, type JSX, type MouseEvent, type ReactNode } from 'react'
import { Icon } from '../icons'
import './transcript/transcript.css'
import { CodeBlock } from './transcript/CodeBlock'
import { advanceMarkdown, closeOpenInline, emptyMarkdownStream, type Block } from './transcript/markdown-blocks'
import { useInkFade, useStreamedText } from './transcript/use-streamed-text'
import { cn } from '../ui'
import { parseFileLink, type ParsedFileLink } from './file-links'
import { localhostLink, openPortOnThisComputer } from '../state/ports'
import { useStore } from '../state/store'
import { showToast } from '../state/toasts'

const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__(?!\w)|~~(?=\S)([\s\S]*?\S)~~|\*(?=[^\s*])([\s\S]*?[^\s*])\*|(?<!\w)_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)|(!?)\[([^\]\n]+)\]\(\s*(?:<([^>\n]+)>|([^)\s>]+))(?:\s+"[^"]*")?\s*\)|<?((?:https?:\/\/|file:\/\/)[^\s<>]*[^\s<>.,;:!?"')\]])>?|\\([\\`*_{}[\]()#+\-.!|~>])/g

function isLocalPath(url: string): boolean {
  return !url.startsWith('#') && !url.startsWith('//') && (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^([A-Za-z]:[\\/]|file:\/\/)/i.test(url))
}

function safeHref(url: string): string | null {
  return /^(https?:|mailto:)/i.test(url) ? url : null
}

export const ChatBrowser = createContext<{ taskId: string; show: () => void } | null>(null)

function ChatLink({ href, children }: { href: string; children: ReactNode }): JSX.Element {
  const browser = useContext(ChatBrowser)
  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.defaultPrevented || !/^https?:/i.test(href)) return
    const { navigate, openExternal } = window.anvil.browser
    const taskId = browser?.taskId
    const internal = browser && navigate && useStore.getState().settings?.chatLinkBrowser !== 'system'
    const local = localhostLink(href)
    const forward = local && window.anvil.ports.remote(taskId)
    if (!internal && !forward && !openExternal) return
    event.preventDefault()
    const visit = async (): Promise<void> => {
      if (internal) {
        browser.show()
        await navigate({ taskId: browser.taskId, action: 'open', url: href })
      } else if (forward) {
        await openPortOnThisComputer(local.port, { taskId, path: local.path })
      } else {
        await openExternal?.(href)
      }
    }
    void visit().catch((error: unknown) => {
      showToast({
        id: 'chat-link',
        title: 'Could not open link',
        body: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(error)
      })
    })
  }
  return <a href={href} target="_blank" rel="noreferrer" onClick={open}
    className="md-link">{children}</a>
}

function FileBadge({ file }: { file: ParsedFileLink }): JSX.Element {
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = (): void => {
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    navigator.clipboard?.writeText(file.path).then(() => {
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }

  return (
    <button
      type="button"
      data-file-badge={file.path}
      title={copied ? `Copied ${file.path}` : `${file.path} · Click to copy path`}
      onClick={copy}
      className="mx-px inline-flex max-w-full select-text items-center gap-1 align-baseline rounded-ui-xs bg-overlay px-1.5 py-px font-mono text-[0.86em] leading-[1.35] text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
    >
      <Icon icon={copied ? 'check' : file.icon} size={12} className={cn('shrink-0', copied ? 'text-ok' : 'text-dim')} />
      <span className="inline-flex min-w-0 items-baseline">
        <span className="min-w-0 truncate">{file.name}</span>
        {file.lines && <span className="shrink-0 text-dim">{file.lines}</span>}
      </span>
    </button>
  )
}

function renderInline(text: string, keyPrefix = 'i', cwd?: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let last = 0
  let count = 0
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0
    if (start > last) nodes.push(text.slice(last, start))
    const key = `${keyPrefix}-${count++}`
    const [, ticks, code, strong, strongAlt, strike, em, emAlt, bang, label, angleUrl, bareUrl, autolink, escaped] = match
    if (ticks) nodes.push(<code key={key} className="md-inline-code">{code.replace(/^ (.+) $/, '$1')}</code>)
    else if (strong ?? strongAlt) nodes.push(<strong key={key} className="font-semibold text-fg">{renderInline(strong ?? strongAlt, key, cwd)}</strong>)
    else if (strike) nodes.push(<del key={key} className="text-dim">{renderInline(strike, key, cwd)}</del>)
    else if (em ?? emAlt) nodes.push(<em key={key} className="italic">{renderInline(em ?? emAlt, key, cwd)}</em>)
    else if (label) {
      const url = angleUrl ?? bareUrl
      const local = isLocalPath(url)
      if (bang && local) {
        last = start + match[0].length
        continue
      }
      const file = parseFileLink(local && !/^file:/i.test(url) ? `file://${url}` : url, label, cwd)
      if (file) nodes.push(<FileBadge key={key} file={file} />)
      else {
        const href = safeHref(url)
        nodes.push(href ? <ChatLink key={key} href={href}>{renderInline(label, key, cwd)}</ChatLink> : match[0])
      }
    } else if (autolink) {
      const file = parseFileLink(autolink, undefined, cwd)
      if (file) nodes.push(<FileBadge key={key} file={file} />)
      else {
        const href = safeHref(autolink)
        nodes.push(href ? <ChatLink key={key} href={href}>{autolink}</ChatLink> : match[0])
      }
    }
    else if (escaped) nodes.push(escaped)
    else nodes.push(match[0])
    last = start + match[0].length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes.flatMap((node, index) => typeof node === 'string' ? splitBreaks(node, `${keyPrefix}-t${index}`) : [node])
}

function splitBreaks(text: string, key: string): ReactNode[] {
  const parts = text.split('\n')
  return parts.flatMap((part, index) => index === 0 ? [part] : [<br key={`${key}-${index}`} />, part])
}

const ALIGN_CLASS = { left: 'text-left', center: 'text-center', right: 'text-right' }

const BlockView = memo(function BlockView({ block, cwd, live }: { block: Block; cwd?: string; live?: boolean }): JSX.Element {
  switch (block.kind) {
    case 'paragraph':
      return <p>{renderInline(block.text, 'p', cwd)}</p>
    case 'heading':
      return <div role="heading" aria-level={block.level} data-level={block.level}>{renderInline(block.text, 'h', cwd)}</div>
    case 'code':
      return <CodeBlock code={block.text} language={block.language} open={block.open && !!live} />
    case 'quote':
      return <blockquote><Blocks blocks={block.blocks} cwd={cwd} live={live} /></blockquote>
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul'
      return <Tag start={block.ordered && block.start !== 1 ? block.start : undefined}>
        {block.items.map((item, index) => <li key={index} data-task={item.checked === undefined ? undefined : ''}>
          {item.checked !== undefined && <input type="checkbox" checked={item.checked} disabled readOnly aria-label={item.checked ? 'Done' : 'To do'} />}
          <Blocks blocks={item.blocks} cwd={cwd} live={live && index === block.items.length - 1} />
        </li>)}
      </Tag>
    }
    case 'table':
      return <div className="md-table"><table>
        <thead>
          <tr>{block.header.map((cell, index) => <th key={index} className={ALIGN_CLASS[block.align[index] ?? 'left']}>{renderInline(cell, 'c', cwd)}</th>)}</tr>
        </thead>
        <tbody>
          {block.rows.map((row, rowIndex) => <tr key={rowIndex}>
            {block.header.map((_, index) => <td key={index} className={ALIGN_CLASS[block.align[index] ?? 'left']}>{renderInline(row[index] ?? '', 'c', cwd)}</td>)}
          </tr>)}
        </tbody>
      </table></div>
    case 'rule':
      return <hr />
  }
})

function Blocks({ blocks, cwd, live }: { blocks: Block[]; cwd?: string; live?: boolean }): JSX.Element {
  return <>{blocks.map((block, index) => <BlockView key={index} block={block} cwd={cwd} live={live && index === blocks.length - 1} />)}</>
}

const CHUNK_SIZE = 16

const BlockChunk = memo(Blocks, (previous, next) => previous.cwd === next.cwd && previous.live === next.live
  && previous.blocks.length === next.blocks.length && previous.blocks.every((block, index) => block === next.blocks[index]))

export const MessageMarkdown = memo(function MessageMarkdown({ text, cwd, live = false, fresh = false }: {
  text: string
  cwd?: string
  live?: boolean
  fresh?: boolean
}): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const stream = useRef(emptyMarkdownStream)
  const shown = useStreamedText(text, live, fresh)
  stream.current = advanceMarkdown(stream.current, shown)
  const { settled, tail } = stream.current
  useInkFade(root, shown.length, live)
  const blocks = [...settled, ...(live ? closeOpenInline(tail) : tail)]
  const chunks = Array.from({ length: Math.ceil(blocks.length / CHUNK_SIZE) }, (_, index) => blocks.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE))
  return <div ref={root} className="md" aria-busy={live || undefined}>
    {chunks.map((chunk, index) => <BlockChunk key={index} blocks={chunk} cwd={cwd} live={live && index === chunks.length - 1} />)}
  </div>
})
