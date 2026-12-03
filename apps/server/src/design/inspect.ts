function inspectFrame(selectors: string[]): unknown {
  type Rgba = [number, number, number, number]
  const root = document.documentElement
  const problems: Array<{ kind: string; selector: string | null; detail: string }> = []
  const add = (kind: string, element: Element | null, detail: string): void => {
    if (problems.length < 40) problems.push({ kind, selector: element ? selectorFor(element) : null, detail })
  }
  const selectorFor = (element: Element): string => {
    const parts: string[] = []
    let current: Element | null = element
    while (current && current !== root && parts.length < 5) {
      if (current.id) {
        parts.unshift(`#${CSS.escape(current.id)}`)
        break
      }
      const node: Element = current
      const tag = node.tagName.toLowerCase()
      const siblings = node.parentElement ? Array.from(node.parentElement.children).filter((child) => child.tagName === node.tagName) : []
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag)
      current = node.parentElement
    }
    return parts.join(' > ') || 'html'
  }
  const box = (element: Element) => {
    const rect = element.getBoundingClientRect()
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
  }
  const visible = (element: Element): boolean => {
    const style = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0
  }
  const ownText = (element: Element): string => Array.from(element.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join('').trim()
  const parseColor = (value: string): Rgba | null => {
    const match = /^rgba?\(([^)]+)\)$/.exec(value.trim())
    if (!match) return null
    const [red, green, blue, alpha = '1'] = match[1].split(/[\s,/]+/).filter(Boolean)
    return [Number(red), Number(green), Number(blue), alpha.endsWith('%') ? Number(alpha.slice(0, -1)) / 100 : Number(alpha)]
  }
  const luminance = ([red, green, blue]: Rgba): number => {
    const [r, g, b] = [red, green, blue].map((channel) => {
      const value = channel / 255
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const background = (element: Element): Rgba | null => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.backgroundImage !== 'none') return null
      const color = parseColor(style.backgroundColor)
      if (color && color[3] >= 0.99) return color
      if (color && color[3] > 0) return null
    }
    return [255, 255, 255, 1]
  }
  const isZeroLength = (value: string): boolean => /^0(?:px|em|rem|%|pt|vw|vh)?(?:\s+0(?:px|em|rem|%|pt|vw|vh)?)*$/i.test(value.trim())
  const isTransparent = (value: string): boolean => {
    const trimmed = value.trim().toLowerCase()
    if (!trimmed || trimmed === 'transparent') return true
    const parsed = parseColor(trimmed)
    return Boolean(parsed && parsed[3] === 0)
  }
  const describe = (element: Element, detailed: boolean) => {
    const style = getComputedStyle(element)
    const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
    const compactStyle: Record<string, string> = {}
    const put = (key: string, value: string): void => {
      const trimmed = value.trim()
      if (!trimmed) return
      const lower = trimmed.toLowerCase()
      if (lower === 'none' || lower === 'auto' || lower === 'initial' || lower === 'unset') return
      if ((key === 'padding' || key === 'margin' || key === 'borderRadius' || key === 'gap') && (isZeroLength(trimmed) || lower === 'normal')) return
      if (key === 'background' && isTransparent(trimmed)) return
      if (key === 'fontWeight' && (lower === '400' || lower === 'normal')) return
      if (key === 'lineHeight' && lower === 'normal') return
      compactStyle[key] = trimmed
    }
    const display = style.display.trim().toLowerCase()
    if (detailed) {
      if (display && display !== 'block' && display !== 'inline') compactStyle.display = display
      put('fontFamily', style.fontFamily.split(',')[0] ?? '')
      put('fontSize', style.fontSize)
      put('fontWeight', style.fontWeight)
      put('lineHeight', style.lineHeight)
      put('color', style.color)
      put('background', style.backgroundColor)
      put('padding', style.padding)
      put('margin', style.margin)
      put('gap', style.gap)
      put('borderRadius', style.borderRadius)
    } else {
      if (['flex', 'inline-flex', 'grid', 'inline-grid', 'table', 'contents', 'none'].includes(display)) compactStyle.display = display
      put('fontSize', style.fontSize)
      put('color', style.color)
      put('background', style.backgroundColor)
    }
    return {
      selector: selectorFor(element),
      tag: element.tagName.toLowerCase(),
      ...(text ? { text } : {}),
      box: box(element),
      ...(Object.keys(compactStyle).length ? { style: compactStyle } : {})
    }
  }

  if (root.scrollWidth > innerWidth + 1) {
    add('horizontal-overflow', null, `Content is ${root.scrollWidth}px wide in a ${innerWidth}px frame.`)
    const outside = Array.from(document.body.querySelectorAll('*'))
      .filter((element) => visible(element) && element.getBoundingClientRect().right > innerWidth + 1)
    for (const element of outside.filter((element) => !outside.some((other) => other !== element && element.contains(other))).slice(0, 5)) {
      add('outside-frame', element, `Right edge at ${Math.round(element.getBoundingClientRect().right)}px.`)
    }
  }
  if (root.scrollHeight > innerHeight + 1) {
    add('taller-than-frame', null, `Content is ${root.scrollHeight}px tall; the frame shows ${innerHeight}px. Resize the frame or tighten the layout.`)
  }

  const texts = Array.from(document.body.querySelectorAll('*')).filter((element) => ownText(element) && visible(element)).slice(0, 250)
  for (const element of texts) {
    const style = getComputedStyle(element)
    const size = parseFloat(style.fontSize)
    if ((element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1) &&
      (['hidden', 'clip'].includes(style.overflowX) || ['hidden', 'clip'].includes(style.overflowY) || style.textOverflow === 'ellipsis')) {
      add('clipped-text', element, `"${ownText(element).slice(0, 40)}" is cut off.`)
    }
    if (size < 11) add('small-text', element, `${style.fontSize} text is hard to read.`)
    const foreground = parseColor(style.color)
    const behind = background(element)
    if (foreground && behind && foreground[3] >= 0.99) {
      const [lighter, darker] = [luminance(foreground), luminance(behind)].sort((a, b) => b - a)
      const ratio = (lighter + 0.05) / (darker + 0.05)
      const large = size >= 24 || size >= 18.66 && Number(style.fontWeight) >= 700
      if (ratio < (large ? 3 : 4.5)) add('low-contrast', element, `Contrast ${ratio.toFixed(2)}:1 is below ${large ? 3 : 4.5}:1.`)
    }
  }
  let overlaps = 0
  for (let first = 0; first < texts.length && overlaps < 10; first++) {
    for (let second = first + 1; second < texts.length && overlaps < 10; second++) {
      const [a, b] = [texts[first], texts[second]]
      if (a.contains(b) || b.contains(a)) continue
      const [ra, rb] = [a.getBoundingClientRect(), b.getBoundingClientRect()]
      const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
      const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
      if (width > 2 && height > 2) {
        overlaps++
        add('overlap', a, `Overlaps ${selectorFor(b)} by ${Math.round(width)}x${Math.round(height)}px.`)
      }
    }
  }

  const elements = selectors.length
    ? selectors.flatMap((selector): unknown[] => {
      try {
        return Array.from(document.querySelectorAll(selector)).slice(0, 20).map((element) => describe(element, true))
      } catch {
        return [{ selector, error: 'Invalid selector' }]
      }
    })
    : Array.from(document.body.querySelectorAll('h1, h2, h3, h4, p, a, button, input, select, textarea, img, nav, header, main, section, footer'))
      .filter(visible).slice(0, 60).map((element) => describe(element, false))
  return { viewport: { width: innerWidth, height: innerHeight }, document: { width: root.scrollWidth, height: root.scrollHeight }, problems, elements }
}

export function inspectScript(selectors: string[]): string {
  return `(${inspectFrame.toString()})(${JSON.stringify(selectors)})`
}
