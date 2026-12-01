function frameRuntime(): void {
  const still = new CSSStyleSheet()
  still.replaceSync('*, *::before, *::after { transition: none !important }')
  const inert = new CSSStyleSheet()
  inert.replaceSync('iframe, embed, object { pointer-events: none !important }')
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, inert]
  const replacedWhole = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'TEMPLATE', 'svg'])

  const executable = (script: HTMLScriptElement): boolean =>
    !script.type || script.type === 'module' || /^(text|application)\/(java|ecma)script$/i.test(script.type)
  const revive = (script: HTMLScriptElement): HTMLScriptElement => {
    const fresh = document.createElement('script')
    for (const { name, value } of Array.from(script.attributes)) fresh.setAttribute(name, value)
    fresh.textContent = script.textContent
    return fresh
  }
  const adopt = (node: Node): Node => {
    const copy = document.importNode(node, true)
    if (copy instanceof HTMLScriptElement) return executable(copy) ? revive(copy) : copy
    if (copy instanceof Element) {
      for (const script of Array.from(copy.querySelectorAll('script'))) if (executable(script)) script.replaceWith(revive(script))
    }
    return copy
  }
  const syncAttributes = (current: Element, next: Element): void => {
    for (const { name } of Array.from(current.attributes)) if (!next.hasAttribute(name)) current.removeAttribute(name)
    for (const { name, value } of Array.from(next.attributes)) if (current.getAttribute(name) !== value) current.setAttribute(name, value)
  }
  const morphChildren = (current: Node, next: Node): void => {
    const before = Array.from(current.childNodes)
    const after = Array.from(next.childNodes)
    after.forEach((node, index) => {
      const existing = before[index]
      if (!existing) current.appendChild(adopt(node))
      else if (existing.nodeType !== node.nodeType || existing.nodeName !== node.nodeName) current.replaceChild(adopt(node), existing)
      else morph(existing, node)
    })
    for (const node of before.slice(after.length)) node.remove()
  }
  const morph = (current: Node, next: Node): void => {
    if (!(current instanceof Element) || !(next instanceof Element)) {
      if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue
      return
    }
    if (replacedWhole.has(current.nodeName)) {
      if (!current.isEqualNode(next)) current.replaceWith(adopt(next))
      return
    }
    syncAttributes(current, next)
    morphChildren(current, next)
  }

  const pointer = new CSSStyleSheet()
  pointer.replaceSync('*, *::before, *::after { cursor: crosshair !important }')
  let pointing = false
  let hovered: Element | null = null
  let selectors: string[] = []
  const selectorFor = (element: Element): string => {
    const parts: string[] = []
    let current: Element | null = element
    while (current && current !== document.documentElement) {
      if (current.id) {
        parts.unshift(`#${CSS.escape(current.id)}`)
        break
      }
      const node: Element = current
      const siblings = node.parentElement ? Array.from(node.parentElement.children).filter((child) => child.tagName === node.tagName) : []
      parts.unshift(siblings.length > 1 ? `${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})` : node.tagName.toLowerCase())
      current = node.parentElement
    }
    return parts.join(' > ')
  }
  const box = (element: Element) => {
    const rect = element.getBoundingClientRect()
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
  }
  const resolve = (selector: string): Element | null => {
    try { return document.querySelector(selector) } catch { return null }
  }
  let reportPending = false
  const report = (additive?: boolean): void => {
    if (reportPending && additive === undefined) return
    reportPending = true
    requestAnimationFrame(() => {
      reportPending = false
      const selected = selectors.map((selector) => [selector, resolve(selector)] as const).filter((entry): entry is readonly [string, Element] => entry[1] !== null)
      window.parent.postMessage({
        type: 'anvil:pointer',
        additive: additive ?? true,
        hover: pointing && hovered?.isConnected ? box(hovered) : null,
        selected: selected.map(([selector, element]) => ({
          selector, tag: element.tagName.toLowerCase(), box: box(element),
          text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
          html: element.outerHTML.slice(0, 2_000)
        }))
      }, '*')
    })
  }
  const target = (event: Event): Element | null => {
    const element = event.target instanceof Element ? event.target : null
    return element && element !== document.documentElement && element !== document.body ? element : null
  }
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'submit', 'auxclick', 'dblclick'] as const) {
    window.addEventListener(type, (event) => { if (pointing) { event.preventDefault(); event.stopPropagation() } }, true)
  }
  window.addEventListener('pointermove', (event) => {
    if (!pointing || target(event) === hovered) return
    hovered = target(event)
    report()
  }, true)
  window.addEventListener('click', (event) => {
    if (!pointing) return
    event.preventDefault()
    event.stopPropagation()
    const element = target(event)
    if (!element) return
    const selector = selectorFor(element)
    if (event.shiftKey) selectors = selectors.includes(selector) ? selectors.filter((entry) => entry !== selector) : [...selectors, selector]
    else selectors = [selector]
    report(event.shiftKey)
  }, true)
  window.addEventListener('scroll', () => { if (selectors.length || hovered) report() }, true)
  window.addEventListener('wheel', (event) => {
    event.preventDefault()
    const { deltaX, deltaY, deltaMode, clientX, clientY, ctrlKey, metaKey } = event
    window.parent.postMessage({ type: 'anvil:wheel', deltaX, deltaY, deltaMode, clientX, clientY, ctrlKey, metaKey }, '*')
  }, { passive: false })
  window.addEventListener('resize', () => { if (selectors.length) report() })

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return
    const data = event.data as { type?: unknown; html?: unknown; base?: unknown; pointing?: unknown; selectors?: unknown } | null
    if (data?.type === 'anvil:mode') {
      pointing = data.pointing === true
      hovered = null
      document.adoptedStyleSheets = pointing
        ? [...document.adoptedStyleSheets.filter((sheet) => sheet !== pointer), pointer]
        : document.adoptedStyleSheets.filter((sheet) => sheet !== pointer)
      report()
      return
    }
    if (data?.type === 'anvil:select' && Array.isArray(data.selectors)) {
      selectors = data.selectors.filter((selector): selector is string => typeof selector === 'string')
      report()
      return
    }
    if (data?.type !== 'anvil:frame' || typeof data.html !== 'string') return
    const parsed = new DOMParser().parseFromString(data.html, 'text/html')
    if (typeof data.base === 'string') {
      const base = parsed.createElement('base')
      base.setAttribute('href', data.base)
      parsed.head.prepend(base)
    }
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, still]
    syncAttributes(document.documentElement, parsed.documentElement)
    syncAttributes(document.head, parsed.head)
    morphChildren(document.head, parsed.head)
    syncAttributes(document.body, parsed.body)
    morphChildren(document.body, parsed.body)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== still)
    }))
    if (selectors.length) report()
  })
}

export const FRAME_BOOTSTRAP_PATH = '__frame'

export const FRAME_BOOTSTRAP = `<!doctype html>
<html><head><meta charset="utf-8"><script>(${frameRuntime.toString()})()</script></head><body></body></html>
`
