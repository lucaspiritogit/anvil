import vm from 'node:vm'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { DesignTokens } from '@anvil/protocol/design'
import { emptyTokens, expandInstances, type Library } from './library'

export interface HeadlessProblem {
  kind: string
  selector: string | null
  detail: string
  line?: number
}

export interface OutlineNode {
  tag: string
  selector: string
  line: number
  endLine?: number
  id?: string
  role?: string
  component?: string
  slots?: string[]
  label?: string
  text?: string
  href?: string
  type?: string
  children?: OutlineNode[]
}

export interface FrameOutline {
  lines: number
  bytes: number
  title?: string
  theme?: string
  tokensUsed: string[]
  componentsUsed: string[]
  outline: OutlineNode[]
}

export interface ExtractSectionOptions {
  selector?: string
  startLine?: number
  endLine?: number
}

export interface FrameSectionResult {
  html: string
  startLine: number
  endLine: number
  totalLines: number
  totalBytes: number
  matches?: number
  selector?: string
}

export interface CompactElementDescriptor {
  selector: string
  tag: string
  line?: number
  text?: string
  component?: string
  style?: Record<string, string>
  error?: string
}

export interface HeadlessInspectOptions {
  width: number
  height: number
  library?: Library
  selectors?: string[]
  maxProblems?: number
}

export interface HeadlessInspectResult {
  mode: 'headless'
  viewport: { width: number; height: number }
  theme?: string
  tokensUsed: string[]
  componentsUsed: string[]
  problems: HeadlessProblem[]
  elements: CompactElementDescriptor[]
}

interface DomElement {
  tag: string
  attrs: Map<string, string>
  parent: DomElement | null
  children: DomElement[]
  ownTexts: string[]
  allText: string
  startLine: number
  endLine: number
  startOffset: number
  endOffset: number
  hasSourceTag: boolean
  foreign: boolean
}

type Rgba = [number, number, number, number]
type Specificity = [number, number, number]

interface CssDeclaration {
  property: string
  value: string
  important: boolean
}

interface CssRule {
  selectors: ComplexSelector[]
  declarations: CssDeclaration[]
  order: number
}

interface AttrMatcher {
  name: string
  op?: '=' | '~=' | '|=' | '^=' | '$=' | '*='
  value?: string
  caseInsensitive?: boolean
}

interface PseudoMatcher {
  name: string
  arg?: string
  selectors?: ComplexSelector[]
}

interface CompoundSelector {
  tag?: string
  universal: boolean
  ids: string[]
  classes: string[]
  attrs: AttrMatcher[]
  pseudos: PseudoMatcher[]
  dynamic: boolean
}

interface ComplexPart {
  compound: CompoundSelector
  combinator?: ' ' | '>' | '+' | '~'
}

interface ComplexSelector {
  parts: ComplexPart[]
  specificity: Specificity
  dynamic: boolean
}

interface ComputedStyle {
  props: Map<string, string>
  custom: Map<string, string>
  fontSizePx: number
  fontWeight: number
  hasBackgroundImage: boolean
  bgColor: Rgba | null
  fgColor: Rgba | null
  visible: boolean
}

const INSTANCE_TAG = 'anvil-use'
const ALIAS_PATTERN = /^\{([a-z][a-z0-9-]{0,63})\}$/
const LANDMARK_TAGS = new Set(['header', 'nav', 'main', 'section', 'article', 'aside', 'footer', 'form', 'dialog'])
const LANDMARK_ROLES = new Set(['banner', 'navigation', 'main', 'region', 'complementary', 'contentinfo', 'search', 'form', 'dialog', 'alertdialog'])
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea', 'details', 'summary'])
const EMPTY_INTERACTIVE_TAGS = new Set(['a', 'button', 'summary'])
const EMPTY_INTERACTIVE_ROLES = new Set(['button', 'link'])
const DEFAULT_ELEMENT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'p', 'a', 'button', 'input', 'select', 'textarea', 'img', 'nav', 'header', 'main', 'section', 'footer'])
const NON_VISUAL_TAGS = new Set(['head', 'meta', 'title', 'link', 'base', 'style', 'script', 'template', 'noscript'])
const JS_MIME_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'module'])
const DYNAMIC_PSEUDOS = new Set(['hover', 'focus', 'focus-visible', 'focus-within', 'active', 'visited', 'target', 'placeholder-shown', 'autofill', 'valid', 'invalid'])
const INHERITED_PROPERTIES = new Set([
  'color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align', 'visibility', 'cursor'
])
const ZERO_LENGTH = /^0(?:px|em|rem|%|pt|vw|vh|ch|ex)?(?:\s+0(?:px|em|rem|%|pt|vw|vh|ch|ex)?)*$/i
const FONT_SIZE_KEYWORDS: Record<string, number> = {
  'xx-small': 9,
  'x-small': 10,
  small: 13,
  medium: 16,
  large: 18,
  'x-large': 24,
  'xx-large': 32,
  'xxx-large': 48
}
const UA_FONT_SIZE_EM: Record<string, number> = {
  h1: 2,
  h2: 1.5,
  h3: 1.17,
  h4: 1,
  h5: 0.83,
  h6: 0.67,
  small: 0.8333,
  sub: 0.8333,
  sup: 0.8333
}
const UA_BOLD_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'th'])
const LAYOUT_DISPLAYS = new Set(['flex', 'inline-flex', 'grid', 'inline-grid', 'table', 'contents', 'none'])

const NAMED_COLORS: Record<string, string> = {
  aliceblue: '#f0f8ff', antiquewhite: '#faebd7', aqua: '#00ffff', aquamarine: '#7fffd4',
  azure: '#f0ffff', beige: '#f5f5dc', bisque: '#ffe4c4', black: '#000000',
  blanchedalmond: '#ffebcd', blue: '#0000ff', blueviolet: '#8a2be2', brown: '#a52a2a',
  burlywood: '#deb887', cadetblue: '#5f9ea0', chartreuse: '#7fff00', chocolate: '#d2691e',
  coral: '#ff7f50', cornflowerblue: '#6495ed', cornsilk: '#fff8dc', crimson: '#dc143c',
  cyan: '#00ffff', darkblue: '#00008b', darkcyan: '#008b8b', darkgoldenrod: '#b8860b',
  darkgray: '#a9a9a9', darkgreen: '#006400', darkgrey: '#a9a9a9', darkkhaki: '#bdb76b',
  darkmagenta: '#8b008b', darkolivegreen: '#556b2f', darkorange: '#ff8c00', darkorchid: '#9932cc',
  darkred: '#8b0000', darksalmon: '#e9967a', darkseagreen: '#8fbc8f', darkslateblue: '#483d8b',
  darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f', darkturquoise: '#00ced1', darkviolet: '#9400d3',
  deeppink: '#ff1493', deepskyblue: '#00bfff', dimgray: '#696969', dimgrey: '#696969',
  dodgerblue: '#1e90ff', firebrick: '#b22222', floralwhite: '#fffaf0', forestgreen: '#228b22',
  fuchsia: '#ff00ff', gainsboro: '#dcdcdc', ghostwhite: '#f8f8ff', gold: '#ffd700',
  goldenrod: '#daa520', gray: '#808080', green: '#008000', greenyellow: '#adff2f',
  grey: '#808080', honeydew: '#f0fff0', hotpink: '#ff69b4', indianred: '#cd5c5c',
  indigo: '#4b0082', ivory: '#fffff0', khaki: '#f0e68c', lavender: '#e6e6fa',
  lavenderblush: '#fff0f5', lawngreen: '#7cfc00', lemonchiffon: '#fffacd', lightblue: '#add8e6',
  lightcoral: '#f08080', lightcyan: '#e0ffff', lightgoldenrodyellow: '#fafad2', lightgray: '#d3d3d3',
  lightgreen: '#90ee90', lightgrey: '#d3d3d3', lightpink: '#ffb6c1', lightsalmon: '#ffa07a',
  lightseagreen: '#20b2aa', lightskyblue: '#87cefa', lightslategray: '#778899', lightslategrey: '#778899',
  lightsteelblue: '#b0c4de', lightyellow: '#ffffe0', lime: '#00ff00', limegreen: '#32cd32',
  linen: '#faf0e6', magenta: '#ff00ff', maroon: '#800000', mediumaquamarine: '#66cdaa',
  mediumblue: '#0000cd', mediumorchid: '#ba55d3', mediumpurple: '#9370db', mediumseagreen: '#3cb371',
  mediumslateblue: '#7b68ee', mediumspringgreen: '#00fa9a', mediumturquoise: '#48d1cc', mediumvioletred: '#c71585',
  midnightblue: '#191970', mintcream: '#f5fffa', mistyrose: '#ffe4e1', moccasin: '#ffe4b5',
  navajowhite: '#ffdead', navy: '#000080', oldlace: '#fdf5e6', olive: '#808000',
  olivedrab: '#6b8e23', orange: '#ffa500', orangered: '#ff4500', orchid: '#da70d6',
  palegoldenrod: '#eee8aa', palegreen: '#98fb98', paleturquoise: '#afeeee', palevioletred: '#db7093',
  papayawhip: '#ffefd5', peachpuff: '#ffdab9', peru: '#cd853f', pink: '#ffc0cb',
  plum: '#dda0dd', powderblue: '#b0e0e6', purple: '#800080', rebeccapurple: '#663399',
  red: '#ff0000', rosybrown: '#bc8f8f', royalblue: '#4169e1', saddlebrown: '#8b4513',
  salmon: '#fa8072', sandybrown: '#f4a460', seagreen: '#2e8b57', seashell: '#fff5ee',
  sienna: '#a0522d', silver: '#c0c0c0', skyblue: '#87ceeb', slateblue: '#6a5acd',
  slategray: '#708090', slategrey: '#708090', snow: '#fffafa', springgreen: '#00ff7f',
  steelblue: '#4682b4', tan: '#d2b48c', teal: '#008080', thistle: '#d8bfd8',
  tomato: '#ff6347', turquoise: '#40e0d0', violet: '#ee82ee', wheat: '#f5deb3',
  white: '#ffffff', whitesmoke: '#f5f5f5', yellow: '#ffff00', yellowgreen: '#9acd32'
}

function lineOffsets(source: string): number[] {
  if (!source) return []
  const starts = [0]
  for (let index = 0; index < source.length; index++) {
    const ch = source[index]
    if (ch === '\r') {
      if (source[index + 1] === '\n') index++
      if (index + 1 < source.length) starts.push(index + 1)
    } else if (ch === '\n') {
      if (index + 1 < source.length) starts.push(index + 1)
    }
  }
  return starts
}

function parseDom(source: string): { root: DomElement; elements: DomElement[] } {
  const document = parse(source, { sourceCodeLocationInfo: true })
  const elements: DomElement[] = []
  const root: DomElement = {
    tag: '#document',
    attrs: new Map(),
    parent: null,
    children: [],
    ownTexts: [],
    allText: '',
    startLine: 1,
    endLine: Math.max(1, lineOffsets(source).length),
    startOffset: 0,
    endOffset: source.length,
    hasSourceTag: false,
    foreign: false
  }

  const visit = (nodes: DefaultTreeAdapterTypes.ChildNode[], parent: DomElement, foreign: boolean): void => {
    for (const node of nodes) {
      if (node.nodeName === '#text' && 'value' in node) {
        parent.ownTexts.push(node.value)
        continue
      }
      if (!('tagName' in node)) continue
      const tag = node.tagName.toLowerCase()
      const loc = node.sourceCodeLocation
      const open = loc?.startTag
      const selfClosed = tag === INSTANCE_TAG && Boolean(open) && source[open!.endOffset - 2] === '/'
      const attrs = new Map<string, string>()
      for (const attr of node.attrs) {
        const name = attr.name.toLowerCase()
        if (!attrs.has(name)) attrs.set(name, attr.value)
      }
      const element: DomElement = {
        tag,
        attrs,
        parent,
        children: [],
        ownTexts: [],
        allText: '',
        startLine: open?.startLine ?? loc?.startLine ?? parent.startLine,
        endLine: selfClosed ? open!.endLine : (loc?.endLine ?? open?.endLine ?? parent.endLine),
        startOffset: open?.startOffset ?? loc?.startOffset ?? 0,
        endOffset: selfClosed ? open!.endOffset : Math.max(loc?.endOffset ?? 0, open?.endOffset ?? 0),
        hasSourceTag: Boolean(open),
        foreign: foreign || tag === 'svg' || tag === 'math'
      }
      parent.children.push(element)
      elements.push(element)
      const content = 'content' in node ? node.content.childNodes : node.childNodes
      if (selfClosed) {
        visit(content, parent, foreign)
      } else {
        visit(content, element, element.foreign)
      }
    }
  }

  visit(document.childNodes, root, false)

  const computeText = (element: DomElement): string => {
    if (element.tag === 'style' || element.tag === 'script' || element.tag === 'template') {
      element.allText = element.ownTexts.join('')
      return ''
    }
    const parts = [...element.ownTexts]
    for (const child of element.children) parts.push(computeText(child))
    element.allText = parts.join('')
    return element.allText
  }
  for (const child of root.children) computeText(child)

  return { root, elements }
}

function escapeIdent(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, (ch) => `\\${ch}`)
}

function selectorFor(element: DomElement): string {
  const parts: string[] = []
  let current: DomElement | null = element
  while (current && current.tag !== '#document' && current.tag !== 'html' && parts.length < 5) {
    const id = current.attrs.get('id')?.trim()
    if (id) {
      parts.unshift(`#${escapeIdent(id)}`)
      break
    }
    const node: DomElement = current
    const siblings = node.parent ? node.parent.children.filter((child) => child.tag === node.tag) : []
    parts.unshift(siblings.length > 1 ? `${node.tag}:nth-of-type(${siblings.indexOf(node) + 1})` : node.tag)
    current = node.parent
  }
  return parts.join(' > ') || element.tag
}

function collapseText(value: string, maxLength = 80): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function ownTextOf(element: DomElement): string {
  return element.ownTexts.join('').replace(/\s+/g, ' ').trim()
}

function parseNth(arg: string): ((index: number) => boolean) | null {
  const normalized = arg.replace(/\s+/g, '').toLowerCase()
  if (normalized === 'odd') return (n) => n % 2 === 1
  if (normalized === 'even') return (n) => n % 2 === 0
  if (/^[+-]?\d+$/.test(normalized)) {
    const exact = Number(normalized)
    return (n) => n === exact
  }
  const match = /^([+-]?\d*)n([+-]\d+)?$/.exec(normalized)
  if (!match) return null
  const aStr = match[1]
  const a = aStr === '' || aStr === '+' ? 1 : aStr === '-' ? -1 : Number(aStr)
  const b = match[2] ? Number(match[2]) : 0
  if (a === 0) return (n) => n === b
  return (n) => (n - b) % a === 0 && (n - b) / a >= 0
}

function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = []
  let quote = ''
  let parenDepth = 0
  let bracketDepth = 0
  let start = 0
  for (let index = 0; index < input.length; index++) {
    const ch = input[index]
    if (ch === '\\') {
      index++
      continue
    }
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
    } else if (ch === '(') {
      parenDepth++
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
    } else if (ch === '[') {
      bracketDepth++
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
    } else if (ch === separator && parenDepth === 0 && bracketDepth === 0) {
      parts.push(input.slice(start, index))
      start = index + 1
    }
  }
  parts.push(input.slice(start))
  return parts
}

function readIdent(source: string, start: number): { value: string; next: number } | null {
  let index = start
  let value = ''
  while (index < source.length) {
    const ch = source[index]
    if (ch === '\\' && index + 1 < source.length) {
      value += source[index + 1]
      index += 2
      continue
    }
    if (/[A-Za-z0-9_-]/.test(ch)) {
      value += ch
      index++
      continue
    }
    break
  }
  return value ? { value, next: index } : null
}

function readBalanced(source: string, start: number, open: string, close: string): { content: string; next: number } | null {
  if (source[start] !== open) return null
  let depth = 1
  let quote = ''
  let index = start + 1
  while (index < source.length && depth > 0) {
    const ch = source[index]
    if (ch === '\\') {
      index += 2
      continue
    }
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === '\'') {
      quote = ch
    } else if (ch === open) {
      depth++
    } else if (ch === close) {
      depth--
      if (depth === 0) return { content: source.slice(start + 1, index), next: index + 1 }
    }
    index++
  }
  return null
}

function parseAttrSelector(raw: string): AttrMatcher | null {
  const trimmed = raw.trim()
  const match = /^([A-Za-z0-9_:-]+)(?:\s*(=|~=|\|=|\^=|\$=|\*=)\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s"'=<>`]+))(?:\s+([is]))?)?$/i.exec(trimmed)
  if (!match) return null
  const name = match[1].toLowerCase()
  if (!match[2]) return { name }
  const op = match[2] as AttrMatcher['op']
  const rawValue = match[3] ?? match[4] ?? match[5] ?? ''
  const value = rawValue.replace(/\\(.)/g, '$1')
  return { name, op, value, caseInsensitive: match[6]?.toLowerCase() === 'i' }
}

function maxSpecificity(list: ComplexSelector[]): Specificity {
  let best: Specificity = [0, 0, 0]
  for (const item of list) {
    const s = item.specificity
    if (s[0] > best[0] || (s[0] === best[0] && (s[1] > best[1] || (s[1] === best[1] && s[2] > best[2])))) {
      best = s
    }
  }
  return best
}

function parseComplexSelector(raw: string, strict: boolean): ComplexSelector | null {
  const input = raw.trim()
  if (!input) return null
  let index = 0
  const parts: ComplexPart[] = []
  let specA = 0
  let specB = 0
  let specC = 0
  let dynamic = false
  let pendingCombinator: ComplexPart['combinator'] | undefined

  while (index < input.length) {
    const compound: CompoundSelector = {
      universal: false,
      ids: [],
      classes: [],
      attrs: [],
      pseudos: [],
      dynamic: false
    }
    let matchedAny = false

    while (index < input.length) {
      const ch = input[index]
      if (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~') break
      if (ch === '*') {
        compound.universal = true
        matchedAny = true
        index++
      } else if (ch === '#') {
        const ident = readIdent(input, index + 1)
        if (!ident) return null
        compound.ids.push(ident.value)
        specA++
        matchedAny = true
        index = ident.next
      } else if (ch === '.') {
        const ident = readIdent(input, index + 1)
        if (!ident) return null
        compound.classes.push(ident.value)
        specB++
        matchedAny = true
        index = ident.next
      } else if (ch === '[') {
        const block = readBalanced(input, index, '[', ']')
        if (!block) return null
        const attr = parseAttrSelector(block.content)
        if (!attr) return null
        compound.attrs.push(attr)
        specB++
        matchedAny = true
        index = block.next
      } else if (ch === ':') {
        const isElement = input[index + 1] === ':'
        const nameStart = isElement ? index + 2 : index + 1
        const ident = readIdent(input, nameStart)
        if (!ident) return null
        const pseudoName = ident.value.toLowerCase()
        index = ident.next
        let arg: string | undefined
        if (input[index] === '(') {
          const block = readBalanced(input, index, '(', ')')
          if (!block) return null
          arg = block.content.trim()
          index = block.next
        }
        if (isElement || pseudoName === 'before' || pseudoName === 'after' || pseudoName === 'first-line' || pseudoName === 'first-letter') {
          compound.dynamic = true
          dynamic = true
          specC++
        } else if (DYNAMIC_PSEUDOS.has(pseudoName)) {
          compound.dynamic = true
          dynamic = true
          specB++
        } else if (pseudoName === 'not' || pseudoName === 'is' || pseudoName === 'where') {
          const inner = arg ? parseSelectorList(arg, strict) : null
          if (!inner || !inner.length) {
            if (strict) return null
            compound.dynamic = true
            dynamic = true
          } else {
            compound.pseudos.push({ name: pseudoName, arg, selectors: inner })
            if (pseudoName !== 'where') {
              const best = maxSpecificity(inner)
              specA += best[0]
              specB += best[1]
              specC += best[2]
            }
          }
        } else {
          compound.pseudos.push({ name: pseudoName, arg })
          specB++
        }
        matchedAny = true
      } else if (!matchedAny && /[A-Za-z]/.test(ch)) {
        const ident = readIdent(input, index)
        if (!ident) return null
        compound.tag = ident.value.toLowerCase()
        specC++
        matchedAny = true
        index = ident.next
      } else {
        return null
      }
    }

    if (!matchedAny) return null
    parts.push({ compound, combinator: pendingCombinator })
    pendingCombinator = undefined

    const wsStart = index
    while (index < input.length && /\s/.test(input[index])) index++
    if (index >= input.length) break

    const nextCh = input[index]
    if (nextCh === '>' || nextCh === '+' || nextCh === '~') {
      pendingCombinator = nextCh
      index++
      while (index < input.length && /\s/.test(input[index])) index++
      if (index >= input.length) return null
    } else if (index > wsStart) {
      pendingCombinator = ' '
    } else {
      return null
    }
  }

  return parts.length ? { parts, specificity: [specA, specB, specC], dynamic } : null
}

function parseSelectorList(raw: string, strict = false): ComplexSelector[] | null {
  const chunks = splitTopLevel(raw, ',')
  const result: ComplexSelector[] = []
  for (const chunk of chunks) {
    const parsed = parseComplexSelector(chunk, strict)
    if (!parsed) {
      if (strict) return null
      continue
    }
    result.push(parsed)
  }
  return result.length ? result : null
}

function matchesAttr(element: DomElement, matcher: AttrMatcher): boolean {
  if (!element.attrs.has(matcher.name)) return false
  if (!matcher.op) return true
  const rawActual = element.attrs.get(matcher.name) ?? ''
  const actual = matcher.caseInsensitive ? rawActual.toLowerCase() : rawActual
  const expected = matcher.caseInsensitive ? (matcher.value ?? '').toLowerCase() : (matcher.value ?? '')
  switch (matcher.op) {
    case '=': return actual === expected
    case '~=': return expected !== '' && !/\s/.test(expected) && actual.split(/\s+/).includes(expected)
    case '|=': return actual === expected || actual.startsWith(`${expected}-`)
    case '^=': return expected !== '' && actual.startsWith(expected)
    case '$=': return expected !== '' && actual.endsWith(expected)
    case '*=': return expected !== '' && actual.includes(expected)
    default: return false
  }
}

function matchesPseudo(element: DomElement, pseudo: PseudoMatcher): boolean {
  const siblings = element.parent?.children ?? []
  switch (pseudo.name) {
    case 'root':
      return element.tag === 'html'
    case 'first-child':
      return siblings[0] === element
    case 'last-child':
      return siblings.at(-1) === element
    case 'only-child':
      return siblings.length === 1 && siblings[0] === element
    case 'first-of-type':
      return siblings.find((child) => child.tag === element.tag) === element
    case 'last-of-type':
      return [...siblings].reverse().find((child) => child.tag === element.tag) === element
    case 'nth-child': {
      const check = pseudo.arg ? parseNth(pseudo.arg) : null
      const index = siblings.indexOf(element)
      return Boolean(check && index >= 0 && check(index + 1))
    }
    case 'nth-of-type': {
      const check = pseudo.arg ? parseNth(pseudo.arg) : null
      const typed = siblings.filter((child) => child.tag === element.tag)
      const index = typed.indexOf(element)
      return Boolean(check && index >= 0 && check(index + 1))
    }
    case 'empty':
      return element.children.length === 0 && element.ownTexts.join('') === ''
    case 'disabled':
      return element.attrs.has('disabled')
    case 'enabled':
      return !element.attrs.has('disabled')
    case 'checked':
      return element.attrs.has('checked')
    case 'not':
      return Boolean(pseudo.selectors && !pseudo.selectors.some((sel) => matchesComplex(element, sel)))
    case 'is':
    case 'where':
      return Boolean(pseudo.selectors && pseudo.selectors.some((sel) => matchesComplex(element, sel)))
    default:
      return false
  }
}

function matchesCompound(element: DomElement, compound: CompoundSelector): boolean {
  if (compound.dynamic) return false
  if (compound.tag && element.tag !== compound.tag) return false
  for (const id of compound.ids) {
    if (element.attrs.get('id') !== id) return false
  }
  if (compound.classes.length) {
    const list = (element.attrs.get('class') ?? '').split(/\s+/).filter(Boolean)
    for (const cls of compound.classes) {
      if (!list.includes(cls)) return false
    }
  }
  for (const attr of compound.attrs) {
    if (!matchesAttr(element, attr)) return false
  }
  for (const pseudo of compound.pseudos) {
    if (!matchesPseudo(element, pseudo)) return false
  }
  return true
}

function matchesComplexAt(element: DomElement, parts: ComplexPart[], partIndex: number): boolean {
  const part = parts[partIndex]
  if (!matchesCompound(element, part.compound)) return false
  if (partIndex === 0) return true
  const combinator = part.combinator
  if (combinator === '>') {
    return Boolean(element.parent && element.parent.tag !== '#document' && matchesComplexAt(element.parent, parts, partIndex - 1))
  }
  if (combinator === ' ') {
    for (let ancestor = element.parent; ancestor && ancestor.tag !== '#document'; ancestor = ancestor.parent) {
      if (matchesComplexAt(ancestor, parts, partIndex - 1)) return true
    }
    return false
  }
  if (combinator === '+') {
    const siblings = element.parent?.children ?? []
    const idx = siblings.indexOf(element)
    return idx > 0 && matchesComplexAt(siblings[idx - 1], parts, partIndex - 1)
  }
  if (combinator === '~') {
    const siblings = element.parent?.children ?? []
    const idx = siblings.indexOf(element)
    for (let prev = idx - 1; prev >= 0; prev--) {
      if (matchesComplexAt(siblings[prev], parts, partIndex - 1)) return true
    }
    return false
  }
  return false
}

function matchesComplex(element: DomElement, selector: ComplexSelector): boolean {
  if (selector.dynamic) return false
  return matchesComplexAt(element, selector.parts, selector.parts.length - 1)
}

function stripCssComments(css: string): string {
  let out = ''
  let quote = ''
  for (let index = 0; index < css.length; index++) {
    const ch = css[index]
    if (ch === '\\' && quote && index + 1 < css.length) {
      out += ch + css[index + 1]
      index++
      continue
    }
    if (quote) {
      if (ch === quote) quote = ''
      out += ch
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      out += ch
      continue
    }
    if (ch === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2)
      if (end < 0) break
      index = end + 1
      out += ' '
      continue
    }
    out += ch
  }
  return out
}

function parseDeclarations(block: string): CssDeclaration[] {
  const result: CssDeclaration[] = []
  for (const segment of splitTopLevel(block, ';')) {
    const colon = segment.indexOf(':')
    if (colon < 0) continue
    const rawProp = segment.slice(0, colon).trim()
    if (!rawProp) continue
    const property = rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase()
    let rawValue = segment.slice(colon + 1).trim()
    if (!rawValue) continue
    let important = false
    if (/\s*!important\s*$/i.test(rawValue)) {
      important = true
      rawValue = rawValue.replace(/\s*!important\s*$/i, '').trim()
    }
    if (rawValue) result.push({ property, value: rawValue, important })
  }
  return result
}

function parsePxLength(raw: string, rootPx = 16, viewportWidth = 1280, viewportHeight = 800): number | null {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em|pt|vw|vh)?$/i.exec(raw.trim())
  if (!match) return null
  const num = Number(match[1])
  const unit = (match[2] ?? 'px').toLowerCase()
  if (unit === 'px') return num
  if (unit === 'rem' || unit === 'em') return num * rootPx
  if (unit === 'pt') return num * (96 / 72)
  if (unit === 'vw') return (num / 100) * viewportWidth
  if (unit === 'vh') return (num / 100) * viewportHeight
  return null
}

function evaluateMediaCondition(query: string, viewport: { width: number; height: number }, theme?: string): boolean {
  const branches = splitTopLevel(query, ',').map((part) => part.trim()).filter(Boolean)
  if (!branches.length) return true
  return branches.some((branch) => {
    const lower = branch.toLowerCase()
    if (lower === 'print' || /\bprint\b/.test(lower) && !/\bnot\s+print\b/.test(lower)) return false
    const negated = /^not\s+/.test(lower)
    const body = negated ? lower.replace(/^not\s+/, '') : lower
    let matches = true
    for (const feature of body.matchAll(/\(([^)]+)\)/g)) {
      const expr = feature[1].trim()
      const minW = /^min-width\s*:\s*(.+)$/.exec(expr)
      if (minW) {
        const px = parsePxLength(minW[1], 16, viewport.width, viewport.height)
        if (px !== null && viewport.width < px) matches = false
        continue
      }
      const maxW = /^max-width\s*:\s*(.+)$/.exec(expr)
      if (maxW) {
        const px = parsePxLength(maxW[1], 16, viewport.width, viewport.height)
        if (px !== null && viewport.width > px) matches = false
        continue
      }
      const minH = /^min-height\s*:\s*(.+)$/.exec(expr)
      if (minH) {
        const px = parsePxLength(minH[1], 16, viewport.width, viewport.height)
        if (px !== null && viewport.height < px) matches = false
        continue
      }
      const maxH = /^max-height\s*:\s*(.+)$/.exec(expr)
      if (maxH) {
        const px = parsePxLength(maxH[1], 16, viewport.width, viewport.height)
        if (px !== null && viewport.height > px) matches = false
        continue
      }
      const rangeW = /^width\s*(<=|>=|<|>)\s*(.+)$/.exec(expr)
      if (rangeW) {
        const px = parsePxLength(rangeW[2], 16, viewport.width, viewport.height)
        if (px !== null) {
          if (rangeW[1] === '<=' && !(viewport.width <= px)) matches = false
          if (rangeW[1] === '>=' && !(viewport.width >= px)) matches = false
          if (rangeW[1] === '<' && !(viewport.width < px)) matches = false
          if (rangeW[1] === '>' && !(viewport.width > px)) matches = false
        }
        continue
      }
      const scheme = /^prefers-color-scheme\s*:\s*(dark|light)$/.exec(expr)
      if (scheme) {
        const current = theme === 'dark' ? 'dark' : 'light'
        if (scheme[1] !== current) matches = false
      }
    }
    return negated ? !matches : matches
  })
}

interface ParsedStylesheet {
  rules: CssRule[]
  imports: string[]
  externalUrls: string[]
  declaredCustomProps: Set<string>
  allValues: string[]
}

function parseStylesheet(
  css: string,
  viewport: { width: number; height: number },
  theme: string | undefined,
  startOrder = 0
): ParsedStylesheet {
  const clean = stripCssComments(css)
  const rules: CssRule[] = []
  const imports: string[] = []
  const externalUrls: string[] = []
  const declaredCustomProps = new Set<string>()
  const allValues: string[] = []
  let order = startOrder

  const scanUrls = (text: string): void => {
    for (const match of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/gi)) {
      const target = (match[1] ?? match[2] ?? match[3] ?? '').trim()
      if (target && isExternalUrl(target, true)) externalUrls.push(target)
    }
  }

  const walk = (source: string, active: boolean): void => {
    let index = 0
    while (index < source.length) {
      while (index < source.length && /\s/.test(source[index])) index++
      if (index >= source.length) break

      if (source[index] === '@') {
        const atStart = index
        let quote = ''
        let paren = 0
        while (index < source.length) {
          const ch = source[index]
          if (ch === '\\' && quote) {
            index += 2
            continue
          }
          if (quote) {
            if (ch === quote) quote = ''
          } else if (ch === '"' || ch === '\'') {
            quote = ch
          } else if (ch === '(') {
            paren++
          } else if (ch === ')') {
            paren = Math.max(0, paren - 1)
          } else if ((ch === ';' || ch === '{') && paren === 0) {
            break
          }
          index++
        }
        const prelude = source.slice(atStart, index).trim()
        if (source[index] === ';') {
          index++
          const imp = /^@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)|"([^"]*)"|'([^']*)')/i.exec(prelude)
          if (imp) {
            const url = (imp[1] ?? imp[2] ?? imp[3] ?? imp[4] ?? imp[5] ?? '').trim()
            if (url) imports.push(url)
          }
          continue
        }
        if (source[index] === '{') {
          const block = readBalanced(source, index, '{', '}')
          if (!block) break
          index = block.next
          const atName = /^@([a-z-]+)/i.exec(prelude)?.[1].toLowerCase() ?? ''
          if (atName === 'media') {
            const cond = prelude.replace(/^@media\s*/i, '')
            walk(block.content, active && evaluateMediaCondition(cond, viewport, theme))
          } else if (atName === 'supports' || atName === 'layer') {
            walk(block.content, active)
          } else if (atName === 'font-face') {
            scanUrls(block.content)
          }
        }
        continue
      }

      const brace = findTopLevelChar(source, index, '{')
      if (brace < 0) break
      const selectorText = source.slice(index, brace).trim()
      const block = readBalanced(source, brace, '{', '}')
      if (!block) break
      index = block.next
      const declarations = parseDeclarations(block.content)
      for (const decl of declarations) {
        if (decl.property.startsWith('--')) declaredCustomProps.add(decl.property)
        allValues.push(decl.value)
        scanUrls(decl.value)
      }
      if (!active || !selectorText) continue
      const parsedSelectors = parseSelectorList(selectorText, false)
      if (parsedSelectors && parsedSelectors.length && declarations.length) {
        rules.push({ selectors: parsedSelectors, declarations, order: order++ })
      }
    }
  }

  walk(clean, true)
  return { rules, imports, externalUrls, declaredCustomProps, allValues }
}

function findTopLevelChar(source: string, start: number, target: string): number {
  let quote = ''
  let paren = 0
  let bracket = 0
  for (let index = start; index < source.length; index++) {
    const ch = source[index]
    if (ch === '\\' && quote) {
      index++
      continue
    }
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === '\'') {
      quote = ch
    } else if (ch === '(') {
      paren++
    } else if (ch === ')') {
      paren = Math.max(0, paren - 1)
    } else if (ch === '[') {
      bracket++
    } else if (ch === ']') {
      bracket = Math.max(0, bracket - 1)
    } else if (ch === target && paren === 0 && bracket === 0) {
      return index
    }
  }
  return -1
}

function compactUrl(value: string): string {
  return value.replace(/[\x00-\x20]/g, '').toLowerCase()
}

function isExternalUrl(raw: string, allowDataBlob: boolean): boolean {
  const url = compactUrl(raw)
  if (!url || url.startsWith('#')) return false
  if (allowDataBlob && (url.startsWith('data:') || url.startsWith('blob:'))) return false
  if (url.startsWith('//')) return true
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(url)?.[1]
  if (!scheme) return false
  return true
}

function extractVarCalls(value: string): Array<{ name: string; fallback?: string }> {
  const calls: Array<{ name: string; fallback?: string }> = []
  let index = 0
  while (index < value.length) {
    const found = value.slice(index).search(/\bvar\s*\(/i)
    if (found < 0) break
    const parenAt = value.indexOf('(', index + found)
    const block = readBalanced(value, parenAt, '(', ')')
    if (!block) break
    const parts = splitTopLevel(block.content, ',')
    const rawName = parts[0].trim()
    if (rawName.startsWith('--') && rawName.length > 2) {
      const fallback = parts.length > 1 ? parts.slice(1).join(',').trim() : undefined
      calls.push({ name: rawName, fallback })
      if (fallback) calls.push(...extractVarCalls(fallback))
    }
    index = block.next
  }
  return calls
}

function resolveVarExpressions(
  value: string,
  customProps: Map<string, string>,
  missing: Set<string>,
  depth = 0
): string {
  if (depth > 10 || !/\bvar\s*\(/i.test(value)) return value
  let out = ''
  let index = 0
  while (index < value.length) {
    const found = value.slice(index).search(/\bvar\s*\(/i)
    if (found < 0) {
      out += value.slice(index)
      break
    }
    out += value.slice(index, index + found)
    const parenAt = value.indexOf('(', index + found)
    const block = readBalanced(value, parenAt, '(', ')')
    if (!block) {
      out += value.slice(index + found)
      break
    }
    const parts = splitTopLevel(block.content, ',')
    const rawName = parts[0].trim()
    const fallback = parts.length > 1 ? parts.slice(1).join(',').trim() : undefined
    if (rawName.startsWith('--') && customProps.has(rawName)) {
      const resolved = resolveVarExpressions(customProps.get(rawName)!, customProps, missing, depth + 1)
      out += resolved
    } else if (fallback !== undefined) {
      out += resolveVarExpressions(fallback, customProps, missing, depth + 1)
    } else {
      if (rawName.startsWith('--')) missing.add(rawName)
      out += value.slice(index + found, block.next)
    }
    index = block.next
  }
  return out
}

function buildTokenCustomProps(tokens: DesignTokens, theme?: string): Map<string, string> {
  const raw = new Map<string, string>()
  for (const [name, token] of Object.entries(tokens.tokens)) {
    raw.set(name, token.value)
  }
  if (theme && tokens.themes[theme]) {
    for (const [name, value] of Object.entries(tokens.themes[theme])) {
      raw.set(name, value)
    }
  }
  const resolveAlias = (name: string, seen = new Set<string>()): string => {
    const val = raw.get(name) ?? ''
    const alias = ALIAS_PATTERN.exec(val)?.[1]
    if (!alias || !raw.has(alias) || seen.has(alias)) return val
    seen.add(name)
    return resolveAlias(alias, seen)
  }
  const result = new Map<string, string>()
  for (const name of raw.keys()) {
    result.set(`--${name}`, resolveAlias(name))
  }
  return result
}

function collectUsedTokens(text: string, tokens?: DesignTokens): string[] {
  const direct = new Set<string>()
  for (const match of text.matchAll(/var\(\s*--([a-z][a-z0-9-]*)/gi)) {
    direct.add(match[1].toLowerCase())
  }
  if (!tokens || !Object.keys(tokens.tokens).length) {
    return [...direct].sort()
  }
  const used = new Set<string>()
  const pending = [...direct]
  while (pending.length) {
    const name = pending.pop()!
    if (used.has(name) || !(name in tokens.tokens)) continue
    used.add(name)
    const values = [
      tokens.tokens[name].value,
      ...Object.values(tokens.themes).map((theme) => theme[name]).filter(Boolean)
    ]
    for (const value of values) {
      const alias = ALIAS_PATTERN.exec(value)?.[1]
      if (alias) pending.push(alias)
    }
  }
  return [...used].sort()
}

function collectUsedComponents(elements: DomElement[], library?: Library): string[] {
  const used = new Set<string>()
  const queue: string[] = []
  for (const element of elements) {
    if (element.tag === INSTANCE_TAG) {
      const name = element.attrs.get('component')?.trim()
      if (name) queue.push(name)
    } else if (element.attrs.has('data-anvil-component')) {
      const name = element.attrs.get('data-anvil-component')?.trim()
      if (name) queue.push(name)
    }
  }
  while (queue.length) {
    const name = queue.pop()!
    if (used.has(name)) continue
    used.add(name)
    const comp = library?.components.get(name)
    if (!comp) continue
    for (const match of comp.markup.matchAll(/<anvil-use\b[^>]*\bcomponent\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi)) {
      const nested = (match[1] ?? match[2] ?? match[3] ?? '').trim()
      if (nested) queue.push(nested)
    }
  }
  return [...used].sort()
}

function parseHexColor(hex: string): Rgba | null {
  const raw = hex.slice(1)
  if (raw.length === 3 || raw.length === 4) {
    const r = parseInt(raw[0] + raw[0], 16)
    const g = parseInt(raw[1] + raw[1], 16)
    const b = parseInt(raw[2] + raw[2], 16)
    const a = raw.length === 4 ? parseInt(raw[3] + raw[3], 16) / 255 : 1
    return [r, g, b, a]
  }
  if (raw.length === 6 || raw.length === 8) {
    const r = parseInt(raw.slice(0, 2), 16)
    const g = parseInt(raw.slice(2, 4), 16)
    const b = parseInt(raw.slice(4, 6), 16)
    const a = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1
    return [r, g, b, a]
  }
  return null
}

function parseAlpha(raw: string | undefined): number | null {
  if (raw === undefined) return 1
  const trimmed = raw.trim()
  const value = trimmed.endsWith('%') ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed)
  if (!Number.isFinite(value)) return null
  return Math.max(0, Math.min(1, value))
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hue < 60) [r, g, b] = [c, x, 0]
  else if (hue < 120) [r, g, b] = [x, c, 0]
  else if (hue < 180) [r, g, b] = [0, c, x]
  else if (hue < 240) [r, g, b] = [0, x, c]
  else if (hue < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

function parseCssColor(raw: string): Rgba | null {
  const value = raw.trim().toLowerCase()
  if (!value) return null
  if (value === 'transparent') return [0, 0, 0, 0]
  if (value in NAMED_COLORS) return parseHexColor(NAMED_COLORS[value])
  if (value.startsWith('#')) {
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(value) ? parseHexColor(value) : null
  }
  const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(value)
  if (rgbMatch) {
    const parts = rgbMatch[1].trim().split(/[\s,/]+/).filter(Boolean)
    if (parts.length < 3 || parts.length > 4) return null
    const channels = parts.slice(0, 3).map((part) => {
      const n = part.endsWith('%') ? (Number(part.slice(0, -1)) / 100) * 255 : Number(part)
      return Number.isFinite(n) ? Math.max(0, Math.min(255, n)) : NaN
    })
    const alpha = parseAlpha(parts[3])
    if (channels.some(Number.isNaN) || alpha === null) return null
    return [channels[0], channels[1], channels[2], alpha]
  }
  const hslMatch = /^hsla?\(([^)]+)\)$/.exec(value)
  if (hslMatch) {
    const parts = hslMatch[1].trim().split(/[\s,/]+/).filter(Boolean)
    if (parts.length < 3 || parts.length > 4) return null
    const hueMatch = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/.exec(parts[0])
    if (!hueMatch) return null
    let h = Number(hueMatch[1])
    if (hueMatch[2] === 'rad') h = h * (180 / Math.PI)
    else if (hueMatch[2] === 'grad') h = h * 0.9
    else if (hueMatch[2] === 'turn') h = h * 360
    if (!parts[1].endsWith('%') || !parts[2].endsWith('%')) return null
    const s = Number(parts[1].slice(0, -1)) / 100
    const l = Number(parts[2].slice(0, -1)) / 100
    const alpha = parseAlpha(parts[3])
    if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l) || alpha === null) return null
    const [r, g, b] = hslToRgb(h, Math.max(0, Math.min(1, s)), Math.max(0, Math.min(1, l)))
    return [r, g, b, alpha]
  }
  return null
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3]
  const outA = a + bg[3] * (1 - a)
  if (outA <= 0) return [0, 0, 0, 0]
  return [
    (fg[0] * a + bg[0] * bg[3] * (1 - a)) / outA,
    (fg[1] * a + bg[1] * bg[3] * (1 - a)) / outA,
    (fg[2] * a + bg[2] * bg[3] * (1 - a)) / outA,
    outA
  ]
}

function luminance([red, green, blue]: Rgba): number {
  const [r, g, b] = [red, green, blue].map((channel) => {
    const v = channel / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const [lighter, darker] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

function rgbaToHex([r, g, b]: Rgba): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

function parseFontShorthand(value: string): Partial<Record<'font-weight' | 'font-size' | 'line-height' | 'font-family', string>> {
  const result: Partial<Record<'font-weight' | 'font-size' | 'line-height' | 'font-family', string>> = {}
  const match = /(?:^|\s)(\d+(?:\.\d+)?(?:px|rem|em|pt|%|vw|vh)|xx-small|x-small|small|medium|large|x-large|xx-large)(?:\s*\/\s*([^\s]+))?\s+(.+)$/i.exec(value.trim())
  if (!match) return result
  const before = value.slice(0, match.index).trim()
  const weightMatch = /\b(bold|bolder|lighter|[1-9]00)\b/i.exec(before)
  if (weightMatch) result['font-weight'] = weightMatch[1].toLowerCase()
  result['font-size'] = match[1]
  if (match[2]) result['line-height'] = match[2]
  result['font-family'] = match[3].trim()
  return result
}

function extractBackgroundColor(value: string): { color: Rgba | null; hasImage: boolean } {
  const trimmed = value.trim()
  const hasImage = /\b(?:linear-gradient|radial-gradient|conic-gradient|repeating-linear-gradient|repeating-radial-gradient|url)\s*\(/i.test(trimmed)
  const direct = parseCssColor(trimmed)
  if (direct) return { color: direct, hasImage }
  const tokens: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i <= trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if ((i === trimmed.length || /\s/.test(ch)) && depth === 0) {
      const token = trimmed.slice(start, i).trim()
      if (token) tokens.push(token)
      start = i + 1
    }
  }
  for (const token of tokens) {
    const parsed = parseCssColor(token)
    if (parsed) return { color: parsed, hasImage }
  }
  return { color: null, hasImage }
}

function parseFontWeight(raw: string | undefined, inherited: number): number {
  if (!raw) return inherited
  const lower = raw.trim().toLowerCase()
  if (lower === 'normal') return 400
  if (lower === 'bold') return 700
  if (lower === 'bolder') return Math.min(900, inherited + 300)
  if (lower === 'lighter') return Math.max(100, inherited - 300)
  const num = Number(lower)
  return Number.isFinite(num) && num >= 1 && num <= 1000 ? num : inherited
}

function resolveFontSizePx(
  raw: string | undefined,
  parentPx: number,
  rootPx: number,
  viewport: { width: number; height: number }
): number | null {
  if (!raw) return null
  const lower = raw.trim().toLowerCase()
  if (lower in FONT_SIZE_KEYWORDS) return FONT_SIZE_KEYWORDS[lower]
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em|%|pt|vw|vh)$/.exec(lower)
  if (!match) return null
  const num = Number(match[1])
  if (!Number.isFinite(num) || num <= 0) return null
  switch (match[2]) {
    case 'px': return num
    case 'rem': return num * rootPx
    case 'em': return num * parentPx
    case '%': return (num / 100) * parentPx
    case 'pt': return num * (96 / 72)
    case 'vw': return (num / 100) * viewport.width
    case 'vh': return (num / 100) * viewport.height
    default: return null
  }
}

function parseStaticPixelWidth(raw: string | undefined): number | null {
  if (!raw) return null
  const match = /^(\d+(?:\.\d+)?)px$/i.exec(raw.trim())
  return match ? Number(match[1]) : null
}

function isZeroOrDefaultStyle(key: string, raw: string): boolean {
  const value = raw.trim()
  if (!value) return true
  const lower = value.toLowerCase()
  if (lower === 'initial' || lower === 'unset' || lower === 'none' || lower === 'auto') return true
  if (key === 'background' || key === 'backgroundColor') {
    const color = parseCssColor(value)
    return Boolean(color && color[3] === 0)
  }
  if (key === 'padding' || key === 'margin' || key === 'borderRadius' || key === 'gap') {
    return ZERO_LENGTH.test(lower) || lower === 'normal'
  }
  if (key === 'fontWeight') return lower === '400' || lower === 'normal'
  if (key === 'lineHeight') return lower === 'normal'
  return false
}

function buildCompactStyle(computed: ComputedStyle, detailed: boolean): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  const set = (key: string, value: string | undefined): void => {
    if (!value) return
    const trimmed = value.trim()
    if (!trimmed || isZeroOrDefaultStyle(key, trimmed)) return
    out[key] = trimmed
  }
  const display = computed.props.get('display')?.trim().toLowerCase()
  if (detailed) {
    if (display && display !== 'block' && display !== 'inline') out.display = display
    const family = computed.props.get('font-family')?.split(',')[0]?.trim()
    set('fontFamily', family)
    set('fontSize', computed.props.get('font-size'))
    set('fontWeight', computed.props.get('font-weight'))
    set('lineHeight', computed.props.get('line-height'))
    set('color', computed.props.get('color'))
    set('background', computed.props.get('background-color') ?? computed.props.get('background'))
    set('padding', computed.props.get('padding'))
    set('margin', computed.props.get('margin'))
    set('gap', computed.props.get('gap'))
    set('borderRadius', computed.props.get('border-radius'))
    set('width', computed.props.get('width'))
    set('maxWidth', computed.props.get('max-width'))
    set('minWidth', computed.props.get('min-width'))
  } else {
    if (display && LAYOUT_DISPLAYS.has(display)) out.display = display
    set('fontSize', computed.props.get('font-size'))
    set('color', computed.props.get('color'))
    const bg = computed.props.get('background-color') ?? computed.props.get('background')
    if (bg && !/\b(?:gradient|url)\s*\(/i.test(bg)) set('background', bg)
  }
  return Object.keys(out).length ? out : undefined
}

function findTheme(elements: DomElement[]): string | undefined {
  for (const tag of ['html', 'body']) {
    const el = elements.find((entry) => entry.tag === tag)
    const theme = el?.attrs.get('data-theme')?.trim()
    if (theme) return theme
  }
  return undefined
}

function hasAccessibleLabel(element: DomElement): boolean {
  if (element.allText.trim()) return true
  if (element.attrs.get('aria-label')?.trim()) return true
  if (element.attrs.get('aria-labelledby')?.trim()) return true
  if (element.attrs.get('title')?.trim()) return true
  const stack = [...element.children]
  while (stack.length) {
    const child = stack.pop()!
    if (child.tag === 'img' && child.attrs.get('alt')?.trim()) return true
    if (child.tag === 'svg' && (child.attrs.get('aria-label')?.trim() || child.children.some((c) => c.tag === 'title' && c.ownTexts.join('').trim()))) return true
    if (child.attrs.get('aria-label')?.trim()) return true
    stack.push(...child.children)
  }
  return false
}

function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

function checkInlineScriptSyntax(code: string, isModule: boolean): string | null {
  try {
    new vm.Script(code, { filename: 'inline-script.js' })
    return null
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (isModule && /Cannot use import statement outside a module|Unexpected token 'export'|await is only valid in async functions/i.test(message)) {
      const stripped = code
        .replace(/^\s*import\b[^;\n]*(?:;|$)/gm, '')
        .replace(/^\s*export\s+(?:default\s+)?/gm, '')
      try {
        new vm.Script(`(async () => {\n${stripped}\n})`, { filename: 'inline-module.js' })
        return null
      } catch (moduleError) {
        return moduleError instanceof Error ? moduleError.message : String(moduleError)
      }
    }
    return message
  }
}

export function outlineFrame(html: string, library?: Library): FrameOutline {
  const bytes = Buffer.byteLength(html, 'utf8')
  const lines = lineOffsets(html).length
  const { root, elements } = parseDom(html)
  const titleEl = elements.find((entry) => entry.tag === 'title')
  const title = titleEl ? collapseText(titleEl.ownTexts.join(''), 120) : undefined
  const theme = findTheme(elements)
  const componentsUsed = collectUsedComponents(elements, library)
  const componentText = componentsUsed
    .map((name) => {
      const comp = library?.components.get(name)
      return comp ? `${comp.style}\n${comp.markup}` : ''
    })
    .join('\n')
  const tokensUsed = collectUsedTokens(`${html}\n${componentText}`, library?.tokens)

  const isStructural = (el: DomElement): boolean => {
    if (!el.hasSourceTag) return false
    if (el.tag === 'html' || el.tag === 'head' || el.tag === 'body' || el.tag === 'meta' || el.tag === 'title' || el.tag === 'link' || el.tag === 'base') return false
    if (el.tag === 'style' || el.tag === 'script') return true
    if (el.tag === INSTANCE_TAG || el.attrs.has('data-anvil-component')) return true
    if (LANDMARK_TAGS.has(el.tag) || HEADING_TAGS.has(el.tag) || INTERACTIVE_TAGS.has(el.tag)) return true
    const role = el.attrs.get('role')?.trim().toLowerCase()
    if (role && (LANDMARK_ROLES.has(role) || EMPTY_INTERACTIVE_ROLES.has(role))) return true
    if (el.attrs.get('id')?.trim()) return true
    return false
  }

  const buildNodes = (parent: DomElement): OutlineNode[] => {
    const nodes: OutlineNode[] = []
    for (const child of parent.children) {
      if (child.tag === 'template') continue
      if (isStructural(child)) {
        const node: OutlineNode = {
          tag: child.tag,
          selector: selectorFor(child),
          line: child.startLine
        }
        if (child.endLine > child.startLine) node.endLine = child.endLine
        const id = child.attrs.get('id')?.trim()
        if (id) node.id = id
        const role = child.attrs.get('role')?.trim()
        if (role) node.role = role
        const component = child.tag === INSTANCE_TAG
          ? child.attrs.get('component')?.trim()
          : child.attrs.get('data-anvil-component')?.trim()
        if (component) {
          node.component = component
          if (child.tag === INSTANCE_TAG) {
            const slots = child.children
              .filter((c) => c.tag === 'template' && c.attrs.get('slot'))
              .map((c) => c.attrs.get('slot')!)
            if (ownTextOf(child) || child.children.some((c) => c.tag !== 'template')) slots.push('default')
            if (slots.length) node.slots = [...new Set(slots)]
          }
        }
        const label = child.attrs.get('aria-label')?.trim()
        if (label) node.label = collapseText(label)
        if (HEADING_TAGS.has(child.tag) || INTERACTIVE_TAGS.has(child.tag) || child.tag === INSTANCE_TAG) {
          const text = collapseText(child.tag === INSTANCE_TAG ? ownTextOf(child) : child.allText)
          if (text) node.text = text
        }
        if (child.tag === 'a') {
          const href = child.attrs.get('href')?.trim()
          if (href) node.href = href.slice(0, 120)
        }
        if (child.tag === 'input' || child.tag === 'button') {
          const type = child.attrs.get('type')?.trim()
          if (type) node.type = type
        }
        if (child.tag !== 'style' && child.tag !== 'script' && child.tag !== INSTANCE_TAG) {
          const nested = buildNodes(child)
          if (nested.length) node.children = nested
        }
        nodes.push(node)
      } else {
        nodes.push(...buildNodes(child))
      }
    }
    return nodes
  }

  return {
    lines,
    bytes,
    ...(title ? { title } : {}),
    ...(theme ? { theme } : {}),
    tokensUsed,
    componentsUsed,
    outline: buildNodes(root)
  }
}

export function extractFrameSection(html: string, options: ExtractSectionOptions): FrameSectionResult {
  const totalBytes = Buffer.byteLength(html, 'utf8')
  const starts = lineOffsets(html)
  const totalLines = starts.length
  const { selector, startLine, endLine } = options

  if (startLine !== undefined && (!Number.isInteger(startLine) || startLine < 1)) {
    throw new Error('start_line must be a positive integer')
  }
  if (endLine !== undefined && (!Number.isInteger(endLine) || endLine < 1)) {
    throw new Error('end_line must be a positive integer')
  }
  if (startLine !== undefined && endLine !== undefined && startLine > endLine) {
    throw new Error('start_line must be less than or equal to end_line')
  }

  const sliceByLines = (source: string, from?: number, to?: number): { html: string; startLine: number; endLine: number } => {
    const lineStartOffsets = lineOffsets(source)
    const count = lineStartOffsets.length
    if (count === 0) return { html: '', startLine: 0, endLine: 0 }
    const start = from ?? 1
    const end = Math.min(to ?? count, count)
    if (start > count) return { html: '', startLine: start, endLine: count }
    const startOffset = lineStartOffsets[start - 1]
    const rawEnd = end < count ? lineStartOffsets[end] : source.length
    let sliced = source.slice(startOffset, rawEnd)
    if (end < count) sliced = sliced.replace(/\r?\n$/, '')
    return { html: sliced, startLine: start, endLine: end }
  }

  if (selector !== undefined) {
    const trimmed = selector.trim()
    if (!trimmed) throw new Error('selector must be a non-empty CSS selector')
    const parsed = parseSelectorList(trimmed, true)
    if (!parsed) throw new Error(`Invalid CSS selector: ${selector}`)
    const { elements } = parseDom(html)
    const matched = elements.filter((el) => el.hasSourceTag && parsed.some((sel) => matchesComplex(el, sel)))
    const matchedSet = new Set(matched)
    const topLevel = matched.filter((el) => {
      for (let ancestor = el.parent; ancestor; ancestor = ancestor.parent) {
        if (matchedSet.has(ancestor)) return false
      }
      return true
    })
    if (!topLevel.length) {
      return { html: '', startLine: 0, endLine: 0, totalLines, totalBytes, matches: 0, selector: trimmed }
    }
    const combined = topLevel.map((el) => html.slice(el.startOffset, el.endOffset)).join('\n')
    if (startLine !== undefined || endLine !== undefined) {
      const sliced = sliceByLines(combined, startLine, endLine)
      return {
        html: sliced.html,
        startLine: sliced.startLine,
        endLine: sliced.endLine,
        totalLines,
        totalBytes,
        matches: topLevel.length,
        selector: trimmed
      }
    }
    return {
      html: combined,
      startLine: topLevel[0].startLine,
      endLine: topLevel.at(-1)!.endLine,
      totalLines,
      totalBytes,
      matches: topLevel.length,
      selector: trimmed
    }
  }

  const sliced = sliceByLines(html, startLine, endLine)
  return {
    html: sliced.html,
    startLine: sliced.startLine,
    endLine: sliced.endLine,
    totalLines,
    totalBytes
  }
}

export function inspectFrameHeadless(html: string, options: HeadlessInspectOptions): HeadlessInspectResult {
  const viewport = { width: Math.max(1, Math.round(options.width)), height: Math.max(1, Math.round(options.height)) }
  const library: Library = options.library ?? { tokens: emptyTokens(), components: new Map() }
  const maxProblems = options.maxProblems ?? 40
  const requestedSelectors = options.selectors ?? []
  const problems: HeadlessProblem[] = []

  const addProblem = (kind: string, selector: string | null, detail: string, line?: number): void => {
    if (problems.length >= maxProblems) return
    problems.push({ kind, selector, detail, ...(line !== undefined ? { line } : {}) })
  }

  const rawDom = parseDom(html)
  const rawTheme = findTheme(rawDom.elements)
  const componentsUsed = collectUsedComponents(rawDom.elements, library)

  for (const el of rawDom.elements) {
    if (el.tag === INSTANCE_TAG) {
      const name = el.attrs.get('component')?.trim() ?? ''
      if (!name) {
        addProblem('missing-component', selectorFor(el), '<anvil-use> is missing a component attribute.', el.startLine)
        continue
      }
      const component = library.components.get(name)
      if (!component) {
        addProblem('missing-component', selectorFor(el), `Component "${name}" does not exist.`, el.startLine)
        continue
      }
      const allowedSlots = new Set(component.slots)
      for (const child of el.children) {
        if (child.tag === 'template') {
          const slot = child.attrs.get('slot')?.trim()
          if (slot && !allowedSlots.has(slot)) {
            addProblem(
              'unknown-slot',
              selectorFor(el),
              `Component "${name}" has no slot "${slot}" (available: ${component.slots.join(', ') || 'none'}).`,
              child.startLine
            )
          }
        }
      }
      const hasDefaultContent = Boolean(ownTextOf(el)) || el.children.some((c) => c.tag !== 'template')
      if (hasDefaultContent && !allowedSlots.has('default')) {
        addProblem(
          'unknown-slot',
          selectorFor(el),
          `Component "${name}" has no default slot (available: ${component.slots.join(', ') || 'none'}).`,
          el.startLine
        )
      }
    } else if (el.attrs.has('data-anvil-missing-component')) {
      const name = el.attrs.get('data-anvil-missing-component') || '(none)'
      addProblem('missing-component', selectorFor(el), `Component "${name}" does not exist.`, el.startLine)
    }
  }

  const hasInstances = rawDom.elements.some((el) => el.tag === INSTANCE_TAG)
  let analysisHtml = html
  let componentStyles = ''
  if (hasInstances) {
    const expanded = expandInstances(html, library.components)
    analysisHtml = expanded.html
    componentStyles = [...expanded.used]
      .map((name) => library.components.get(name)?.style ?? '')
      .filter(Boolean)
      .join('\n')
  }

  const dom = hasInstances ? parseDom(analysisHtml) : rawDom
  const theme = findTheme(dom.elements) ?? rawTheme
  const tokensUsed = collectUsedTokens(`${analysisHtml}\n${componentStyles}`, library.tokens)

  const rules: CssRule[] = []
  const declaredCustomProps = new Set<string>()
  const reportedUndefinedTokens = new Set<string>()
  const styleValuesToValidate: Array<{ value: string; line?: number; selector: string | null }> = []
  let ruleOrder = 0

  const addStylesheet = (css: string, selector: string | null, line?: number): void => {
    const parsed = parseStylesheet(css, viewport, theme, ruleOrder)
    ruleOrder += parsed.rules.length
    rules.push(...parsed.rules)
    for (const prop of parsed.declaredCustomProps) declaredCustomProps.add(prop)
    for (const value of parsed.allValues) styleValuesToValidate.push({ value, line, selector })
    for (const imp of parsed.imports) {
      if (isExternalUrl(imp, false)) {
        addProblem('external-url', selector, `@import "${imp}" loads an external URL blocked by the sandbox.`, line)
      }
    }
    for (const ext of parsed.externalUrls) {
      addProblem('external-url', selector, `CSS url("${ext}") loads an external URL blocked by the sandbox.`, line)
    }
  }

  if (componentStyles) addStylesheet(componentStyles, null)

  for (const el of dom.elements) {
    if (el.tag === 'style') {
      addStylesheet(el.ownTexts.join(''), selectorFor(el), el.startLine)
    }
  }

  const seenIds = new Map<string, number>()

  for (const el of dom.elements) {
    const sel = selectorFor(el)
    const id = el.attrs.get('id')?.trim()
    if (id) {
      const firstLine = seenIds.get(id)
      if (firstLine !== undefined) {
        addProblem('duplicate-id', sel, `Duplicate id "${id}" (first defined on line ${firstLine}).`, el.startLine)
      } else {
        seenIds.set(id, el.startLine)
      }
    }

    if (el.tag === 'iframe') {
      const src = el.attrs.get('src')?.trim()
      addProblem('iframe-embed', sel, src ? `Frames cannot embed <iframe> (${src}).` : 'Frames cannot embed <iframe> elements.', el.startLine)
    }

    if (el.tag === 'img' && !el.attrs.has('alt') && el.attrs.get('aria-hidden') !== 'true') {
      addProblem('missing-alt', sel, '<img> is missing an alt attribute.', el.startLine)
    }

    const role = el.attrs.get('role')?.trim().toLowerCase()
    if ((EMPTY_INTERACTIVE_TAGS.has(el.tag) || (role !== undefined && EMPTY_INTERACTIVE_ROLES.has(role))) && el.attrs.get('aria-hidden') !== 'true') {
      if (!hasAccessibleLabel(el)) {
        addProblem('empty-interactive', sel, `<${el.tag}> has no visible text or accessible label.`, el.startLine)
      }
    }

    if (el.tag === 'script') {
      const src = el.attrs.get('src')?.trim()
      if (src) {
        if (isExternalUrl(src, false)) {
          addProblem('external-url', sel, `<script src="${src}"> loads an external URL blocked by the sandbox.`, el.startLine)
        }
      } else {
        const scriptType = (el.attrs.get('type') ?? '').trim().toLowerCase()
        const code = el.ownTexts.join('')
        if (JS_MIME_TYPES.has(scriptType) && code.trim()) {
          const syntaxError = checkInlineScriptSyntax(code, scriptType === 'module')
          if (syntaxError) {
            addProblem('script-syntax-error', sel, `Inline script syntax error: ${syntaxError}`, el.startLine)
          }
        }
      }
    }

    if (el.tag === 'link') {
      const href = el.attrs.get('href')?.trim()
      if (href && isExternalUrl(href, false)) {
        addProblem('external-url', sel, `<link href="${href}"> loads an external URL blocked by the sandbox.`, el.startLine)
      }
    }

    if (el.tag === 'img' || el.tag === 'source' || el.tag === 'video' || el.tag === 'audio' || el.tag === 'track') {
      const src = el.attrs.get('src')?.trim()
      if (src && isExternalUrl(src, true)) {
        addProblem('external-url', sel, `<${el.tag} src="${src}"> loads an external URL blocked by the sandbox.`, el.startLine)
      }
      const poster = el.attrs.get('poster')?.trim()
      if (poster && isExternalUrl(poster, true)) {
        addProblem('external-url', sel, `<${el.tag} poster="${poster}"> loads an external URL blocked by the sandbox.`, el.startLine)
      }
      const srcset = el.attrs.get('srcset')?.trim()
      if (srcset) {
        for (const candidate of srcset.split(',')) {
          const url = candidate.trim().split(/\s+/)[0]
          if (url && isExternalUrl(url, true)) {
            addProblem('external-url', sel, `<${el.tag} srcset> loads external URL "${url}" blocked by the sandbox.`, el.startLine)
          }
        }
      }
    }

    if (el.tag === 'embed' || el.tag === 'object') {
      const attr = el.tag === 'embed' ? 'src' : 'data'
      const target = el.attrs.get(attr)?.trim()
      if (target && isExternalUrl(target, false)) {
        addProblem('external-url', sel, `<${el.tag} ${attr}="${target}"> loads an external URL blocked by the sandbox.`, el.startLine)
      }
    }

    const inlineStyle = el.attrs.get('style')
    if (inlineStyle) {
      for (const decl of parseDeclarations(inlineStyle)) {
        if (decl.property.startsWith('--')) declaredCustomProps.add(decl.property)
      }
      for (const match of inlineStyle.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/gi)) {
        const target = (match[1] ?? match[2] ?? match[3] ?? '').trim()
        if (target && isExternalUrl(target, true)) {
          addProblem('external-url', sel, `Inline style url("${target}") loads an external URL blocked by the sandbox.`, el.startLine)
        }
      }
    }
  }

  const baseTokenProps = buildTokenCustomProps(library.tokens, theme)
  const knownTokenNames = new Set(Object.keys(library.tokens.tokens).map((name) => `--${name}`))

  const computedByElement = new Map<DomElement, ComputedStyle>()
  let rootFontSizePx = 16

  const computeTree = (el: DomElement, parentStyle: ComputedStyle | null): void => {
    const custom = new Map<string, string>(parentStyle ? parentStyle.custom : baseTokenProps)
    const localTheme = el.attrs.get('data-theme')?.trim()
    if (localTheme && library.tokens.themes[localTheme]) {
      for (const [key, value] of buildTokenCustomProps(library.tokens, localTheme)) {
        custom.set(key, value)
      }
    }

    const matchedEntries: Array<{ important: boolean; specificity: Specificity; order: number; declarations: CssDeclaration[] }> = []
    for (const rule of rules) {
      let best: Specificity | null = null
      for (const sel of rule.selectors) {
        if (matchesComplex(el, sel)) {
          if (!best || compareSpecificity(sel.specificity, best) > 0) best = sel.specificity
        }
      }
      if (best) {
        matchedEntries.push({ important: false, specificity: best, order: rule.order, declarations: rule.declarations })
      }
    }

    const inlineDecls = el.attrs.get('style') ? parseDeclarations(el.attrs.get('style')!) : []
    const normalDecls: Array<{ specificity: Specificity; order: number; decl: CssDeclaration }> = []
    const importantDecls: Array<{ specificity: Specificity; order: number; decl: CssDeclaration }> = []

    for (const entry of matchedEntries) {
      for (const decl of entry.declarations) {
        const target = decl.important ? importantDecls : normalDecls
        target.push({ specificity: entry.specificity, order: entry.order, decl })
      }
    }
    const inlineSpec: Specificity = [1_000_000, 0, 0]
    for (let i = 0; i < inlineDecls.length; i++) {
      const decl = inlineDecls[i]
      const target = decl.important ? importantDecls : normalDecls
      target.push({ specificity: inlineSpec, order: ruleOrder + i + 1, decl })
    }

    const sortEntries = (list: typeof normalDecls) =>
      list.sort((a, b) => compareSpecificity(a.specificity, b.specificity) || a.order - b.order)
    sortEntries(normalDecls)
    sortEntries(importantDecls)

    const allApplied = [...normalDecls, ...importantDecls]
    const rawProps = new Map<string, string>()

    for (const { decl } of allApplied) {
      if (decl.property.startsWith('--')) {
        custom.set(decl.property, decl.value)
      }
    }

    const missingVars = new Set<string>()
    for (const { decl } of allApplied) {
      if (decl.property.startsWith('--')) continue
      const resolved = resolveVarExpressions(decl.value, custom, missingVars)
      if (decl.property === 'font') {
        const expandedFont = parseFontShorthand(resolved)
        for (const [k, v] of Object.entries(expandedFont)) {
          if (v) rawProps.set(k, v)
        }
      } else {
        rawProps.set(decl.property, resolved)
      }
    }

    for (const attrName of ['fill', 'stroke']) {
      const val = el.attrs.get(attrName)
      if (val && /\bvar\s*\(/i.test(val)) {
        resolveVarExpressions(val, custom, missingVars)
      }
    }

    for (const varName of missingVars) {
      const key = `${selectorFor(el)}:${varName}`
      if (!reportedUndefinedTokens.has(varName) && !reportedUndefinedTokens.has(key)) {
        reportedUndefinedTokens.add(varName)
        addProblem('undefined-token', selectorFor(el), `Undefined CSS custom property ${varName}.`, el.startLine)
      }
    }

    const props = new Map<string, string>()
    if (parentStyle) {
      for (const inherited of INHERITED_PROPERTIES) {
        const inheritedVal = parentStyle.props.get(inherited)
        if (inheritedVal !== undefined) props.set(inherited, inheritedVal)
      }
    }
    for (const [prop, value] of rawProps) {
      if (value.toLowerCase() === 'inherit') {
        const inheritedVal = parentStyle?.props.get(prop)
        if (inheritedVal !== undefined) props.set(prop, inheritedVal)
      } else {
        props.set(prop, value)
      }
    }

    const parentFontSizePx = parentStyle?.fontSizePx ?? 16
    const explicitFontSize = rawProps.get('font-size')
    let fontSizePx = parentFontSizePx
    if (explicitFontSize && explicitFontSize.toLowerCase() !== 'inherit') {
      const parsed = resolveFontSizePx(explicitFontSize, parentFontSizePx, rootFontSizePx, viewport)
      if (parsed !== null) fontSizePx = parsed
    } else if (el.tag in UA_FONT_SIZE_EM && !explicitFontSize) {
      fontSizePx = parentFontSizePx * UA_FONT_SIZE_EM[el.tag]
    }
    if (el.tag === 'html') rootFontSizePx = fontSizePx

    const parentWeight = parentStyle?.fontWeight ?? 400
    const explicitWeight = rawProps.get('font-weight')
    let fontWeight = explicitWeight
      ? parseFontWeight(explicitWeight, parentWeight)
      : UA_BOLD_TAGS.has(el.tag) ? 700 : parentWeight

    let hasBackgroundImage = false
    let bgColor: Rgba | null = null
    const bgShorthand = rawProps.get('background')
    if (bgShorthand) {
      const extracted = extractBackgroundColor(bgShorthand)
      hasBackgroundImage = extracted.hasImage
      bgColor = extracted.color
    }
    const bgImage = rawProps.get('background-image')
    if (bgImage) {
      hasBackgroundImage = bgImage.trim().toLowerCase() !== 'none'
    }
    const bgColorDecl = rawProps.get('background-color')
    if (bgColorDecl) {
      bgColor = parseCssColor(bgColorDecl)
    }

    const colorStr = props.get('color')
    const fgColor: Rgba | null = colorStr ? parseCssColor(colorStr) : [0, 0, 0, 1]

    const display = props.get('display')?.trim().toLowerCase()
    const visibility = props.get('visibility')?.trim().toLowerCase()
    const opacity = rawProps.get('opacity') !== undefined ? Number(rawProps.get('opacity')) : 1
    const hidden = el.attrs.has('hidden') || display === 'none' || visibility === 'hidden' || (Number.isFinite(opacity) && opacity <= 0)
    const visible = (parentStyle ? parentStyle.visible : true) && !hidden && !NON_VISUAL_TAGS.has(el.tag)

    const computed: ComputedStyle = {
      props,
      custom,
      fontSizePx,
      fontWeight,
      hasBackgroundImage,
      bgColor,
      fgColor,
      visible
    }
    computedByElement.set(el, computed)

    for (const child of el.children) {
      if (child.tag === 'template') continue
      computeTree(child, computed)
    }
  }

  for (const child of dom.root.children) computeTree(child, null)

  for (const entry of styleValuesToValidate) {
    for (const call of extractVarCalls(entry.value)) {
      if (call.fallback !== undefined) continue
      if (!knownTokenNames.has(call.name) && !declaredCustomProps.has(call.name) && !reportedUndefinedTokens.has(call.name)) {
        reportedUndefinedTokens.add(call.name)
        addProblem('undefined-token', entry.selector, `Undefined CSS custom property ${call.name}.`, entry.line)
      }
    }
  }

  const effectiveBackground = (el: DomElement): Rgba | null => {
    const layers: Rgba[] = []
    for (let current: DomElement | null = el; current && current.tag !== '#document'; current = current.parent) {
      const style = computedByElement.get(current)
      if (!style) continue
      if (style.hasBackgroundImage) return null
      if (style.bgColor && style.bgColor[3] > 0) {
        layers.push(style.bgColor)
        if (style.bgColor[3] >= 0.99) break
      }
    }
    let result: Rgba = [255, 255, 255, 1]
    for (let i = layers.length - 1; i >= 0; i--) {
      result = compositeOver(layers[i], result)
    }
    return result
  }

  const body = dom.elements.find((el) => el.tag === 'body') ?? dom.root
  const bodyDescendants: DomElement[] = []
  const collectBody = (node: DomElement): void => {
    for (const child of node.children) {
      if (child.tag === 'template') continue
      bodyDescendants.push(child)
      collectBody(child)
    }
  }
  collectBody(body)

  for (const el of bodyDescendants) {
    if (el.foreign || el.attrs.has('data-anvil-missing-component')) continue
    const style = computedByElement.get(el)
    if (!style || !style.visible) continue
    const sel = selectorFor(el)

    const minWidthPx = parseStaticPixelWidth(style.props.get('min-width'))
    if (minWidthPx !== null && minWidthPx > viewport.width) {
      addProblem('fixed-width-overflow', sel, `min-width (${minWidthPx}px) exceeds frame width (${viewport.width}px).`, el.startLine)
    } else {
      const widthPx = parseStaticPixelWidth(style.props.get('width'))
      const maxWidthRaw = style.props.get('max-width')?.trim().toLowerCase()
      const maxWidthPx = parseStaticPixelWidth(maxWidthRaw)
      const constrained = maxWidthRaw === '100%' || (maxWidthPx !== null && maxWidthPx <= viewport.width)
      if (widthPx !== null && widthPx > viewport.width && !constrained) {
        addProblem('fixed-width-overflow', sel, `width (${widthPx}px) exceeds frame width (${viewport.width}px).`, el.startLine)
      } else if (widthPx === null && !constrained && (el.tag === 'img' || el.tag === 'table' || el.tag === 'canvas' || el.tag === 'svg')) {
        const attrWidth = Number(el.attrs.get('width'))
        if (Number.isFinite(attrWidth) && attrWidth > viewport.width && !style.props.has('width')) {
          addProblem('fixed-width-overflow', sel, `width attribute (${attrWidth}px) exceeds frame width (${viewport.width}px).`, el.startLine)
        }
      }
    }

    if (!ownTextOf(el)) continue

    if (style.fontSizePx > 0 && style.fontSizePx < 11) {
      const formatted = Number.isInteger(style.fontSizePx) ? `${style.fontSizePx}px` : `${Number(style.fontSizePx.toFixed(2))}px`
      addProblem('small-text', sel, `${formatted} text is hard to read (below 11px).`, el.startLine)
    }

    if (style.fgColor) {
      const behind = effectiveBackground(el)
      if (behind) {
        const fg = style.fgColor[3] < 0.99 ? compositeOver(style.fgColor, behind) : style.fgColor
        const ratio = contrastRatio(fg, behind)
        const large = style.fontSizePx >= 24 || (style.fontSizePx >= 18.66 && style.fontWeight >= 700)
        const threshold = large ? 3 : 4.5
        if (ratio < threshold) {
          addProblem(
            'low-contrast',
            sel,
            `Contrast ${ratio.toFixed(2)}:1 (${rgbaToHex(fg)} on ${rgbaToHex(behind)}) is below ${threshold}:1.`,
            el.startLine
          )
        }
      }
    }
  }

  const describe = (el: DomElement, detailed: boolean): CompactElementDescriptor => {
    const computed = computedByElement.get(el)
    const text = collapseText(el.allText)
    const component = el.attrs.get('data-anvil-component') ?? (el.tag === INSTANCE_TAG ? el.attrs.get('component') : undefined)
    const style = computed ? buildCompactStyle(computed, detailed) : undefined
    return {
      selector: selectorFor(el),
      tag: el.tag,
      ...(el.hasSourceTag ? { line: el.startLine } : {}),
      ...(text ? { text } : {}),
      ...(component ? { component } : {}),
      ...(style ? { style } : {})
    }
  }

  const elements: CompactElementDescriptor[] = requestedSelectors.length
    ? requestedSelectors.flatMap((selector): CompactElementDescriptor[] => {
      const parsed = parseSelectorList(selector, true)
      if (!parsed) return [{ selector, tag: '', error: 'Invalid selector' }]
      return dom.elements
        .filter((el) => el.hasSourceTag && parsed.some((sel) => matchesComplex(el, sel)))
        .slice(0, 20)
        .map((el) => describe(el, true))
    })
    : bodyDescendants
      .filter((el) => DEFAULT_ELEMENT_TAGS.has(el.tag) && computedByElement.get(el)?.visible)
      .slice(0, 60)
      .map((el) => describe(el, false))

  return {
    mode: 'headless',
    viewport,
    ...(theme ? { theme } : {}),
    tokensUsed,
    componentsUsed,
    problems,
    elements
  }
}
