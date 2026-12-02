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
  pointer.replaceSync('*, *::before, *::after { cursor: default !important } [data-anvil-editing] { cursor: text !important; outline: none !important; -webkit-user-select: text !important; user-select: text !important } [data-anvil-dragging] { opacity: 0.35 !important }')
  const cursor = new CSSStyleSheet()
  let mode: 'design' | 'interact' = 'design'
  let editable = true
  let revision: string | null = null
  let hovered: Element | null = null
  let selected: Array<{ element: Element | null; selector: string }> = []
  let edit: { host: HTMLElement; wrapped: boolean; source: string; revision: string | null; child?: number; slot?: string; original: string; multiline: boolean } | null = null
  let awaiting = false
  let deferred: { html: string; base: unknown; revision: unknown } | null = null
  let printing: CSSStyleSheet | undefined
  const post = (message: Record<string, unknown>): void => window.parent.postMessage(message, '*')

  const linkOf = (event: Event): Element | null => {
    for (const node of event.composedPath()) if (node instanceof Element && node.matches('a[href], area[href]')) return node
    return null
  }
  const hashOf = (link: Element): string | null => {
    const href = (link.getAttribute('href') ?? '').trim()
    return href.startsWith('#') ? href.slice(1) : null
  }
  for (const type of ['click', 'auxclick'] as const) {
    window.addEventListener(type, (event) => {
      const link = linkOf(event)
      if (link && (type === 'auxclick' || hashOf(link) === null)) event.preventDefault()
    }, true)
  }
  window.addEventListener('click', (event) => {
    const link = linkOf(event)
    const hash = link ? hashOf(link) : null
    if (hash === null) return
    const handled = event.defaultPrevented
    event.preventDefault()
    if (handled) return
    let id = hash
    try { id = decodeURIComponent(hash) } catch {}
    const destination = id ? document.getElementById(id) ?? document.getElementsByName(id)[0] : document.documentElement
    if (destination) window.scrollTo({ top: id ? destination.getBoundingClientRect().top + window.scrollY : 0 })
  })
  window.addEventListener('submit', (event) => {
    event.preventDefault()
    if (mode === 'design') event.stopImmediatePropagation()
  }, true)
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented) return
    const submitter = event.composedPath().find((node): node is HTMLButtonElement | HTMLInputElement =>
      (node instanceof HTMLButtonElement && node.type === 'submit') || (node instanceof HTMLInputElement && (node.type === 'submit' || node.type === 'image')))
    const form = submitter?.form
    if (!submitter || !form || submitter.disabled) return
    event.preventDefault()
    if (form.noValidate || submitter.formNoValidate || form.reportValidity()) form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }))
  })
  HTMLFormElement.prototype.submit = () => {}
  window.open = () => null
  window.addEventListener('pagehide', () => post({ type: 'anvil:unload' }))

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

  const instanceRoot = '[data-anvil-component][data-anvil-s]'
  const textless = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'IMG', 'BR', 'HR', 'IFRAME', 'VIDEO', 'AUDIO', 'CANVAS', 'OBJECT', 'EMBED', 'SCRIPT', 'STYLE', 'TEMPLATE'])
  const stamped = (element: Element | null | undefined): Element | null => {
    const found = element?.closest('[data-anvil-s]') ?? null
    return found && found !== document.body && found !== document.documentElement ? found : null
  }
  const instancesAround = (element: Element): Element[] => {
    const found: Element[] = []
    for (let current = element.parentElement?.closest(instanceRoot); current; current = current.parentElement?.closest(instanceRoot)) found.unshift(current)
    return found
  }
  const pick = (element: Element): Element => {
    const deepest = stamped(element)
    if (!deepest) return element
    const entered = (instance: Element): boolean => selected.some((entry) => entry.element !== null && entry.element !== instance && instance.contains(entry.element))
    return instancesAround(deepest).find((instance) => !entered(instance)) ?? deepest
  }
  const slotOf = (node: Node | null | undefined): string | null => {
    const before = node?.previousSibling
    const after = node?.nextSibling
    return node?.nodeType === Node.TEXT_NODE && before?.nodeType === Node.COMMENT_NODE && after?.nodeType === Node.COMMENT_NODE &&
      after.nodeValue === '/anvil-slot' && before.nodeValue?.startsWith('anvil-slot:') ? before.nodeValue.slice(11) : null
  }
  const slotTexts = (instance: Element): Text[] => {
    const walker = document.createTreeWalker(instance, NodeFilter.SHOW_TEXT)
    const found: Text[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (slotOf(node) !== null && stamped(node.parentElement) === instance) found.push(node as Text)
    }
    return found
  }
  const textOnly = (element: Element): boolean =>
    element instanceof HTMLElement && !textless.has(element.tagName) && (element.textContent ?? '').trim() !== '' &&
    Array.from(element.childNodes).every((node) => node.nodeType === Node.TEXT_NODE)
  const describe = (element: Element) => {
    const source = stamped(element) === element ? element.getAttribute('data-anvil-s') : null
    const component = source ? element.getAttribute('data-anvil-component') : null
    return {
      tag: element.tagName.toLowerCase(), box: box(element),
      ...(source ? { source } : {}),
      ...(component ? { component } : {}),
      ...(source && instancesAround(element).length ? { inComponent: true } : {}),
      ...(source && (component ? slotTexts(element).length > 0 : textOnly(element)) ? { textOnly: true } : {}),
      ...(source && element instanceof HTMLElement && element.style.translate !== '' ? { offset: true } : {})
    }
  }
  const excerpt = (element: Element): string =>
    element.outerHTML.replace(/ data-anvil-s="\d+"/g, '').replace(/ (?:contenteditable="plaintext-only"|data-anvil-(?:editing|dragging)="")/g, '')
      .replace(/<!--\/?anvil-slot[^>]*-->/g, '').replace(/<\/?anvil-edit[^>]*>/g, '').slice(0, 2_000)

  const inspectable: Record<string, string[]> = {
    width: [], height: [],
    padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
    gap: ['row-gap', 'column-gap'],
    'font-size': [], 'font-weight': [], 'line-height': [], 'text-align': [], color: [], 'background-color': [],
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
    opacity: []
  }
  const inspect = (element: Element) => {
    const source = element instanceof HTMLElement && stamped(element) === element ? element.getAttribute('data-anvil-s') : null
    if (!source || !(element instanceof HTMLElement)) return null
    const computed = getComputedStyle(element)
    const styles: Record<string, { value: string; inline: string }> = {}
    for (const [name, parts] of Object.entries(inspectable)) {
      const value = computed.getPropertyValue(name)
      styles[name] = { value, inline: element.style.getPropertyValue(name) || (parts.some((part) => element.style.getPropertyValue(part) !== '') ? value : '') }
    }
    const attributes: Record<string, string> = {}
    for (const name of ['src', 'alt', 'href']) {
      const value = element.getAttribute(name)
      if (value !== null) attributes[name] = value
    }
    return { source, container: /flex|grid/.test(computed.display), styles, attributes }
  }

  let reportPending = false
  const report = (additive?: boolean, click: 'element' | 'frame' | null = null): void => {
    if (reportPending && additive === undefined) return
    reportPending = true
    requestAnimationFrame(() => {
      reportPending = false
      selected = selected.map((entry) => entry.element?.isConnected ? entry : { ...entry, element: resolve(entry.selector) })
      const found = selected.filter((entry): entry is { element: Element; selector: string } => entry.element !== null)
      post({
        type: 'anvil:pointer',
        additive: additive ?? true,
        click,
        hover: mode === 'design' && hovered?.isConnected ? describe(hovered) : null,
        selected: found.map(({ element, selector }) => ({
          selector, ...describe(element),
          text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
          html: excerpt(element)
        })),
        ...(preview ? {} : { inspect: mode === 'design' && selected.length === 1 && found.length === 1 ? inspect(found[0].element) : null })
      })
    })
  }
  const target = (event: Event): Element | null => {
    const element = event.target instanceof Element ? event.target : null
    return element && element !== document.documentElement && element !== document.body ? element : null
  }
  const typing = (event: Event): boolean =>
    event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null
  const editing = (event: Event): boolean => edit !== null && event.target instanceof Node && edit.host.contains(event.target)

  const applyFrame = (html: string, base: unknown): void => {
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    if (typeof base === 'string') {
      const element = parsed.createElement('base')
      element.setAttribute('href', base)
      parsed.head.prepend(element)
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
    if (selected.length || hovered) report()
  }

  const caretAt = (x: number, y: number): { node: Node; offset: number } | null => {
    const source = document as unknown as {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
      caretRangeFromPoint?: (x: number, y: number) => Range | null
    }
    const position = source.caretPositionFromPoint?.(x, y)
    if (position) return { node: position.offsetNode, offset: position.offset }
    const range = source.caretRangeFromPoint?.(x, y)
    return range ? { node: range.startContainer, offset: range.startOffset } : null
  }
  const readText = (node: Node): string =>
    node.nodeType === Node.TEXT_NODE ? node.nodeValue ?? '' : node.nodeName === 'BR' ? '\n' : Array.from(node.childNodes).map(readText).join('')

  const startEdit = (element: Element, point: { x: number; y: number } | null): boolean => {
    flushNudges()
    if (busy() || edit || awaiting || !editable || mode !== 'design' || !(element instanceof HTMLElement) || stamped(element) !== element) return false
    const source = element.getAttribute('data-anvil-s')
    if (!source || textless.has(element.tagName)) return false
    const caret = point ? caretAt(point.x, point.y) : null
    let node: Text | null = null
    let slot: string | undefined
    let child: number | undefined
    if (element.hasAttribute('data-anvil-component')) {
      const texts = slotTexts(element)
      node = texts.find((text) => text === caret?.node) ?? (texts.length === 1 || !point ? texts[0] ?? null : null)
      if (!node) return false
      const name = slotOf(node)
      if (name && name !== 'default') slot = name
    } else if (!textOnly(element)) {
      const nodes = Array.from(element.childNodes)
      const texts = nodes.filter((entry): entry is Text => entry.nodeType === Node.TEXT_NODE && (entry.nodeValue ?? '').trim() !== '')
      node = texts.find((text) => text === caret?.node) ?? (point ? null : texts[0] ?? null)
      if (!node) return false
      child = nodes.indexOf(node)
    }
    let host: HTMLElement = element
    if (node) {
      host = document.createElement('anvil-edit')
      node.replaceWith(host)
      host.appendChild(node)
    }
    edit = {
      host, wrapped: node !== null, source, revision, child, slot, original: host.textContent ?? '',
      multiline: /^(pre|pre-wrap|pre-line|break-spaces)\b/.test(getComputedStyle(host).whiteSpace)
    }
    host.setAttribute('contenteditable', 'plaintext-only')
    host.setAttribute('data-anvil-editing', '')
    window.focus()
    host.focus({ preventScroll: true })
    const range = document.createRange()
    if (caret && host.contains(caret.node)) {
      range.setStart(caret.node, caret.offset)
      range.collapse(true)
    } else range.selectNodeContents(host)
    const selection = getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    post({ type: 'anvil:editing', active: true })
    report()
    return true
  }
  const finishEdit = (save: boolean): void => {
    const session = edit
    if (!session) return
    edit = null
    const { host, original } = session
    const typed = readText(host)
    const text = original.includes(' ') ? typed : typed.replace(/ /g, ' ')
    const changed = save && text.trim() !== original.trim()
    if (session.wrapped) host.replaceWith(document.createTextNode(changed ? text : original))
    else {
      host.removeAttribute('contenteditable')
      host.removeAttribute('data-anvil-editing')
      host.textContent = changed ? text : original
      host.blur()
    }
    getSelection()?.removeAllRanges()
    awaiting = changed
    post({ type: 'anvil:editing', active: false })
    if (changed) post({ type: 'anvil:text', source: session.source, revision: session.revision, text, child: session.child, slot: session.slot })
    const pending = deferred
    deferred = null
    if (pending) {
      revision = typeof pending.revision === 'string' ? pending.revision : null
      applyFrame(pending.html, pending.base)
    }
    report()
  }

  type Side = 'left' | 'right' | 'top' | 'bottom'
  type Styles = Record<string, string | null>
  type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
  interface Drop { reference: Element; position: 'before' | 'after' | 'inside'; allowed: boolean; line: boolean; x: number; y: number; width: number; height: number }
  interface StyleItem { element: HTMLElement; restore: string | null; compute: (deltaX: number, deltaY: number, shiftKey: boolean) => Styles; styles: Styles }
  let press: { pointer: number; x: number; y: number; element: HTMLElement } | null = null
  let styling: { kind: 'position' | 'offset' | 'resize'; pointer: number | null; x: number; y: number; items: StyleItem[] } | null = null
  let reorder: { pointer: number; elements: HTMLElement[]; ghost: HTMLElement; marker: HTMLElement; grabX: number; grabY: number; drop: Drop | null } | null = null
  let nudges: Map<HTMLElement, { x: number; y: number }> | null = null
  let nudgeTimer: ReturnType<typeof setTimeout> | undefined
  let suppressClick = false
  const busy = (): boolean => styling !== null || reorder !== null
  const sourceOf = (element: Element): string | null => element.isConnected ? element.getAttribute('data-anvil-s') : null
  const subjects = (): HTMLElement[] => {
    const found = selected.map((entry) => entry.element)
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element.isConnected && stamped(element) === element)
    return found.filter((element) => !found.some((other) => other !== element && other.contains(element)))
  }
  const ready = (): boolean => mode === 'design' && editable && !edit && !awaiting && revision !== null && !busy()
  const progress = (phase: 'start' | 'move' | 'end' | 'cancel', kind: string, allowed = true): void =>
    post({ type: 'anvil:drag', target: 'element', phase, kind, allowed })
  const setCursor = (value: string | null): void => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== cursor)
    if (value === null) return
    cursor.replaceSync(`*, *::before, *::after { cursor: ${value} !important }`)
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, cursor]
  }
  const setStyles = (element: HTMLElement, styles: Styles): void => {
    for (const [name, value] of Object.entries(styles)) {
      if (value === null) element.style.removeProperty(name)
      else element.style.setProperty(name, value)
    }
  }
  const restoreStyle = (element: HTMLElement, style: string | null): void => {
    if (style === null) element.removeAttribute('style')
    else element.setAttribute('style', style)
  }
  const pixels = (value: string): number | null => {
    const parsed = /^-?[\d.]+px$/.test(value.trim()) ? parseFloat(value) : NaN
    return Number.isFinite(parsed) ? parsed : null
  }
  const offsetOf = (element: HTMLElement): { x: number; y: number } => {
    for (const value of [element.style.translate, getComputedStyle(element).translate]) {
      const [x, y] = value.trim().split(/\s+/)
      const left = pixels(x ?? '')
      if (left !== null) return { x: left, y: pixels(y ?? '') ?? 0 }
    }
    return { x: 0, y: 0 }
  }
  const offsetValue = ({ x, y }: { x: number; y: number }): string | null => x || y ? `${Math.round(x)}px ${Math.round(y)}px` : null
  const takeNudges = (): Array<Record<string, unknown>> => {
    const entries = nudges
    nudges = null
    clearTimeout(nudgeTimer)
    return entries ? Array.from(entries).flatMap(([element, offset]) => {
      const target = sourceOf(element)
      return target ? [{ type: 'setStyle', target, styles: { translate: offsetValue(offset) } }] : []
    }) : []
  }
  const commit = (type: 'anvil:drop' | 'anvil:resize', operations: Array<Record<string, unknown>>): void => {
    const all = [...takeNudges(), ...operations]
    if (!all.length) return
    awaiting = true
    post({ type, revision, operations: all, nudge: operations.length === 0 })
  }
  const flushNudges = (): void => { if (nudges && !awaiting) commit('anvil:drop', []) }
  const nudgeBy = (deltaX: number, deltaY: number): void => {
    if (mode !== 'design' || !editable || edit || revision === null || busy()) return
    const elements = subjects()
    if (!elements.length) return
    nudges ??= new Map()
    for (const element of elements) {
      const current = nudges.get(element) ?? offsetOf(element)
      const next = { x: Math.round(current.x + deltaX), y: Math.round(current.y + deltaY) }
      nudges.set(element, next)
      setStyles(element, { translate: offsetValue(next) })
    }
    clearTimeout(nudgeTimer)
    nudgeTimer = setTimeout(flushNudges, 300)
    report()
  }

  const leadOf = (element: Element): Text | null => {
    const node = element.previousSibling
    return node instanceof Text && !(node.nodeValue ?? '').trim() ? node : null
  }
  const removeSelected = (): void => {
    if (!ready()) return
    const elements = subjects()
    const operations = elements.flatMap((element) => {
      const target = sourceOf(element)
      return target ? [{ type: 'remove', target }] : []
    })
    if (!operations.length) return
    const pending = takeNudges()
    for (const element of elements) {
      leadOf(element)?.remove()
      element.remove()
    }
    selected = []
    hovered = null
    commit('anvil:drop', [...pending, ...operations])
    report()
  }
  const duplicateSelected = (): void => {
    if (!ready()) return
    const elements = subjects()
    const operations = elements.flatMap((element) => {
      const target = sourceOf(element)
      return target ? [{ type: 'duplicate', target }] : []
    })
    if (!operations.length) return
    for (const element of elements) {
      const copy = element.cloneNode(true) as HTMLElement
      for (const node of [copy, ...Array.from(copy.querySelectorAll('[data-anvil-s]'))]) node.removeAttribute('data-anvil-s')
      const lead = leadOf(element)
      element.after(copy)
      if (lead?.nodeValue?.includes('\n')) element.after(lead.cloneNode())
    }
    commit('anvil:drop', operations)
    report()
  }
  const resetOffset = (): void => {
    if (!ready()) return
    takeNudges()
    const operations = subjects().flatMap((element) => {
      const target = sourceOf(element)
      if (!target || element.style.translate === '') return []
      element.style.removeProperty('translate')
      return [{ type: 'setStyle', target, styles: { translate: null } }]
    })
    commit('anvil:drop', operations)
    report()
  }

  let preview: { element: HTMLElement; restore: string | null } | null = null
  const endPreview = (): void => {
    if (preview?.element.isConnected) restoreStyle(preview.element, preview.restore)
    preview = null
  }
  const single = (): { element: HTMLElement; target: string } | null => {
    const element = selected.length === 1 ? subjects()[0] : undefined
    const target = element && ready() ? sourceOf(element) : null
    return element && target ? { element, target } : null
  }
  const stylesOf = (value: unknown): Styles | null => {
    if (!value || typeof value !== 'object') return null
    const entries = Object.entries(value).filter((entry): entry is [string, string | null] => entry[1] === null || typeof entry[1] === 'string')
    return entries.length ? Object.fromEntries(entries) : null
  }
  const previewStyles = (styles: Styles | null): void => {
    endPreview()
    const subject = styles ? single() : null
    if (subject && styles) {
      preview = { element: subject.element, restore: subject.element.getAttribute('style') }
      setStyles(subject.element, styles)
    }
    report()
  }
  const styleSelected = (styles: Styles | null): void => {
    endPreview()
    const subject = styles ? single() : null
    if (subject && styles) {
      setStyles(subject.element, styles)
      commit('anvil:resize', [{ type: 'setStyle', target: subject.target, styles }])
    }
    report()
  }
  const attributeSelected = (name: unknown, value: unknown): void => {
    endPreview()
    const subject = single()
    if (subject && typeof name === 'string' && (value === null || typeof value === 'string')) commit('anvil:resize', [{ type: 'setAttribute', target: subject.target, name, value }])
  }

  const positioned = (element: HTMLElement): boolean => /^(absolute|fixed)$/.test(getComputedStyle(element).position)
  const authored = (element: HTMLElement, near: Side, far: Side): Side[] => {
    const found = new Set<Side>()
    const read = (style: CSSStyleDeclaration): void => {
      for (const side of [near, far]) {
        const value = style.getPropertyValue(side)
        if (value === 'auto') found.delete(side)
        else if (value !== '') found.add(side)
      }
    }
    const visit = (rules: CSSRuleList): void => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue
        if (rule instanceof CSSStyleRule) {
          try { if (element.matches(rule.selectorText)) read(rule.style) } catch {}
        } else if (rule instanceof CSSGroupingRule) visit(rule.cssRules)
      }
    }
    for (const sheet of Array.from(document.styleSheets)) {
      try { visit(sheet.cssRules) } catch {}
    }
    read(element.style)
    return found.size ? [near, far].filter((side) => found.has(side)) : [near]
  }
  const anchors = (element: HTMLElement) => {
    const computed = getComputedStyle(element)
    const start: Record<Side, number> = {
      left: pixels(computed.left) ?? element.offsetLeft - (pixels(computed.marginLeft) ?? 0),
      top: pixels(computed.top) ?? element.offsetTop - (pixels(computed.marginTop) ?? 0),
      right: pixels(computed.right) ?? 0,
      bottom: pixels(computed.bottom) ?? 0
    }
    return { start, horizontal: authored(element, 'left', 'right'), vertical: authored(element, 'top', 'bottom') }
  }
  const constrain = (deltaX: number, deltaY: number, shiftKey: boolean): [number, number] =>
    !shiftKey ? [deltaX, deltaY] : Math.abs(deltaX) >= Math.abs(deltaY) ? [deltaX, 0] : [0, deltaY]
  const positionItem = (element: HTMLElement): StyleItem['compute'] => {
    const { start, horizontal, vertical } = anchors(element)
    return (deltaX, deltaY, shiftKey) => {
      const [x, y] = constrain(deltaX, deltaY, shiftKey)
      const styles: Styles = {}
      for (const side of horizontal) styles[side] = `${Math.round(start[side] + (side === 'left' ? x : -x))}px`
      for (const side of vertical) styles[side] = `${Math.round(start[side] + (side === 'top' ? y : -y))}px`
      return styles
    }
  }
  const offsetItem = (element: HTMLElement): StyleItem['compute'] => {
    const start = offsetOf(element)
    return (deltaX, deltaY, shiftKey) => {
      const [x, y] = constrain(deltaX, deltaY, shiftKey)
      return { translate: offsetValue({ x: start.x + x, y: start.y + y }) }
    }
  }
  const resizeItem = (element: HTMLElement, handle: Handle): StyleItem['compute'] => {
    const computed = getComputedStyle(element)
    const startWidth = element.offsetWidth
    const startHeight = element.offsetHeight
    const insetX = startWidth - (pixels(computed.width) ?? startWidth)
    const insetY = startHeight - (pixels(computed.height) ?? startHeight)
    const parent = element.parentElement ? getComputedStyle(element.parentElement) : null
    const basis = parent?.display.includes('flex') && element.style.flexBasis !== '' ? parent.flexDirection.startsWith('row') ? 'width' : 'height' : null
    const anchor = positioned(element) ? anchors(element) : null
    return (deltaX, deltaY, shiftKey) => {
      let width = startWidth + (handle.includes('e') ? deltaX : handle.includes('w') ? -deltaX : 0)
      let height = startHeight + (handle.includes('s') ? deltaY : handle.includes('n') ? -deltaY : 0)
      if (shiftKey && startWidth > 0 && startHeight > 0) {
        const ratio = startWidth / startHeight
        const wide = handle.length === 1 ? handle === 'e' || handle === 'w' : Math.abs(width - startWidth) / startWidth >= Math.abs(height - startHeight) / startHeight
        if (wide) height = width / ratio
        else width = height * ratio
      }
      width = Math.max(1, Math.round(width))
      height = Math.max(1, Math.round(height))
      const sized = { width: shiftKey || handle.includes('e') || handle.includes('w'), height: shiftKey || handle.includes('n') || handle.includes('s') }
      const styles: Styles = {}
      if (sized.width) styles.width = `${Math.max(0, Math.round(width - insetX))}px`
      if (sized.height) styles.height = `${Math.max(0, Math.round(height - insetY))}px`
      if (basis && sized[basis]) styles['flex-basis'] = null
      if (anchor) {
        if (sized.width) for (const side of anchor.horizontal) if ((side === 'left') === handle.includes('w')) styles[side] = `${Math.round(anchor.start[side] - (width - startWidth))}px`
        if (sized.height) for (const side of anchor.vertical) if ((side === 'top') === handle.includes('n')) styles[side] = `${Math.round(anchor.start[side] - (height - startHeight))}px`
      }
      return styles
    }
  }
  const startStyling = (kind: 'position' | 'offset' | 'resize', pointer: number | null, x: number, y: number, entries: Array<[HTMLElement, StyleItem['compute']]>): void => {
    styling = { kind, pointer, x, y, items: entries.map(([element, compute]) => ({ element, compute, restore: element.getAttribute('style'), styles: {} })) }
    hovered = null
    if (kind !== 'resize') setCursor('grabbing')
    progress('start', kind)
  }
  const moveStyling = (deltaX: number, deltaY: number, shiftKey: boolean): void => {
    if (!styling) return
    for (const item of styling.items) {
      restoreStyle(item.element, item.restore)
      item.styles = item.compute(deltaX, deltaY, shiftKey)
      setStyles(item.element, item.styles)
    }
    progress('move', styling.kind)
    report()
  }
  const finishStyling = (save: boolean): void => {
    const current = styling
    if (!current) return
    styling = null
    setCursor(null)
    const operations = save ? current.items.flatMap(({ element, styles }) => {
      const target = sourceOf(element)
      return target && Object.keys(styles).length ? [{ type: 'setStyle', target, styles }] : []
    }) : []
    if (!operations.length) for (const { element, restore } of current.items) restoreStyle(element, restore)
    progress(operations.length ? 'end' : 'cancel', current.kind)
    commit(current.kind === 'resize' ? 'anvil:resize' : 'anvil:drop', operations)
    report()
  }
  const resetSize = (element: HTMLElement, handle: Handle): void => {
    const target = sourceOf(element)
    const styles: Styles = {}
    if ((handle.includes('e') || handle.includes('w')) && element.style.width !== '') styles.width = null
    if ((handle.includes('n') || handle.includes('s')) && element.style.height !== '') styles.height = null
    if (!target || !Object.keys(styles).length) return
    setStyles(element, styles)
    commit('anvil:resize', [{ type: 'setStyle', target, styles }])
    report()
  }

  const overlay = (name: string): HTMLElement => {
    const element = document.createElement(name)
    element.style.cssText = 'all: initial; position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; box-sizing: border-box; display: block'
    return element
  }
  const accepts = (element: Element): boolean => element === document.body || (!textless.has(element.tagName) && element.tagName.toLowerCase() !== 'svg' &&
    (Array.from(element.children).some((child) => child.hasAttribute('data-anvil-s')) || !(element.textContent ?? '').trim()))
  const flowOf = (container: Element, child: Element): { horizontal: boolean; reverse: boolean } => {
    const style = getComputedStyle(container)
    if (style.display.includes('flex')) return { horizontal: style.flexDirection.startsWith('row'), reverse: style.flexDirection.endsWith('reverse') }
    if (style.display.includes('grid')) return { horizontal: style.gridTemplateColumns.trim().split(/\s+/).length > 1, reverse: false }
    const own = getComputedStyle(child)
    return { horizontal: own.display.startsWith('inline') || own.float !== 'none', reverse: false }
  }
  const beside = (reference: Element, x: number, y: number, edge: number | null): Drop | null => {
    const container = reference.parentElement
    if (!container) return null
    const { horizontal, reverse } = flowOf(container, reference)
    const rect = reference.getBoundingClientRect()
    const from = horizontal ? x - rect.left : y - rect.top
    const size = horizontal ? rect.width : rect.height
    if (edge !== null && from > edge && from < size - edge) return null
    const first = from < size / 2
    return {
      reference, position: first !== reverse ? 'before' : 'after', allowed: true, line: true,
      x: horizontal ? (first ? rect.left : rect.right) - 1 : rect.left, y: horizontal ? rect.top : (first ? rect.top : rect.bottom) - 1,
      width: horizontal ? 2 : rect.width, height: horizontal ? rect.height : 2
    }
  }
  const dropAt = (x: number, y: number, dragged: HTMLElement[]): Drop | null => {
    const under = document.elementFromPoint(x, y)
    const candidate = under?.closest('[data-anvil-s]') ?? (under && document.body.hasAttribute('data-anvil-s') ? document.body : null)
    if (!candidate || dragged.some((element) => element.contains(candidate))) return null
    const instance = instancesAround(candidate)[0] ?? (candidate.matches(instanceRoot) ? candidate : null)
    if (instance) {
      const rect = instance.getBoundingClientRect()
      const parent = instance.parentElement
      const size = parent && flowOf(parent, instance).horizontal ? rect.width : rect.height
      return beside(instance, x, y, size * 0.3) ??
        { reference: instance, position: 'inside', allowed: false, line: false, x: rect.left, y: rect.top, width: rect.width, height: rect.height }
    }
    let drop: Drop | null
    if (!accepts(candidate)) drop = beside(candidate, x, y, null)
    else {
      const rect = candidate.getBoundingClientRect()
      const children = Array.from(candidate.children).filter((child) => child.hasAttribute('data-anvil-s') && !dragged.includes(child as HTMLElement))
      const edge = candidate === document.body ? null : beside(candidate, x, y, Math.min(6, Math.min(rect.width, rect.height) / 4))
      if (edge) drop = edge
      else if (!children.length) {
        if (dragged[0].parentElement === candidate) return null
        drop = { reference: candidate, position: 'inside', allowed: true, line: false, x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      } else {
        const distance = (child: Element): number => {
          const box = child.getBoundingClientRect()
          return Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom))
        }
        drop = beside(children.reduce((best, child) => distance(child) < distance(best) ? child : best), x, y, null)
      }
    }
    if (!drop || !drop.line) return drop
    const first = dragged[0]
    const last = dragged[dragged.length - 1]
    const contiguous = dragged.every((element, index) => index === 0 || element.previousElementSibling === dragged[index - 1])
    if (contiguous && ((drop.position === 'after' && drop.reference === first.previousElementSibling) || (drop.position === 'before' && drop.reference === last.nextElementSibling))) return null
    return drop
  }
  const showDrop = (): void => {
    if (!reorder) return
    const { marker, drop } = reorder
    const color = drop?.allowed === false ? '#e5484d' : '#2f80ed'
    marker.setAttribute('data-anvil-drop', !drop ? 'none' : !drop.allowed ? 'refused' : drop.line ? drop.position : 'inside')
    marker.style.display = drop ? 'block' : 'none'
    if (drop) {
      marker.style.transform = `translate(${drop.x}px, ${drop.y}px)`
      marker.style.width = `${drop.width}px`
      marker.style.height = `${drop.height}px`
      marker.style.background = drop.line ? color : `color-mix(in srgb, ${color} 12%, transparent)`
      marker.style.outline = drop.line ? 'none' : `2px ${drop.allowed ? 'solid' : 'dashed'} ${color}`
      marker.style.outlineOffset = '-2px'
    }
    setCursor(drop?.allowed === false ? 'not-allowed' : 'grabbing')
  }
  const moveReorder = (x: number, y: number): void => {
    if (!reorder) return
    reorder.ghost.style.transform = `translate(${x - reorder.grabX}px, ${y - reorder.grabY}px)`
    reorder.drop = dropAt(x, y, reorder.elements)
    showDrop()
    progress('move', 'reorder', reorder.drop?.allowed !== false)
  }
  const finishReorder = (save: boolean): void => {
    const current = reorder
    if (!current) return
    reorder = null
    setCursor(null)
    current.ghost.remove()
    current.marker.remove()
    for (const element of current.elements) element.removeAttribute('data-anvil-dragging')
    const drop = save && current.drop?.allowed ? current.drop : null
    const reference = drop ? sourceOf(drop.reference) : null
    const ids = current.elements.map(sourceOf)
    if (!drop || !reference || ids.some((id) => id === null)) {
      progress('cancel', 'reorder')
      report()
      return
    }
    let previous: Element = drop.reference
    current.elements.forEach((element, index) => {
      const lead = leadOf(element)
      if (index > 0 || drop.position === 'after') {
        previous.after(element)
        if (lead) previous.after(lead)
      } else if (drop.position === 'before') {
        previous.before(element)
        if (lead) previous.before(lead)
      } else {
        const closing = previous.lastChild instanceof Text && !(previous.lastChild.nodeValue ?? '').trim()
        previous.append(element)
        if (closing) previous.append(lead ?? document.createTextNode('\n'))
      }
      previous = element
    })
    progress('end', 'reorder')
    commit('anvil:drop', ids.map((target, index) => index === 0
      ? { type: 'move', target, reference, position: drop.position }
      : { type: 'move', target, reference: ids[index - 1], position: 'after' }))
    report()
  }
  const cancelGestures = (): void => {
    press = null
    endPreview()
    if (busy()) suppressClick = true
    finishStyling(false)
    finishReorder(false)
  }
  const pressable = (raw: Element): HTMLElement | null => {
    if (!ready()) return null
    const picked = pick(raw)
    const owners = selected.map((entry) => entry.element).filter((element): element is Element => element !== null && element.contains(picked))
    const subject = owners.find((owner) => !owners.some((other) => other !== owner && owner.contains(other))) ?? picked
    return subject instanceof HTMLElement && stamped(subject) === subject ? subject : null
  }
  const beginDrag = (subject: HTMLElement, from: { x: number; y: number }, event: PointerEvent): boolean => {
    if (!ready() || !subject.isConnected) return false
    const kind = event.altKey ? 'offset' : positioned(subject) ? 'position' : 'reorder'
    if (kind === 'reorder' && instancesAround(subject).length) return false
    if (!selected.some((entry) => entry.element === subject)) {
      selected = [{ element: subject, selector: selectorFor(subject) }]
      report(false, 'element')
    }
    const peers = subjects()
    try { document.documentElement.setPointerCapture(event.pointerId) } catch {}
    if (kind !== 'reorder') {
      const group = kind === 'position' ? peers.filter(positioned) : peers
      startStyling(kind, event.pointerId, from.x, from.y, group.map((element) => [element, kind === 'position' ? positionItem(element) : offsetItem(element)]))
      return true
    }
    const elements = peers.filter((element) => element.parentElement === subject.parentElement)
      .sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    const rect = subject.getBoundingClientRect()
    const ghost = overlay('anvil-ghost')
    ghost.style.width = `${rect.width}px`
    ghost.style.height = `${rect.height}px`
    ghost.style.opacity = '0.7'
    ghost.style.overflow = 'hidden'
    const copy = subject.cloneNode(true) as HTMLElement
    for (const node of [copy, ...Array.from(copy.querySelectorAll('*'))]) {
      node.removeAttribute('data-anvil-s')
      node.removeAttribute('id')
      if (node.tagName === 'SCRIPT') node.remove()
    }
    copy.style.margin = '0'
    copy.style.boxSizing = 'border-box'
    copy.style.width = `${rect.width}px`
    copy.style.height = `${rect.height}px`
    ghost.appendChild(copy)
    const marker = overlay('anvil-drop')
    marker.style.display = 'none'
    document.documentElement.append(marker, ghost)
    for (const element of elements) element.setAttribute('data-anvil-dragging', '')
    reorder = { pointer: event.pointerId, elements, ghost, marker, grabX: from.x - rect.left, grabY: from.y - rect.top, drop: null }
    hovered = null
    progress('start', 'reorder')
    return true
  }

  let pan: number | null = null
  const panTo = (phase: 'start' | 'move' | 'end', event: PointerEvent): void => post({ type: 'anvil:pan', phase, screenX: event.screenX, screenY: event.screenY })
  let drag: number | null = null
  const dragTo = (phase: 'start' | 'move' | 'end' | 'cancel', event: PointerEvent): void => {
    const { screenX, screenY, shiftKey, altKey, ctrlKey, metaKey } = event
    post({ type: 'anvil:drag', phase, screenX, screenY, shiftKey, altKey, ctrlKey, metaKey })
  }
  window.addEventListener('pointerdown', (event) => {
    if (edit) {
      if (editing(event)) return
      finishEdit(true)
    }
    suppressClick = false
    press = null
    const pressed = event.button === 0 && mode === 'design' && !busy() ? target(event) : null
    const subject = pressed ? pressable(pressed) : null
    if (subject) press = { pointer: event.pointerId, x: event.clientX, y: event.clientY, element: subject }
    if (event.button === 0 && mode === 'design' && drag === null && !target(event)) {
      drag = event.pointerId
      try { document.documentElement.setPointerCapture(event.pointerId) } catch {}
      dragTo('start', event)
      return
    }
    if (event.button !== 1) return
    event.preventDefault()
    event.stopImmediatePropagation()
    pan = event.pointerId
    try { document.documentElement.setPointerCapture(event.pointerId) } catch {}
    panTo('start', event)
  }, true)
  window.addEventListener('mousedown', (event) => {
    if (event.button !== 1) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
  window.addEventListener('pointermove', (event) => {
    if (event.pointerId === pan) {
      event.stopImmediatePropagation()
      panTo('move', event)
      return
    }
    if (event.pointerId === drag) {
      dragTo('move', event)
      return
    }
    if (press && event.pointerId === press.pointer) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) return
      const { element, x, y } = press
      press = null
      beginDrag(element, { x, y }, event)
    }
    if (reorder && event.pointerId === reorder.pointer) {
      moveReorder(event.clientX, event.clientY)
      return
    }
    if (styling && styling.pointer !== null && event.pointerId === styling.pointer) {
      moveStyling(event.clientX - styling.x, event.clientY - styling.y, event.shiftKey)
      return
    }
    if (mode !== 'design' || busy()) return
    const element = target(event)
    const next = element ? pick(element) : null
    if (next === hovered) return
    hovered = next
    report()
  }, true)
  for (const type of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, (event) => {
      if (event.pointerId === drag) {
        drag = null
        dragTo(type === 'pointerup' ? 'end' : 'cancel', event)
        return
      }
      if (press?.pointer === event.pointerId) press = null
      if ((reorder && event.pointerId === reorder.pointer) || (styling && styling.pointer !== null && event.pointerId === styling.pointer)) {
        suppressClick = true
        finishReorder(type === 'pointerup')
        finishStyling(type === 'pointerup')
        return
      }
      if (event.pointerId !== pan) return
      event.stopImmediatePropagation()
      pan = null
      panTo('end', event)
    }, true)
  }
  window.addEventListener('pointerout', (event) => {
    if (event.relatedTarget || !hovered) return
    hovered = null
    report()
  }, true)
  window.addEventListener('click', (event) => {
    if (mode !== 'design') return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (suppressClick) {
      suppressClick = false
      return
    }
    if (event.button !== 0 || edit || busy()) return
    const raw = target(event)
    if (!raw) {
      if (!event.shiftKey) selected = []
      report(event.shiftKey, 'frame')
      return
    }
    const element = pick(raw)
    const entry = { element, selector: selectorFor(element) }
    if (event.shiftKey) selected = selected.some((item) => item.element === element) ? selected.filter((item) => item.element !== element) : [...selected, entry]
    else selected = [entry]
    report(event.shiftKey, 'element')
  }, true)
  window.addEventListener('dblclick', (event) => {
    if (mode !== 'design' || edit || event.button !== 0 || event.shiftKey || selected.length !== 1) return
    const raw = target(event)
    const deepest = stamped(raw)
    const current = selected[0].element
    if (!deepest || !current?.contains(deepest)) return
    if (current === deepest) {
      startEdit(current, { x: event.clientX, y: event.clientY })
      return
    }
    let next = deepest
    for (let above = stamped(next.parentElement); above && above !== current; above = stamped(above.parentElement)) next = above
    selected = [{ element: next, selector: selectorFor(next) }]
    report(false, 'element')
  }, true)
  for (const type of [
    'pointerdown', 'pointerup', 'pointermove', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave',
    'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave',
    'auxclick', 'dblclick', 'contextmenu', 'dragstart', 'selectstart'
  ] as const) {
    window.addEventListener(type, (event) => {
      if (mode !== 'design') return
      event.stopImmediatePropagation()
      if (event.cancelable && !editing(event)) event.preventDefault()
    }, true)
  }
  for (const type of ['keydown', 'keyup'] as const) {
    window.addEventListener(type, (event) => {
      if (edit) {
        event.stopImmediatePropagation()
        if (type === 'keyup') event.preventDefault()
        else if (event.isComposing) return
        else if (event.key === 'Escape') {
          event.preventDefault()
          finishEdit(false)
        } else if (event.key === 'Tab' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey || !edit.multiline))) {
          event.preventDefault()
          finishEdit(true)
        }
        return
      }
      if (mode === 'interact' && typing(event)) return
      const { key, code, shiftKey, ctrlKey, metaKey, altKey, repeat } = event
      post({ type: 'anvil:key', event: type, key, code, shiftKey, ctrlKey, metaKey, altKey, repeat })
      if (mode !== 'design') return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, true)
  }
  for (const type of ['keypress', 'beforeinput', 'input', 'change', 'compositionstart', 'compositionupdate', 'compositionend', 'paste', 'cut', 'copy', 'focus', 'focusin', 'focusout'] as const) {
    window.addEventListener(type, (event) => {
      if (!editing(event)) return
      event.stopImmediatePropagation()
      if (type === 'input') report()
    }, true)
  }
  window.addEventListener('blur', (event) => {
    if (!edit || (event.target !== window && event.target !== edit.host)) return
    event.stopImmediatePropagation()
    finishEdit(true)
  }, true)
  window.addEventListener('scroll', () => { if (selected.length || hovered) report() }, true)
  window.addEventListener('wheel', (event) => {
    event.preventDefault()
    const { deltaX, deltaY, deltaMode, clientX, clientY, ctrlKey, metaKey } = event
    post({ type: 'anvil:wheel', deltaX, deltaY, deltaMode, clientX, clientY, ctrlKey, metaKey })
  }, { passive: false })
  window.addEventListener('resize', () => { if (selected.length) report() })

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent && event.source !== window.top) return
    const data = event.data as {
      type?: unknown; html?: unknown; base?: unknown; revision?: unknown; mode?: unknown; editable?: unknown; targets?: unknown; select?: unknown; print?: unknown
      command?: unknown; phase?: unknown; handle?: unknown; dx?: unknown; dy?: unknown; shiftKey?: unknown; styles?: unknown; name?: unknown; value?: unknown
    } | null
    if (data?.type === 'anvil:mode') {
      const next = data.mode === 'interact' ? 'interact' : 'design'
      if (next !== mode || editable !== (data.editable !== false)) {
        cancelGestures()
        flushNudges()
      }
      mode = next
      editable = data.editable !== false
      finishEdit(editable)
      hovered = null
      if (mode === 'design' && document.activeElement instanceof HTMLElement) document.activeElement.blur()
      document.adoptedStyleSheets = mode === 'design'
        ? [...document.adoptedStyleSheets.filter((sheet) => sheet !== pointer), pointer]
        : document.adoptedStyleSheets.filter((sheet) => sheet !== pointer)
      report()
      return
    }
    if (data?.type === 'anvil:escape') {
      if (busy()) {
        cancelGestures()
        return
      }
      const parents = selected.map(({ element }) => element?.hasAttribute('data-anvil-s') ? stamped(element.parentElement) : element?.parentElement)
        .filter((parent): parent is HTMLElement => Boolean(parent) && parent !== document.body && parent !== document.documentElement)
      selected = Array.from(new Set(parents)).map((element) => ({ element, selector: selectorFor(element) }))
      report(true)
      return
    }
    if (data?.type === 'anvil:select' && Array.isArray(data.targets)) {
      selected = (data.targets as Array<{ source?: unknown; selector?: unknown } | null>).flatMap((entry) => {
        const selector = typeof entry?.selector === 'string' ? entry.selector : null
        if (selector === null) return []
        const element = (typeof entry?.source === 'string' && /^\d+$/.test(entry.source) ? document.querySelector(`[data-anvil-s="${entry.source}"]`) : null) ?? resolve(selector)
        return [{ element, selector }]
      })
      report()
      return
    }
    if (data?.type === 'anvil:edit') {
      if (selected.length === 1 && selected[0].element) startEdit(selected[0].element, null)
      return
    }
    if (data?.type === 'anvil:command') {
      const amount = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.max(-100, Math.min(100, value)) : 0
      if (data.command === 'nudge') nudgeBy(amount(data.dx), amount(data.dy))
      else if (data.command === 'remove') removeSelected()
      else if (data.command === 'duplicate') duplicateSelected()
      else if (data.command === 'resetOffset') resetOffset()
      else if (data.command === 'flush') flushNudges()
      else if (data.command === 'preview') previewStyles(stylesOf(data.styles))
      else if (data.command === 'style') styleSelected(stylesOf(data.styles))
      else if (data.command === 'attribute') attributeSelected(data.name, data.value)
      return
    }
    if (data?.type === 'anvil:handle') {
      const handle = typeof data.handle === 'string' && /^(nw|n|ne|e|se|s|sw|w)$/.test(data.handle) ? data.handle as Handle : null
      const element = subjects()[0]
      const delta = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0
      if (data.phase === 'start' || data.phase === 'reset') {
        if (!handle || !ready() || selected.length !== 1 || !element) return
        if (data.phase === 'reset') resetSize(element, handle)
        else startStyling('resize', null, 0, 0, [[element, resizeItem(element, handle)]])
      } else if (styling?.kind === 'resize') {
        if (data.phase === 'move') moveStyling(delta(data.dx), delta(data.dy), data.shiftKey === true)
        else finishStyling(data.phase === 'end')
      }
      return
    }
    if (data?.type !== 'anvil:frame' || typeof data.html !== 'string') return
    if (edit) {
      deferred = { html: data.html, base: data.base, revision: data.revision }
      return
    }
    cancelGestures()
    awaiting = false
    revision = typeof data.revision === 'string' ? data.revision : null
    applyFrame(data.html, data.base)
    if (typeof data.print === 'number') {
      printing ??= (() => {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync('*,*::before,*::after{-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important}')
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
        return sheet
      })()
      void Promise.race([
        new Promise((done) => setTimeout(done, 5_000)),
        document.fonts.ready.then(() => Promise.all(Array.from(document.images).map((image) => image.complete ? null : new Promise((done) => { image.onload = image.onerror = done }))))
      ]).then(() => new Promise((done) => {
        requestAnimationFrame(() => requestAnimationFrame(done))
        setTimeout(done, 250)
      })).then(() => post({ type: 'anvil:settled', print: data.print }))
    }
    if (Array.isArray(data.select)) {
      selected = data.select.flatMap((source) => {
        const element = typeof source === 'string' && /^\d+$/.test(source) ? document.querySelector(`[data-anvil-s="${source}"]`) : null
        return element ? [{ element, selector: selectorFor(element) }] : []
      })
      hovered = null
      report()
    }
    if (nudges) {
      for (const [element, offset] of Array.from(nudges)) {
        if (element.isConnected) setStyles(element, { translate: offsetValue(offset) })
        else nudges.delete(element)
      }
      clearTimeout(nudgeTimer)
      nudgeTimer = setTimeout(flushNudges, 300)
    }
  })
}

export const FRAME_BOOTSTRAP_PATH = '__frame'

export const FRAME_BOOTSTRAP = `<!doctype html>
<html><head><meta charset="utf-8"><script>(${frameRuntime.toString()})()</script></head><body></body></html>
`
