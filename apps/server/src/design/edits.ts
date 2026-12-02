import { createHash } from 'node:crypto'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { DESIGN_EDIT_ATTRIBUTES, DESIGN_STAMP_ATTRIBUTE, type DesignEditAttribute, type DesignElementEdit } from '@anvil/protocol/design'

const INSTANCE = 'anvil-use'
const UNSTAMPED = new Set(['html', 'head', 'meta', 'title', 'link', 'base', 'script', 'style', 'template', 'noscript'])
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const CHILDLESS = new Set([...VOID, 'svg', 'math', 'textarea', 'select', 'iframe', 'script', 'style', 'template'])
const FIXED = new Set(['html', 'head', 'body'])
const PROPERTY = /^(?:--[A-Za-z0-9_-]{1,62}|-?[a-z][a-z0-9-]{0,62})$/
const BLOCKED_PROPERTIES = new Set(['behavior', '-moz-binding'])
const MAX_TEXT = 20_000
const MAX_STYLE_VALUE = 500
const MAX_ATTRIBUTE_VALUE = 2_000
export const MAX_ELEMENT_EDITS = 100
export const STALE_FRAME = 'Frame changed since it was loaded. Reload the frame and retry.'
const MISSING_ELEMENT = 'Element not found in the frame. Reload the frame and retry.'

interface Span {
  start: number
  end: number
}

interface SourceText extends Span {
  kind: 'text' | 'other'
}

interface SourceElement extends Span {
  kind: 'element'
  tag: string
  nameEnd: number
  openEnd: number
  closeStart: number | null
  attributes: Map<string, Span & { value: string }>
  parent: SourceElement | null
  children: SourceNode[]
  instance: boolean
  stamped: boolean
}

type SourceNode = SourceText | SourceElement

function readSource(source: string): SourceElement[] {
  const elements: SourceElement[] = []
  const visit = (nodes: DefaultTreeAdapterTypes.ChildNode[], parent: SourceElement | null, siblings: SourceNode[], foreign: boolean): void => {
    for (const node of nodes) {
      const location = node.sourceCodeLocation
      if (node.nodeName === '#text' || node.nodeName === '#comment') {
        if (location) siblings.push({ kind: node.nodeName === '#text' ? 'text' : 'other', start: location.startOffset, end: location.endOffset })
        continue
      }
      if (!('tagName' in node)) continue
      const content = 'content' in node ? node.content.childNodes : node.childNodes
      const open = node.sourceCodeLocation?.startTag
      if (!node.sourceCodeLocation || !open) {
        visit(content, parent, siblings, foreign)
        continue
      }
      const tag = node.tagName.toLowerCase()
      const nameEnd = open.startOffset + 1 + tag.length
      const named = source.slice(open.startOffset + 1, nameEnd).toLowerCase() === tag
      const selfClosed = tag === INSTANCE && source[open.endOffset - 2] === '/'
      const attributes = new Map<string, Span & { value: string }>()
      for (const { name, value } of node.attrs) {
        const span = node.sourceCodeLocation.attrs?.[name]
        if (span && !attributes.has(name)) attributes.set(name, { start: span.startOffset, end: span.endOffset, value })
      }
      const element: SourceElement = {
        kind: 'element', tag, nameEnd, attributes, parent, children: [],
        start: open.startOffset, openEnd: open.endOffset,
        end: selfClosed ? open.endOffset : Math.max(node.sourceCodeLocation.endOffset, open.endOffset),
        closeStart: selfClosed ? null : node.sourceCodeLocation.endTag?.startOffset ?? null,
        instance: tag === INSTANCE,
        stamped: named && !foreign && !UNSTAMPED.has(tag)
      }
      siblings.push(element)
      elements.push(element)
      if (selfClosed) visit(content, parent, siblings, foreign)
      else visit(content, element, element.children, foreign || tag === 'svg' || tag === 'math')
    }
  }
  visit(parse(source, { sourceCodeLocationInfo: true }).childNodes, null, [], false)
  return elements.sort((a, b) => a.start - b.start)
}

export const frameRevision = (source: string): string => createHash('sha256').update(source).digest('hex').slice(0, 16)

export function stampSource(source: string): string {
  if (!source.trim()) return source
  let result = ''
  let cursor = 0
  for (const element of readSource(source)) {
    if (!element.stamped || element.nameEnd < cursor) continue
    result += `${source.slice(cursor, element.nameEnd)} ${DESIGN_STAMP_ATTRIBUTE}="${element.start}"`
    cursor = element.nameEnd
  }
  return result + source.slice(cursor)
}

type Remap = (offset: number) => number | null

interface Applied {
  source: string
  remap: Remap
  result: number | null
}

const splice = (source: string, start: number, end: number, text: string, result: number | null): Applied => ({
  source: source.slice(0, start) + text + source.slice(end),
  remap: (offset) => offset < start ? offset : offset >= end ? offset + text.length - (end - start) : null,
  result
})

const escapeText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttribute = (value: string, quote: string): string =>
  value.replace(/&/g, '&amp;').replace(quote === '"' ? /"/g : /'/g, quote === '"' ? '&quot;' : '&#39;')
const describe = (element: SourceElement): string => `<${element.tag}>`
const insideInstance = (element: SourceElement | null): boolean => {
  for (let current = element; current; current = current.parent) if (current.instance) return true
  return false
}

function indentBefore(source: string, offset: number): string | null {
  let start = offset
  while (start > 0 && (source[start - 1] === ' ' || source[start - 1] === '\t')) start--
  return start === 0 || source[start - 1] === '\n' ? source.slice(start, offset) : null
}

function ownLines(source: string, element: Span): Span {
  const indent = indentBefore(source, element.start)
  let end = element.end
  while (end < source.length && (source[end] === ' ' || source[end] === '\t' || source[end] === '\r')) end++
  if (indent === null || (end < source.length && source[end] !== '\n')) return { start: element.start, end: element.end }
  return { start: element.start - indent.length, end: Math.min(source.length, end + 1) }
}

function ownIndent(source: string, element: Span): string | null {
  const lines = ownLines(source, element)
  return lines.start === element.start && lines.end === element.end ? null : source.slice(lines.start, element.start)
}

function writeAttribute(source: string, element: SourceElement, name: string, value: string | null): Applied {
  const existing = element.attributes.get(name)
  if (value === null) {
    if (!existing) return { source, remap: (offset) => offset, result: element.start }
    let start = existing.start
    while (start > element.nameEnd && /\s/.test(source[start - 1])) start--
    return splice(source, start, existing.end, '', element.start)
  }
  if (!existing) {
    const at = Math.max(element.nameEnd, ...[...element.attributes.values()].map((attribute) => attribute.end))
    return splice(source, at, at, ` ${name}="${escapeAttribute(value, '"')}"`, element.start)
  }
  const raw = source.slice(existing.start, existing.end)
  const head = /^[^\s=]+\s*=\s*/.exec(raw)
  if (!head) return splice(source, existing.start, existing.end, `${/^[^\s=]+/.exec(raw)?.[0] ?? name}="${escapeAttribute(value, '"')}"`, element.start)
  const quote = raw[head[0].length]
  if ((quote === '"' || quote === '\'') && raw.endsWith(quote) && raw.length > head[0].length + 1) {
    return splice(source, existing.start + head[0].length + 1, existing.end - 1, escapeAttribute(value, quote), element.start)
  }
  return splice(source, existing.start + head[0].length, existing.end, `"${escapeAttribute(value, '"')}"`, element.start)
}

function splitDeclarations(style: string): string[] {
  const segments: string[] = []
  let quote = ''
  let depth = 0
  let start = 0
  for (let index = 0; index < style.length; index++) {
    const char = style[index]
    if (char === '\\') index++
    else if (quote) quote = char === quote ? '' : quote
    else if (char === '"' || char === '\'') quote = char
    else if (char === '(') depth++
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === ';' && depth === 0) {
      segments.push(style.slice(start, index))
      start = index + 1
    }
  }
  segments.push(style.slice(start))
  return segments
}

function balanced(value: string): boolean {
  let quote = ''
  let depth = 0
  for (const char of value) {
    if (quote) quote = char === quote ? '' : quote
    else if (char === '"' || char === '\'') quote = char
    else if (char === '(') depth++
    else if (char === ')' && --depth < 0) return false
  }
  return !quote && depth === 0
}

const compactUrl = (value: string): string => value.replace(/[\x00-\x20]/g, '').toLowerCase()
const schemeOf = (value: string): string | undefined => /^([a-z][a-z0-9+.-]*):/.exec(value)?.[1]

export function sanitizeStyle(property: string, value: string): { property: string; value: string } {
  const name = property.startsWith('--') ? property : property.toLowerCase()
  if (!PROPERTY.test(name) || BLOCKED_PROPERTIES.has(name)) throw new Error(`${JSON.stringify(property)} is not a CSS property that can be edited`)
  const trimmed = value.trim()
  if (trimmed.length > MAX_STYLE_VALUE) throw new Error(`The value for ${name} is longer than ${MAX_STYLE_VALUE} characters`)
  if (/[;{}<>\\\x00-\x1f\x7f]|\/\*/.test(trimmed) || !balanced(trimmed)) throw new Error(`The value for ${name} is not a single valid CSS value`)
  if (/expression\s*\(|javascript\s*:|vbscript\s*:|@import|-moz-binding|behavior\s*:/i.test(trimmed)) throw new Error(`The value for ${name} cannot run scripts`)
  for (const match of trimmed.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/gi)) {
    const target = compactUrl(match[1] ?? match[2] ?? match[3] ?? '')
    if (!target.startsWith('data:image/') && (target.startsWith('//') || schemeOf(target))) throw new Error(`The value for ${name} can only load files from the design directory`)
  }
  for (const match of trimmed.matchAll(/"([^"]*)"|'([^']*)'/g)) {
    const target = compactUrl(match[1] ?? match[2] ?? '')
    if (!target.startsWith('data:image/') && /^(?:(?:[a-z][a-z0-9+.-]*:)?\/\/|(?:javascript|vbscript|data|blob|file):)/.test(target)) {
      throw new Error(`The value for ${name} can only load files from the design directory`)
    }
  }
  return { property: name, value: trimmed }
}

export function sanitizeAttribute(name: string, value: string): string {
  if (!DESIGN_EDIT_ATTRIBUTES.includes(name as DesignEditAttribute)) throw new Error(`The ${name} attribute cannot be edited. Editable attributes: ${DESIGN_EDIT_ATTRIBUTES.join(', ')}`)
  if (value.length > MAX_ATTRIBUTE_VALUE || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`The value for ${name} must be plain text of at most ${MAX_ATTRIBUTE_VALUE} characters`)
  const target = compactUrl(value)
  const scheme = schemeOf(target)
  if (name === 'src' && !target.startsWith('data:image/') && (scheme || target.startsWith('//'))) throw new Error('src must be a file in the design directory or a data:image URL')
  if (name === 'href' && scheme && !['http', 'https', 'mailto', 'tel'].includes(scheme)) throw new Error('href must be a relative, http, https, mailto or tel link')
  return value
}

function editStyle(style: string, changes: Array<[string, string | null]>): string {
  let segments = splitDeclarations(style)
  const trailing = segments.length > 1 && !segments.at(-1)!.trim()
  if (!segments.at(-1)!.trim()) segments.pop()
  const nameOf = (segment: string): string | null => {
    const colon = segment.indexOf(':')
    if (colon < 0) return null
    const name = segment.slice(0, colon).trim()
    return name.startsWith('--') ? name : name.toLowerCase()
  }
  for (const [property, value] of changes) {
    if (value === null) {
      segments = segments.filter((segment) => nameOf(segment) !== property)
      continue
    }
    const index = segments.map(nameOf).lastIndexOf(property)
    if (index >= 0) {
      const segment = segments[index]
      segments[index] = /^[^:]*:\s*/.exec(segment)![0] + value + /\s*$/.exec(segment)![0]
      continue
    }
    const colon = segments.length && !/:\s/.test(segments[0]) ? ':' : ': '
    const separator = !segments.length ? '' : segments.length > 1 ? /^\s*/.exec(segments[1])![0] : colon === ':' ? '' : ' '
    segments.push(`${separator}${property}${colon}${value}`)
  }
  const result = segments.join(';') + (trailing && segments.length ? ';' : '')
  return /^\s/.test(style) ? result : result.trimStart()
}

function textRange(element: SourceElement, operation: Extract<DesignElementEdit, { type: 'setText' }>): Span {
  const textOnly = (children: SourceNode[]): boolean => children.every((child) => child.kind === 'text')
  if (operation.child !== undefined) {
    if (operation.slot !== undefined) throw new Error('Address a text node by child or a slot by name, not both')
    const node = element.children[operation.child]
    if (node?.kind !== 'text') throw new Error(`Child ${operation.child} of ${describe(element)} is not a text node`)
    return node
  }
  if (element.instance) {
    const slot = operation.slot ?? 'default'
    if (slot === 'default') {
      if (element.closeStart === null || !textOnly(element.children)) throw new Error('This component instance has no plain text content to edit. Edit the component or ask the agent.')
      return { start: element.openEnd, end: element.closeStart }
    }
    const template = element.children.find((child): child is SourceElement =>
      child.kind === 'element' && child.tag === 'template' && child.attributes.get('slot')?.value === slot)
    if (!template || template.closeStart === null || !textOnly(template.children)) throw new Error(`This component instance has no plain text in its ${slot} slot`)
    return { start: template.openEnd, end: template.closeStart }
  }
  if (operation.slot !== undefined) throw new Error(`${describe(element)} is not a component instance`)
  if (VOID.has(element.tag) || element.tag === 'script' || element.tag === 'style') throw new Error(`${describe(element)} has no text to edit`)
  if (!textOnly(element.children)) throw new Error(`${describe(element)} contains other elements. Edit one of its text nodes instead.`)
  return { start: element.openEnd, end: Math.max(element.openEnd, element.closeStart ?? element.end) }
}

function setText(source: string, element: SourceElement, operation: Extract<DesignElementEdit, { type: 'setText' }>): Applied {
  if (operation.text.length > MAX_TEXT) throw new Error(`Text is longer than ${MAX_TEXT} characters`)
  const range = textRange(element, operation)
  const original = source.slice(range.start, range.end)
  const text = escapeText(operation.text.replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, ''))
  const lead = /^[ \t\n\f\r]*/.exec(original)![0].length
  const core = original.slice(lead).replace(/[ \t\n\f\r]+$/, '')
  return core
    ? splice(source, range.start + lead, range.start + lead + core.length, text, element.start)
    : splice(source, range.start, range.end, text, element.start)
}

function movable(element: SourceElement, action: string): SourceElement {
  if (FIXED.has(element.tag)) throw new Error(`Cannot ${action} ${describe(element)}`)
  return element
}

function move(source: string, target: SourceElement, reference: SourceElement, position: 'before' | 'after' | 'inside'): Applied {
  movable(target, 'move')
  for (let current: SourceElement | null = reference; current; current = current.parent) {
    if (current === target) throw new Error('Cannot move an element into itself')
  }
  const container = position === 'inside' ? reference : reference.parent
  if (insideInstance(container)) throw new Error('Cannot move an element into a component instance')
  if (position === 'inside' && CHILDLESS.has(reference.tag)) throw new Error(`${describe(reference)} cannot contain other elements`)
  if (position !== 'inside') movable(reference, 'move an element beside')

  const text = source.slice(target.start, target.end)
  const removal = ownLines(source, target)
  let at: number
  let prefix = ''
  let suffix = ''
  if (position === 'inside') {
    const close = reference.closeStart ?? reference.end
    const closeIndent = reference.closeStart === null ? null : indentBefore(source, close)
    at = close - (closeIndent?.length ?? 0)
    if (closeIndent !== null) {
      const last = reference.children.filter((child): child is SourceElement => child.kind === 'element' && child !== target).pop()
      prefix = (last && indentBefore(source, last.start)) ?? `${closeIndent}  `
      suffix = '\n'
    }
  } else {
    const indent = ownIndent(source, reference)
    at = position === 'before' ? reference.start : reference.end
    if (indent !== null && position === 'before') suffix = `\n${indent}`
    if (indent !== null && position === 'after') prefix = `\n${indent}`
  }
  if (at > removal.start && at < removal.end) throw new Error('Cannot move an element next to itself')

  const removed = removal.end - removal.start
  const landing = at >= removal.end ? at - removed : at
  const without = source.slice(0, removal.start) + source.slice(removal.end)
  const inserted = prefix + text + suffix
  const landed = landing + prefix.length
  return {
    source: without.slice(0, landing) + inserted + without.slice(landing),
    result: landed,
    remap: (offset) => {
      if (offset >= target.start && offset < target.end) return landed + offset - target.start
      if (offset >= removal.start && offset < removal.end) return null
      const shifted = offset >= removal.end ? offset - removed : offset
      return shifted >= landing ? shifted + inserted.length : shifted
    }
  }
}

function applyEdit(source: string, operation: DesignElementEdit, find: (id: string) => SourceElement): Applied {
  const target = find(operation.target)
  switch (operation.type) {
    case 'setText':
      return setText(source, target, operation)
    case 'setStyle': {
      const changes = Object.entries(operation.styles).map(([property, value]): [string, string | null] => {
        const clean = sanitizeStyle(property, value ?? '')
        return [clean.property, value === null || !clean.value ? null : clean.value]
      })
      if (!changes.length) throw new Error('setStyle needs at least one property')
      const style = editStyle(target.attributes.get('style')?.value ?? '', changes)
      return writeAttribute(source, target, 'style', style.trim() ? style : null)
    }
    case 'setAttribute':
      if (target.instance) throw new Error('Attributes of a component instance cannot be edited on the canvas. Edit the component or ask the agent.')
      return writeAttribute(source, target, operation.name, operation.value === null ? null : sanitizeAttribute(operation.name, operation.value))
    case 'move':
      return move(source, target, find(operation.reference), operation.position)
    case 'remove': {
      const removal = ownLines(source, movable(target, 'remove'))
      return splice(source, removal.start, removal.end, '', null)
    }
    case 'duplicate': {
      const text = source.slice(target.start, movable(target, 'duplicate').end)
      const indent = ownIndent(source, target)
      const prefix = indent === null ? '' : `\n${indent}`
      return splice(source, target.end, target.end, prefix + text, target.end + prefix.length)
    }
  }
}

export function applyElementEdits(source: string, operations: DesignElementEdit[]): { source: string; targets: Array<string | null> } {
  if (!operations.length || operations.length > MAX_ELEMENT_EDITS) throw new Error(`Send 1 to ${MAX_ELEMENT_EDITS} edits at a time`)
  let current = source
  const remaps: Remap[] = []
  let targets: Array<number | null> = []
  for (const operation of operations) {
    const elements = readSource(current)
    const find = (id: string): SourceElement => {
      let offset: number | null = /^\d{1,12}$/.test(id) ? Number(id) : null
      for (const remap of remaps) offset = offset === null ? null : remap(offset)
      const element = offset === null ? undefined : elements.find((entry) => entry.start === offset && entry.stamped)
      if (!element) throw new Error(MISSING_ELEMENT)
      return element
    }
    const applied = applyEdit(current, operation, find)
    current = applied.source
    targets = [...targets.map((offset) => offset === null ? null : applied.remap(offset)), applied.result]
    remaps.push(applied.remap)
  }
  return { source: current, targets: targets.map((offset) => offset === null ? null : String(offset)) }
}
