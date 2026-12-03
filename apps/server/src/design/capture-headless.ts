import { parse, type DefaultTreeAdapterTypes } from 'parse5'

export interface HeadlessCaptureOptions {
  width?: number
  height?: number
  timeoutMs?: number
  maxHtmlBytes?: number
  maxStylesheetBytes?: number
  maxTotalStylesheetBytes?: number
  maxStylesheets?: number
  maxOutputLength?: number
  maxRedirects?: number
  fetch?: typeof fetch
}

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_HTML_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_STYLESHEET_BYTES = 512 * 1024
const DEFAULT_MAX_TOTAL_STYLESHEET_BYTES = 1_500_000
const DEFAULT_MAX_STYLESHEETS = 12
const DEFAULT_MAX_OUTPUT_LENGTH = 3_000_000
const DEFAULT_MAX_REDIRECTS = 5

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const STRIPPED_TAGS = new Set(['script', 'noscript', 'template', 'style', 'link', 'meta', 'base', 'title', 'head', 'source', 'track', 'param'])
const MEDIA_TAGS = new Set(['img', 'picture', 'video', 'audio', 'iframe', 'canvas', 'object', 'embed'])
const VOID_TAGS = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'wbr'])
const BOOLEAN_ATTRS = new Set(['checked', 'disabled', 'readonly', 'selected', 'multiple', 'hidden', 'open', 'required'])
const STRIPPED_ATTRS = new Set(['srcdoc', 'formaction', 'ping', 'nonce', 'integrity', 'crossorigin', 'referrerpolicy', 'srcset', 'poster', 'autoplay'])
const SAFE_HTML_ATTRS = new Set([
  'id', 'class', 'style', 'role', 'title', 'lang', 'dir', 'type', 'name', 'value',
  'placeholder', 'checked', 'disabled', 'readonly', 'selected', 'multiple', 'rows', 'cols',
  'colspan', 'rowspan', 'for', 'tabindex', 'hidden', 'open', 'min', 'max', 'step',
  'alt', 'href', 'width', 'height', 'required', 'start', 'reversed', 'datetime', 'cite', 'scope', 'headers'
])
const PLACEHOLDER_STYLE = '[data-anvil-placeholder]{display:inline-block;background-color:#e5e7eb;min-width:24px;min-height:24px;box-sizing:border-box}'

type ElementNode = DefaultTreeAdapterTypes.Element
type ChildNode = DefaultTreeAdapterTypes.ChildNode

interface StyleSlot {
  kind: 'inline' | 'link'
  css?: string
  url?: URL
  media?: string
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;')
}

function parseHttpUrl(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('url must be an absolute http or https URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('url must be an absolute http or https URL')
  }
  return parsed
}

function isElement(node: ChildNode): node is ElementNode {
  return 'tagName' in node
}

function attrMap(element: ElementNode): Map<string, string> {
  const result = new Map<string, string>()
  for (const attr of element.attrs) {
    const key = attr.name.toLowerCase()
    if (!result.has(key)) result.set(key, attr.value)
  }
  return result
}

function textContent(node: ElementNode): string {
  let out = ''
  for (const child of node.childNodes) {
    if (child.nodeName === '#text' && 'value' in child) out += child.value
    else if (isElement(child)) out += textContent(child)
  }
  return out
}

function isSafeCssUrl(raw: string): boolean {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '').trim()
  return trimmed.startsWith('#') || /^data:/i.test(trimmed)
}

function sanitizeCssUrls(css: string): string {
  return css.replace(/url\(\s*([^)]*?)\s*\)/gi, (match, inner: string) => isSafeCssUrl(inner) ? match : 'none')
}

function sanitizeCss(css: string): string {
  let result = css
  result = result.replace(/@import\b[^;{}]*(?:;|$)/gi, '')
  result = result.replace(/@font-face\s*\{[^{}]*\}/gi, (block) => /url\(\s*['"]?\s*data:/i.test(block) ? block : '')
  result = sanitizeCssUrls(result)
  result = result.replace(/expression\s*\([^)]*\)/gi, 'none')
  result = result.replace(/-moz-binding\s*:[^;{}]+/gi, '')
  result = result.replace(/<\/style/gi, '<\\/style')
  return result.trim()
}

function sanitizeInlineStyle(style: string): string {
  return sanitizeCssUrls(style)
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/-moz-binding\s*:[^;]+/gi, '')
    .trim()
}

function isDataImage(value: string | undefined): boolean {
  return typeof value === 'string' && /^data:image\/[a-z0-9.+-]+/i.test(value.trim())
}

function isPrintMedia(media: string | undefined): boolean {
  return typeof media === 'string' && media.trim().toLowerCase() === 'print'
}

function parseDimension(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return `${trimmed}px`
  if (/^\d+(?:\.\d+)?(?:px|%|em|rem|vw|vh)$/.test(trimmed)) return trimmed
  return undefined
}

async function readLimitedText(response: Response, maxBytes: number, signal: AbortSignal): Promise<{ text: string; bytes: number }> {
  if (signal.aborted) throw new Error('Request timed out')
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw new Error('Response exceeds maximum capture size')
    }
  }
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (signal.aborted) throw new Error('Request timed out')
    if (buffer.byteLength > maxBytes) throw new Error('Response exceeds maximum capture size')
    return { text: new TextDecoder('utf-8').decode(buffer), bytes: buffer.byteLength }
  }
  const reader = response.body.getReader()
  const onAbort = (): void => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', onAbort, { once: true })
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (signal.aborted) throw new Error('Request timed out')
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('Response exceeds maximum capture size')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (signal.aborted) throw new Error('Request timed out')
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { text: new TextDecoder('utf-8').decode(combined), bytes: total }
}

async function fetchWithLimits(
  startUrl: URL,
  deadline: number,
  maxBytes: number,
  maxRedirects: number,
  fetchFn: typeof fetch,
  accept: string,
  allowContentType: (contentType: string) => boolean
): Promise<{ text: string; bytes: number; finalUrl: URL }> {
  let current = startUrl
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Request timed out')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remaining)
    try {
      let response: Response
      try {
        response = await fetchFn(current.href, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: { accept }
        })
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          throw new Error('Request timed out')
        }
        throw error
      }
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => {})
        if (!location) throw new Error(`HTTP ${response.status}`)
        if (redirects === maxRedirects) throw new Error('Too many redirects')
        let next: URL
        try {
          next = new URL(location, current)
        } catch {
          throw new Error('Invalid redirect URL')
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new Error('Redirect target must be an http or https URL')
        }
        current = next
        continue
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new Error(`HTTP ${response.status}`)
      }
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (contentType && !allowContentType(contentType)) {
        await response.body?.cancel().catch(() => {})
        throw new Error(`Unsupported content type: ${contentType}`)
      }
      const { text, bytes } = await readLimitedText(response, maxBytes, controller.signal)
      return { text, bytes, finalUrl: current }
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error('Too many redirects')
}

function findDirectChild(parent: ElementNode | DefaultTreeAdapterTypes.Document, tag: string): ElementNode | undefined {
  for (const child of parent.childNodes) {
    if (isElement(child) && child.tagName.toLowerCase() === tag) return child
  }
  return undefined
}

function findDescendant(parent: ElementNode, tag: string): ElementNode | undefined {
  for (const child of parent.childNodes) {
    if (!isElement(child)) continue
    if (child.tagName.toLowerCase() === tag) return child
    const nested = findDescendant(child, tag)
    if (nested) return nested
  }
  return undefined
}

function renderPlaceholder(tag: string, source: ElementNode, fallback?: ElementNode): string {
  const attrs = attrMap(source)
  const inner = fallback ? attrMap(fallback) : undefined
  const label = attrs.get('alt') || inner?.get('alt') || attrs.get('title') || inner?.get('title') || attrs.get('aria-label') || inner?.get('aria-label') || tag
  const id = attrs.get('id') || inner?.get('id')
  const className = [attrs.get('class'), inner?.get('class')].filter(Boolean).join(' ').trim()
  const role = attrs.get('role') || inner?.get('role')
  const width = parseDimension(attrs.get('width') ?? inner?.get('width'))
  const height = parseDimension(attrs.get('height') ?? inner?.get('height'))
  const existingStyle = sanitizeInlineStyle([attrs.get('style'), inner?.get('style')].filter(Boolean).join(';'))
  const styleParts: string[] = []
  if (width && !/(?:^|;)\s*width\s*:/i.test(existingStyle)) styleParts.push(`width:${width}`)
  if (height && !/(?:^|;)\s*height\s*:/i.test(existingStyle)) styleParts.push(`height:${height}`)
  if (existingStyle) styleParts.push(existingStyle)
  const parts = [`data-anvil-placeholder="${escapeAttribute(tag)}"`, `title="${escapeAttribute(label)}"`]
  if (id) parts.push(`id="${escapeAttribute(id)}"`)
  if (className) parts.push(`class="${escapeAttribute(className)}"`)
  if (role) parts.push(`role="${escapeAttribute(role)}"`)
  if (styleParts.length) parts.push(`style="${escapeAttribute(styleParts.join(';'))}"`)
  return `<div ${parts.join(' ')}></div>`
}

function sanitizeHref(raw: string, baseUrl: URL): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('#')) return trimmed
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) return '#'
  if (/^(?:mailto|tel):/i.test(trimmed)) return trimmed
  try {
    const resolved = new URL(trimmed, baseUrl)
    return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.href : '#'
  } catch {
    return undefined
  }
}

function serializeSvgElement(element: ElementNode): string {
  const tag = element.tagName
  const lower = tag.toLowerCase()
  if (lower === 'script' || lower === 'style') return ''
  if (lower === 'image') {
    const attrs = attrMap(element)
    const href = attrs.get('href') ?? attrs.get('xlink:href')
    if (href && !isDataImage(href)) {
      const width = attrs.get('width')
      const height = attrs.get('height')
      const x = attrs.get('x')
      const y = attrs.get('y')
      const parts = ['fill="#e5e7eb"']
      if (x) parts.push(`x="${escapeAttribute(x)}"`)
      if (y) parts.push(`y="${escapeAttribute(y)}"`)
      if (width) parts.push(`width="${escapeAttribute(width)}"`)
      if (height) parts.push(`height="${escapeAttribute(height)}"`)
      return `<rect ${parts.join(' ')}></rect>`
    }
  }
  const attrs: string[] = []
  for (const attr of element.attrs) {
    const name = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name
    const lowerName = name.toLowerCase()
    if (/^on[a-z]/i.test(lowerName) || STRIPPED_ATTRS.has(lowerName)) continue
    if (lowerName === 'href' || lowerName === 'xlink:href') {
      const value = attr.value.trim()
      if (!value.startsWith('#') && !isDataImage(value)) continue
    }
    if (lowerName === 'style') {
      const cleaned = sanitizeInlineStyle(attr.value)
      if (cleaned) attrs.push(` style="${escapeAttribute(cleaned)}"`)
      continue
    }
    attrs.push(` ${name}="${escapeAttribute(attr.value)}"`)
  }
  let children = ''
  for (const child of element.childNodes) {
    if (child.nodeName === '#text' && 'value' in child) children += escapeText(child.value)
    else if (isElement(child)) children += serializeSvgElement(child)
  }
  return `<${tag}${attrs.join('')}>${children}</${tag}>`
}

function serializeNode(node: ChildNode, baseUrl: URL): string {
  if (node.nodeName === '#text' && 'value' in node) return escapeText(node.value)
  if (!isElement(node)) return ''
  const tag = node.tagName.toLowerCase()
  if (STRIPPED_TAGS.has(tag)) return ''
  if (tag === 'svg') return serializeSvgElement(node)
  if (tag === 'picture') return renderPlaceholder('picture', node, findDescendant(node, 'img'))
  if (tag === 'img') {
    const attrs = attrMap(node)
    const src = attrs.get('src')
    if (!isDataImage(src)) return renderPlaceholder('img', node)
    const kept: string[] = [` src="${escapeAttribute(src!.trim())}"`]
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase()
      if (name === 'src' || /^on[a-z]/i.test(name) || STRIPPED_ATTRS.has(name)) continue
      if (name === 'style') {
        const cleaned = sanitizeInlineStyle(attr.value)
        if (cleaned) kept.push(` style="${escapeAttribute(cleaned)}"`)
        continue
      }
      if (SAFE_HTML_ATTRS.has(name) || name.startsWith('aria-') || name.startsWith('data-')) {
        kept.push(` ${name}="${escapeAttribute(attr.value)}"`)
      }
    }
    return `<img${kept.join('')}>`
  }
  if (MEDIA_TAGS.has(tag)) return renderPlaceholder(tag, node)
  const attrs: string[] = []
  for (const attr of node.attrs) {
    const name = attr.name.toLowerCase()
    if (/^on[a-z]/i.test(name) || STRIPPED_ATTRS.has(name)) continue
    if (name === 'style') {
      const cleaned = sanitizeInlineStyle(attr.value)
      if (cleaned) attrs.push(` style="${escapeAttribute(cleaned)}"`)
      continue
    }
    if (name === 'href') {
      const safe = sanitizeHref(attr.value, baseUrl)
      if (safe !== undefined) attrs.push(` href="${escapeAttribute(safe)}"`)
      continue
    }
    if (!SAFE_HTML_ATTRS.has(name) && !name.startsWith('aria-') && !name.startsWith('data-')) continue
    if (BOOLEAN_ATTRS.has(name) && attr.value === '') {
      attrs.push(` ${name}`)
    } else {
      attrs.push(` ${name}="${escapeAttribute(attr.value)}"`)
    }
  }
  if (VOID_TAGS.has(tag)) return `<${tag}${attrs.join('')}>`
  let children = ''
  for (const child of node.childNodes) children += serializeNode(child, baseUrl)
  return `<${tag}${attrs.join('')}>${children}</${tag}>`
}

function serializeRootAttrs(element: ElementNode | undefined, allowed: string[]): string {
  if (!element) return ''
  const attrs = attrMap(element)
  const out: string[] = []
  for (const name of allowed) {
    const value = attrs.get(name)
    if (value === undefined) continue
    if (name === 'style') {
      const cleaned = sanitizeInlineStyle(value)
      if (cleaned) out.push(` style="${escapeAttribute(cleaned)}"`)
      continue
    }
    if (value) out.push(` ${name}="${escapeAttribute(value)}"`)
  }
  for (const [name, value] of attrs) {
    if (name.startsWith('data-') && !allowed.includes(name)) {
      out.push(` ${name}="${escapeAttribute(value)}"`)
    }
  }
  return out.join('')
}

export async function capturePageHeadless(url: string, options: HeadlessCaptureOptions = {}): Promise<string> {
  const startUrl = parseHttpUrl(url)
  const fetchFn = options.fetch ?? fetch
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const maxHtmlBytes = Math.max(1, options.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES)
  const maxStylesheetBytes = Math.max(1, options.maxStylesheetBytes ?? DEFAULT_MAX_STYLESHEET_BYTES)
  const maxTotalStylesheetBytes = Math.max(0, options.maxTotalStylesheetBytes ?? DEFAULT_MAX_TOTAL_STYLESHEET_BYTES)
  const maxStylesheets = Math.max(0, options.maxStylesheets ?? DEFAULT_MAX_STYLESHEETS)
  const maxOutputLength = Math.max(1, options.maxOutputLength ?? DEFAULT_MAX_OUTPUT_LENGTH)
  const maxRedirects = Math.max(0, options.maxRedirects ?? DEFAULT_MAX_REDIRECTS)
  const deadline = Date.now() + timeoutMs

  const { text: rawHtml, finalUrl } = await fetchWithLimits(
    startUrl,
    deadline,
    maxHtmlBytes,
    maxRedirects,
    fetchFn,
    'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
    (type) => type === 'text/html' || type === 'application/xhtml+xml' || type === 'text/plain'
  )

  const document = parse(rawHtml)
  const htmlElement = findDirectChild(document, 'html')
  const headElement = htmlElement ? findDirectChild(htmlElement, 'head') : undefined
  const bodyElement = htmlElement ? findDirectChild(htmlElement, 'body') : undefined

  let effectiveBase = finalUrl
  if (headElement) {
    const baseElement = findDescendant(headElement, 'base')
    const baseHref = baseElement ? attrMap(baseElement).get('href') : undefined
    if (baseHref) {
      try {
        const resolvedBase = new URL(baseHref, finalUrl)
        if (resolvedBase.protocol === 'http:' || resolvedBase.protocol === 'https:') effectiveBase = resolvedBase
      } catch {}
    }
  }

  let title = ''
  const styleSlots: StyleSlot[] = []
  const seenStylesheets = new Set<string>()
  let linkedCount = 0

  const collectStyles = (nodes: ChildNode[]): void => {
    for (const node of nodes) {
      if (!isElement(node)) continue
      const tag = node.tagName.toLowerCase()
      if (tag === 'script' || tag === 'noscript' || tag === 'template') continue
      if (tag === 'title' && !title) {
        title = textContent(node).replace(/\s+/g, ' ').trim()
        continue
      }
      if (tag === 'style') {
        const media = attrMap(node).get('media')?.trim()
        if (!isPrintMedia(media)) {
          const css = textContent(node)
          if (css.trim()) styleSlots.push({ kind: 'inline', css, media })
        }
        continue
      }
      if (tag === 'link') {
        const attrs = attrMap(node)
        const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const href = attrs.get('href')?.trim()
        const media = attrs.get('media')?.trim()
        if (rel.includes('stylesheet') && href && !isPrintMedia(media) && linkedCount < maxStylesheets) {
          try {
            const resolved = new URL(href, effectiveBase)
            if ((resolved.protocol === 'http:' || resolved.protocol === 'https:') && !seenStylesheets.has(resolved.href)) {
              seenStylesheets.add(resolved.href)
              linkedCount++
              styleSlots.push({ kind: 'link', url: resolved, media })
            }
          } catch {}
        }
        continue
      }
      collectStyles(node.childNodes)
    }
  }
  collectStyles(htmlElement ? htmlElement.childNodes : document.childNodes)

  let remainingCssBytes = maxTotalStylesheetBytes
  const cssBlocks: string[] = []
  for (const slot of styleSlots) {
    let rawCss: string | undefined
    if (slot.kind === 'inline') {
      rawCss = slot.css
    } else if (slot.url && remainingCssBytes > 0 && deadline > Date.now()) {
      const limit = Math.min(maxStylesheetBytes, remainingCssBytes)
      try {
        const fetched = await fetchWithLimits(
          slot.url,
          deadline,
          limit,
          maxRedirects,
          fetchFn,
          'text/css,*/*;q=0.1',
          (type) => type === 'text/css' || type === 'text/plain'
        )
        remainingCssBytes = Math.max(0, remainingCssBytes - fetched.bytes)
        rawCss = fetched.text
      } catch {
        rawCss = undefined
      }
    }
    if (!rawCss) continue
    const cleaned = sanitizeCss(rawCss)
    if (!cleaned) continue
    const media = slot.media?.trim()
    if (media && !/^(?:all|screen)$/i.test(media) && /^[a-z0-9\s(),.:/-]+$/i.test(media)) {
      cssBlocks.push(`@media ${media} {\n${cleaned}\n}`)
    } else {
      cssBlocks.push(cleaned)
    }
  }

  const pageTitle = title || `${finalUrl.host}${finalUrl.pathname === '/' ? '' : finalUrl.pathname}`
  const htmlAttrs = serializeRootAttrs(htmlElement, ['lang', 'dir', 'class', 'style'])
  const bodyAttrs = serializeRootAttrs(bodyElement, ['id', 'class', 'style', 'dir'])
  const bodyChildren = bodyElement ? bodyElement.childNodes.map((child) => serializeNode(child, effectiveBase)).join('') : ''
  const stylesTag = cssBlocks.length ? `<style data-anvil-captured-css>\n${cssBlocks.join('\n')}\n</style>` : ''
  const output = `<!doctype html>\n<html${htmlAttrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeText(pageTitle)}</title><style data-anvil-capture-placeholders>${PLACEHOLDER_STYLE}</style>${stylesTag}</head><body${bodyAttrs}>${bodyChildren}</body></html>\n`

  if (output.length > maxOutputLength) throw new Error('The page is too large to capture')
  return output
}
