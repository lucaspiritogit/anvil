function frameRuntime(): void {
  const still = new CSSStyleSheet()
  still.replaceSync('*, *::before, *::after { transition: none !important }')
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

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return
    const data = event.data as { type?: unknown; html?: unknown; base?: unknown } | null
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
  })
}

export const FRAME_BOOTSTRAP_PATH = '__frame'

export const FRAME_BOOTSTRAP = `<!doctype html>
<html><head><meta charset="utf-8"><script>(${frameRuntime.toString()})()</script></head><body></body></html>
`
