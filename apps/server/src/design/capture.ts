function serializePage(): string {
  const PROPERTIES = ['display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'box-sizing', 'width', 'height', 'min-width', 'min-height',
    'max-width', 'max-height', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom',
    'padding-left', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius', 'flex-direction', 'flex-wrap', 'flex-grow',
    'flex-shrink', 'flex-basis', 'justify-content', 'align-items', 'align-self', 'align-content', 'gap', 'grid-template-columns',
    'grid-template-rows', 'grid-column', 'grid-row', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'text-align', 'text-transform', 'text-decoration-line', 'white-space', 'color', 'background-color', 'background-image', 'box-shadow',
    'opacity', 'overflow-x', 'overflow-y', 'transform', 'object-fit', 'vertical-align', 'list-style-type', 'cursor', 'visibility']
  const INHERITED = new Set(['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align',
    'text-transform', 'white-space', 'color', 'list-style-type', 'cursor', 'visibility'])
  const SKIP = new Set(['SCRIPT', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'STYLE', 'BASE', 'TITLE', 'HEAD'])
  const REPLACED = new Set(['img', 'video', 'canvas', 'iframe', 'picture', 'object', 'embed'])
  const VOID = new Set(['input', 'br', 'hr', 'wbr', 'area', 'col', 'source', 'track'])
  const KEEP = ['id', 'href', 'alt', 'title', 'type', 'placeholder', 'aria-label', 'role', 'colspan', 'rowspan', 'checked', 'disabled', 'viewBox']
  const MAX_LENGTH = 3_000_000
  const escapeText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const escapeAttribute = (value: string): string => escapeText(value).replace(/"/g, '&quot;')

  const scratch = document.createElement('iframe')
  scratch.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden'
  document.documentElement.appendChild(scratch)
  const defaults = new Map<string, Map<string, string>>()
  const defaultsFor = (tag: string): Map<string, string> => {
    let values = defaults.get(tag)
    if (!values) {
      const blank = scratch.contentDocument!
      const element = blank.createElement(tag)
      if (tag === 'a') element.setAttribute('href', '#')
      blank.body.appendChild(element)
      const style = scratch.contentWindow!.getComputedStyle(element)
      values = new Map(PROPERTIES.map((property) => [property, style.getPropertyValue(property)]))
      element.remove()
      defaults.set(tag, values)
    }
    return values
  }

  const walk = (node: Node, parent: CSSStyleDeclaration): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent ?? '')
    if (!(node instanceof Element) || SKIP.has(node.tagName) || node === scratch) return ''
    const style = getComputedStyle(node)
    if (style.display === 'none') return ''
    const tag = node.tagName.toLowerCase()
    const base = defaultsFor(tag)
    const declarations = PROPERTIES.flatMap((property) => {
      const value = style.getPropertyValue(property)
      if (!value || value === (INHERITED.has(property) ? parent.getPropertyValue(property) : base.get(property))) return []
      if (property === 'background-image' && value.includes('url(')) return base.get(property) === 'none' ? [] : ['background-image:none']
      return [`${property}:${value}`]
    })
    const styled = (extra: string[] = []): string => {
      const all = [...declarations, ...extra]
      return all.length ? ` style="${escapeAttribute(all.join(';'))}"` : ''
    }
    if (tag === 'svg') {
      const copy = node.cloneNode(true) as Element
      copy.setAttribute('style', `${copy.getAttribute('style') ?? ''};width:${style.width};height:${style.height};color:${style.color}`)
      return copy.outerHTML
    }
    if (REPLACED.has(tag)) {
      const label = node.getAttribute('alt') || node.getAttribute('title') || tag
      const display = style.display.startsWith('inline') ? 'inline-block' : style.display
      return `<div data-anvil-placeholder="${tag}" title="${escapeAttribute(label)}"${styled([`display:${display}`, `width:${style.width}`, `height:${style.height}`, 'background-color:#e5e7eb'])}></div>`
    }
    const attributes = KEEP.flatMap((name) => {
      if (!node.hasAttribute(name)) return []
      const value = name === 'href' && node instanceof HTMLAnchorElement ? node.href : node.getAttribute(name)!
      return [` ${name}="${escapeAttribute(value)}"`]
    })
    if (node instanceof HTMLInputElement && node.value) attributes.push(` value="${escapeAttribute(node.value)}"`)
    if (VOID.has(tag)) return `<${tag}${attributes.join('')}${styled()}>`
    const children = node instanceof HTMLTextAreaElement
      ? escapeText(node.value)
      : Array.from(node.childNodes).map((child) => walk(child, style)).join('')
    return `<${tag}${attributes.join('')}${styled()}>${children}</${tag}>`
  }

  try {
    const root = getComputedStyle(document.documentElement)
    const background = root.backgroundColor !== 'rgba(0, 0, 0, 0)' ? ` style="background-color:${root.backgroundColor}"` : ''
    const html = `<!doctype html>\n<html${document.documentElement.lang ? ` lang="${escapeAttribute(document.documentElement.lang)}"` : ''}${background}><head><meta charset="utf-8"><title>${escapeText(document.title)}</title></head>${walk(document.body, root)}</html>\n`
    if (html.length > MAX_LENGTH) throw new Error('The page is too large to capture')
    return html
  } finally {
    scratch.remove()
  }
}

export function captureScript(): string {
  return `(${serializePage.toString()})()`
}
