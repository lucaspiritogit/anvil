export type ListItem = { checked?: boolean; blocks: Block[] }

export type Block =
  | { kind: 'paragraph'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; language: string; text: string; open: boolean }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'table'; header: string[]; align: Array<'left' | 'center' | 'right' | null>; rows: string[][] }
  | { kind: 'rule' }

const FENCE = /^ {0,3}(?:(`{3,})[ \t]*([^`\s]*)[^`]*|(~{3,})[ \t]*(\S*).*)$/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?/
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+)(.*)$/
const TASK = /^\[([ xX])\]\s+/
const INDENTED = /^\s{2,}\S/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const LOCAL_IMAGE_LINE = /^[ \t]*!\[[^\]\n]*\]\(\s*<?(?!(?:https?|mailto|data):)[^)\n]*\)[ \t]*$/i

function splitRow(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let index = 0; index < row.length; index++) {
    const char = row[index]
    if (char === '\\' && row[index + 1] === '|') {
      current += '|'
      index++
    } else if (char === '|') {
      cells.push(current.trim())
      current = ''
    } else current += char
  }
  cells.push(current.trim())
  return cells
}

function startsTable(line: string, next: string | undefined): boolean {
  return line.includes('|') && next !== undefined && next.includes('-') && TABLE_SEPARATOR.test(next)
}

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line) || startsTable(line, next)
}

function dedent(line: string, columns: number): string {
  let index = 0
  for (let column = 0; column < columns && index < line.length; index++) {
    if (line[index] === ' ') column++
    else if (line[index] === '\t') column += 4
    else break
  }
  return line.slice(index)
}

function indentOf(line: string): number {
  let column = 0
  for (const char of line) {
    if (char === ' ') column++
    else if (char === '\t') column += 4
    else break
  }
  return column
}

function listItem(first: string, rest: string[], content: number): ListItem {
  const nested = rest.find((line) => INDENTED.test(line))
  const indent = nested === undefined ? content : Math.min(content, indentOf(nested))
  const task = TASK.exec(first)
  const lines = [task ? first.slice(task[0].length) : first, ...rest.map((line) => dedent(line, indent))]
  const blocks = parseLines(lines)
  return task ? { checked: task[1] !== ' ', blocks } : { blocks }
}

function parseBlock(lines: string[], from: number): { block: Block; end: number } {
  const line = lines[from]
  let index = from + 1

  const fence = FENCE.exec(line)
  if (fence) {
    const marker = fence[1] ?? fence[3]
    const indent = indentOf(line)
    const body: string[] = []
    const closes = (candidate: string): boolean => {
      const text = candidate.trim()
      return text.length >= marker.length && text === marker[0].repeat(text.length)
    }
    while (index < lines.length && !closes(lines[index])) body.push(dedent(lines[index++], indent))
    return { block: { kind: 'code', language: fence[2] ?? fence[4], text: body.join('\n'), open: index >= lines.length }, end: index + 1 }
  }

  const heading = HEADING.exec(line)
  if (heading) return { block: { kind: 'heading', level: heading[1].length, text: heading[2] }, end: index }
  if (RULE.test(line)) return { block: { kind: 'rule' }, end: index }

  if (QUOTE.test(line)) {
    const body = [line.replace(QUOTE, '')]
    while (index < lines.length && QUOTE.test(lines[index])) body.push(lines[index++].replace(QUOTE, ''))
    return { block: { kind: 'quote', blocks: parseLines(body) }, end: index }
  }

  if (startsTable(line, lines[index])) {
    const header = splitRow(line)
    const align = splitRow(lines[index]).map((cell) => {
      const left = cell.startsWith(':')
      const right = cell.endsWith(':')
      return left && right ? 'center' : right ? 'right' : left ? 'left' : null
    })
    const rows: string[][] = []
    index++
    while (index < lines.length && lines[index].trim() && lines[index].includes('|')) rows.push(splitRow(lines[index++]))
    return { block: { kind: 'table', header, align, rows }, end: index }
  }

  const item = LIST_ITEM.exec(line)
  if (item) {
    const ordered = /\d/.test(item[2])
    const baseIndent = item[1].length
    const sibling = (candidate: string): RegExpExecArray | null => {
      const match = LIST_ITEM.exec(candidate)
      return match && match[1].length <= baseIndent + 1 && /\d/.test(match[2]) === ordered && !RULE.test(candidate) ? match : null
    }
    const items: ListItem[] = []
    let head = item
    let body: string[] = []
    const finish = (): void => { items.push(listItem(head[4], body, head[1].length + head[2].length + Math.min(4, indentOf(head[3])))) }
    while (index < lines.length) {
      const current = lines[index]
      const next = sibling(current)
      if (next) {
        finish()
        head = next
        body = []
      } else if (!current.trim()) {
        const following = lines[index + 1]
        if (following === undefined || !(INDENTED.test(following) || sibling(following))) break
        body.push('')
      } else if (INDENTED.test(current) || !startsBlock(current, lines[index + 1])) body.push(current)
      else break
      index++
    }
    finish()
    return { block: { kind: 'list', ordered, start: ordered ? Number.parseInt(item[2], 10) : 1, items }, end: index }
  }

  const body = [line]
  while (index < lines.length && lines[index].trim() && !startsBlock(lines[index], lines[index + 1])) body.push(lines[index++])
  return { block: { kind: 'paragraph', text: body.join('\n') }, end: index }
}

function parseLines(lines: string[]): Block[] {
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    if (!lines[index].trim()) {
      index++
      continue
    }
    const { block, end } = parseBlock(lines, index)
    blocks.push(block)
    index = end
  }
  return blocks
}

function sourceLines(source: string): string[] {
  return source.split('\n').map((line) => LOCAL_IMAGE_LINE.test(line) ? '' : line)
}

const normalize = (source: string): string => source.includes('\r') ? source.replace(/\r\n?/g, '\n') : source

export function parseBlocks(source: string): Block[] {
  return parseLines(sourceLines(normalize(source)))
}

export interface MarkdownStream {
  source: string
  offset: number
  settled: Block[]
  tail: Block[]
}

export const emptyMarkdownStream: MarkdownStream = { source: '', offset: 0, settled: [], tail: [] }

const LOOKAHEAD = 2

export function advanceMarkdown(previous: MarkdownStream, text: string): MarkdownStream {
  const source = normalize(text)
  if (source === previous.source) return previous
  const base = source.startsWith(previous.source) ? previous : emptyMarkdownStream
  const raw = source.slice(base.offset).split('\n')
  const lines = raw.map((line) => LOCAL_IMAGE_LINE.test(line) ? '' : line)
  const complete = lines.length - 1
  const added: Block[] = []
  const tail: Block[] = []
  let settledLines = 0
  let index = 0
  while (index < lines.length) {
    if (!lines[index].trim()) {
      index++
      continue
    }
    const { block, end } = parseBlock(lines, index)
    if (end + LOOKAHEAD <= complete) {
      added.push(block)
      settledLines = end
    } else tail.push(block)
    index = end
  }
  let offset = base.offset
  for (let line = 0; line < settledLines; line++) offset += raw[line].length + 1
  return { source, offset, settled: added.length ? [...base.settled, ...added] : base.settled, tail }
}

function closeInline(text: string): string {
  let closed = text.replace(/!?\[([^\]\n]*)(?:\](?:\([^)\n]*)?)?$/, '$1').replace(/[*_~`]+$/, '')
  const plain = closed.replace(/(`+)[\s\S]*?[^`]\1(?!`)/g, '')
  const tick = /`+/.exec(plain)
  if (tick) return closed + tick[0]
  if ((plain.match(/~~/g)?.length ?? 0) % 2) closed += '~~'
  const strong = (plain.match(/\*\*/g)?.length ?? 0) % 2 === 1
  if (/(?:^|[\s(])\*(?=[^\s*])[^*]*$/.test(plain)) closed += '*'
  return strong ? closed + '**' : closed
}

export function closeOpenInline(blocks: Block[]): Block[] {
  const last = blocks.at(-1)
  if (!last) return blocks
  let closed: Block
  if (last.kind === 'paragraph' || last.kind === 'heading') closed = { ...last, text: closeInline(last.text) }
  else if (last.kind === 'quote') closed = { ...last, blocks: closeOpenInline(last.blocks) }
  else if (last.kind === 'list') {
    const item = last.items[last.items.length - 1]
    closed = { ...last, items: [...last.items.slice(0, -1), { ...item, blocks: closeOpenInline(item.blocks) }] }
  } else return blocks
  return [...blocks.slice(0, -1), closed]
}
