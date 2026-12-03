import vm from 'node:vm'
import { describe, expect, test } from 'vitest'
import { inspectScript } from '../apps/server/src/design/inspect'
import { extractFrameSection, inspectFrameHeadless, outlineFrame } from '../apps/server/src/design/inspect-headless'
import { parseComponent, parseTokens, type Library } from '../apps/server/src/design/library'

function makeLibrary(overrides: {
  tokens?: Record<string, { type: string; value: string }>
  themes?: Record<string, Record<string, string>>
  components?: Record<string, string>
} = {}): Library {
  const tokens = parseTokens({ tokens: overrides.tokens ?? {}, themes: overrides.themes ?? {} })
  const components = new Map(
    Object.entries(overrides.components ?? {}).map(([name, source]) => [name, parseComponent(name, source)])
  )
  return { tokens, components }
}

describe('outlineFrame', () => {
  test('builds a compact structural outline with line ranges, tokens, and components', () => {
    const library = makeLibrary({
      tokens: {
        'color-brand': { type: 'color', value: '#1d4ed8' },
        'color-primary': { type: 'color', value: '{color-brand}' },
        'color-surface': { type: 'color', value: '#ffffff' },
        'color-unused': { type: 'color', value: '#999999' }
      },
      components: {
        badge: '<style>.badge{color:var(--color-surface)}</style><span class="badge"><slot>New</slot></span>',
        card: '<article class="card"><h3><slot name="title">Title</slot></h3><anvil-use component="badge" /><slot>Body</slot></article>'
      }
    })
    const html = [
      '<!doctype html>',
      '<html data-theme="dark">',
      '<head>',
      '  <title>Pricing</title>',
      '  <style>',
      '    body { color: var(--color-primary); }',
      '  </style>',
      '</head>',
      '<body>',
      '  <header id="top">',
      '    <nav aria-label="Main">',
      '      <a href="/docs">Docs</a>',
      '      <button type="button">Sign in</button>',
      '    </nav>',
      '  </header>',
      '  <main>',
      '    <div class="wrapper">',
      '      <h1>Simple Pricing</h1>',
      '      <anvil-use component="card">',
      '        <template slot="title">Pro</template>',
      '        Everything included',
      '      </anvil-use>',
      '      <anvil-use component="badge" />',
      '      <section id="faq">',
      '        <h2>FAQ</h2>',
      '      </section>',
      '    </div>',
      '  </main>',
      '</body>',
      '</html>'
    ].join('\n')

    const result = outlineFrame(html, library)
    expect(result.lines).toBe(30)
    expect(result.bytes).toBe(Buffer.byteLength(html, 'utf8'))
    expect(result.title).toBe('Pricing')
    expect(result.theme).toBe('dark')
    expect(result.tokensUsed).toEqual(['color-brand', 'color-primary', 'color-surface'])
    expect(result.componentsUsed).toEqual(['badge', 'card'])

    const styleNode = result.outline.find((node) => node.tag === 'style')
    expect(styleNode).toEqual({ tag: 'style', selector: 'head > style', line: 5, endLine: 7 })

    const header = result.outline.find((node) => node.tag === 'header')
    expect(header).toMatchObject({ tag: 'header', id: 'top', selector: '#top', line: 10, endLine: 15 })
    expect(header?.children?.[0]).toMatchObject({ tag: 'nav', label: 'Main', line: 11, endLine: 14 })
    expect(header?.children?.[0].children).toEqual([
      { tag: 'a', selector: '#top > nav > a', line: 12, text: 'Docs', href: '/docs' },
      { tag: 'button', selector: '#top > nav > button', line: 13, text: 'Sign in', type: 'button' }
    ])

    const main = result.outline.find((node) => node.tag === 'main')
    expect(main?.children?.map((node) => node.tag)).toEqual(['h1', 'anvil-use', 'anvil-use', 'section'])
    expect(main?.children?.[1]).toMatchObject({
      tag: 'anvil-use',
      component: 'card',
      slots: ['title', 'default'],
      text: 'Everything included',
      line: 19,
      endLine: 22
    })
    expect(main?.children?.[2]).toMatchObject({
      tag: 'anvil-use',
      component: 'badge',
      line: 23
    })
    expect(main?.children?.[2].endLine).toBeUndefined()
    expect(main?.children?.[3]).toMatchObject({ tag: 'section', id: 'faq', line: 24, endLine: 26 })
  })
})

describe('extractFrameSection', () => {
  const html = [
    '<!doctype html>',
    '<html>',
    '<body>',
    '  <header id="site-header">',
    '    <nav class="nav">',
    '      <a href="/home" data-active="true">Home</a>',
    '      <a href="/pricing" class="cta primary">Pricing</a>',
    '    </nav>',
    '  </header>',
    '  <main>',
    '    <section class="card" data-tier="free"><h2>Free</h2></section>',
    '    <section class="card featured" data-tier="pro"><h2>Pro</h2></section>',
    '    <anvil-use component="footer-cta" />',
    '  </main>',
    '</body>',
    '</html>'
  ].join('\n')

  test('slices exact line ranges and validates bounds', () => {
    const slice = extractFrameSection(html, { startLine: 4, endLine: 9 })
    expect(slice.startLine).toBe(4)
    expect(slice.endLine).toBe(9)
    expect(slice.totalLines).toBe(16)
    expect(slice.html).toContain('<header id="site-header">')
    expect(slice.html).toContain('</header>')
    expect(slice.html.split('\n')).toHaveLength(6)

    const clamped = extractFrameSection(html, { startLine: 15, endLine: 99 })
    expect(clamped.endLine).toBe(16)
    expect(clamped.html).toBe('</body>\n</html>')

    const crlf = 'line1\r\nline2\r\nline3\r\n'
    expect(extractFrameSection(crlf, { startLine: 2, endLine: 2 }).html).toBe('line2')

    expect(() => extractFrameSection(html, { startLine: 0 })).toThrow('start_line')
    expect(() => extractFrameSection(html, { startLine: 5, endLine: 3 })).toThrow('less than or equal')
  })

  test('slices by id, class, tag, attribute, child, descendant, and self-closed anvil-use selectors', () => {
    expect(extractFrameSection(html, { selector: '#site-header' })).toMatchObject({
      startLine: 4,
      endLine: 9,
      matches: 1
    })

    const featured = extractFrameSection(html, { selector: 'main > section.card.featured[data-tier="pro"]' })
    expect(featured.matches).toBe(1)
    expect(featured.html).toBe('<section class="card featured" data-tier="pro"><h2>Pro</h2></section>')

    const links = extractFrameSection(html, { selector: 'header a[href^="/"]' })
    expect(links.matches).toBe(2)
    expect(links.html).toContain('Home')
    expect(links.html).toContain('Pricing')

    const secondSection = extractFrameSection(html, { selector: 'main > section:nth-of-type(2)' })
    expect(secondSection.html).toContain('Pro')

    const selfClosed = extractFrameSection(html, { selector: 'anvil-use[component="footer-cta"]' })
    expect(selfClosed.matches).toBe(1)
    expect(selfClosed.html).toBe('<anvil-use component="footer-cta" />')

    const none = extractFrameSection(html, { selector: '.does-not-exist' })
    expect(none).toMatchObject({ matches: 0, html: '' })

    expect(() => extractFrameSection(html, { selector: 'div >' })).toThrow('Invalid CSS selector')
    expect(() => extractFrameSection(html, { selector: '   ' })).toThrow('non-empty')
  })
})

describe('inspectFrameHeadless', () => {
  test('detects missing components, unknown slots, and unexpected default content', () => {
    const library = makeLibrary({
      components: {
        header: '<header><h1><slot name="title">Default</slot></h1></header>'
      }
    })
    const html = [
      '<!doctype html>',
      '<html><body>',
      '  <anvil-use component="missing-card">Hi</anvil-use>',
      '  <anvil-use></anvil-use>',
      '  <anvil-use component="header">',
      '    <template slot="title">Welcome</template>',
      '    <template slot="subtitle">Oops</template>',
      '    Stray default text',
      '  </anvil-use>',
      '</body></html>'
    ].join('\n')

    const result = inspectFrameHeadless(html, { width: 1280, height: 800, library })
    const missing = result.problems.filter((p) => p.kind === 'missing-component')
    const unknownSlots = result.problems.filter((p) => p.kind === 'unknown-slot')
    expect(missing).toHaveLength(2)
    expect(missing[0].detail).toContain('missing-card')
    expect(missing[0].line).toBe(3)
    expect(unknownSlots).toHaveLength(2)
    expect(unknownSlots.some((p) => p.detail.includes('"subtitle"') && p.line === 7)).toBe(true)
    expect(unknownSlots.some((p) => p.detail.includes('default slot'))).toBe(true)
  })

  test('resolves tokens and data-theme overrides and flags undefined var(--token) references', () => {
    const library = makeLibrary({
      tokens: {
        'color-bg': { type: 'color', value: '#ffffff' },
        'color-surface': { type: 'color', value: '{color-bg}' },
        'color-ink': { type: 'color', value: '#111827' },
        'color-muted': { type: 'color', value: '#1e293b' }
      },
      themes: {
        dark: {
          'color-bg': '#0f172a',
          'color-ink': '#f8fafc',
          'color-muted': '#1e293b'
        }
      }
    })

    const darkHtml = `<!doctype html>
<html data-theme="dark">
<head>
  <style>
    :root { --local-pad: 16px; }
    body { background: var(--color-surface); color: var(--color-ink); padding: var(--local-pad); }
    .subtle { color: var(--color-muted); }
    .broken { border-color: var(--does-not-exist); color: var(--optional-override, var(--color-ink)); }
  </style>
</head>
<body>
  <h1>Readable dark heading</h1>
  <p class="subtle">Dark text on dark surface</p>
  <p class="broken">Uses fallback and missing token</p>
</body>
</html>`

    const result = inspectFrameHeadless(darkHtml, { width: 1280, height: 800, library })
    expect(result.theme).toBe('dark')
    expect(result.tokensUsed).toEqual(['color-bg', 'color-ink', 'color-muted', 'color-surface'])

    const undefinedTokens = result.problems.filter((p) => p.kind === 'undefined-token')
    expect(undefinedTokens).toHaveLength(1)
    expect(undefinedTokens[0].detail).toContain('--does-not-exist')

    const contrastProblems = result.problems.filter((p) => p.kind === 'low-contrast')
    expect(contrastProblems).toHaveLength(1)
    expect(contrastProblems[0].selector).toContain('p')
    expect(contrastProblems[0].detail).toContain('#1e293b')
    expect(contrastProblems[0].detail).toContain('#0f172a')
  })

  test('detects sandbox external URL violations and iframe embeds while allowing local assets and data URIs', () => {
    const html = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
  <style>
    @import url("https://cdn.example.com/reset.css");
    .hero { background-image: url("https://cdn.example.com/bg.png"); }
    .ok { background-image: url("assets/bg.png"); }
    .data { background-image: url("data:image/svg+xml,<svg/>"); }
  </style>
  <script src="https://cdn.example.com/app.js"></script>
</head>
<body>
  <a href="https://example.com">External link is allowed</a>
  <img src="https://cdn.example.com/pic.png" alt="Remote">
  <img src="assets/local.png" srcset="assets/local.png 1x, //cdn.example.com/pic@2x.png 2x" alt="Local">
  <img src="data:image/png;base64,AAAA" alt="">
  <iframe src="https://example.com/embed"></iframe>
</body>
</html>`

    const result = inspectFrameHeadless(html, { width: 1280, height: 800 })
    const external = result.problems.filter((p) => p.kind === 'external-url')
    const iframes = result.problems.filter((p) => p.kind === 'iframe-embed')
    expect(iframes).toHaveLength(1)
    expect(external.length).toBe(6)
    expect(external.some((p) => p.detail.includes('fonts.googleapis.com'))).toBe(true)
    expect(external.some((p) => p.detail.includes('reset.css'))).toBe(true)
    expect(external.some((p) => p.detail.includes('bg.png'))).toBe(true)
    expect(external.some((p) => p.detail.includes('app.js'))).toBe(true)
    expect(external.some((p) => p.detail.includes('pic.png'))).toBe(true)
    expect(external.some((p) => p.detail.includes('pic@2x.png'))).toBe(true)
    expect(external.some((p) => p.detail.includes('assets/'))).toBe(false)
    expect(external.some((p) => p.detail.includes('data:image'))).toBe(false)
    expect(external.some((p) => p.detail.includes('External link'))).toBe(false)
  })

  test('validates inline script syntax with compile-only vm.Script and never executes untrusted JS', () => {
    const marker = '__anvilHeadlessExecuted__'
    ;(globalThis as Record<string, unknown>)[marker] = false
    const html = `<!doctype html>
<html><body>
  <script>
    globalThis.${marker} = true;
    throw new Error('must never execute');
    while (true) {}
  </script>
  <script>
    const broken = (1 + ;
  </script>
  <script type="application/json">{ not valid js: [ }</script>
  <script type="module">
    export const value = 42;
  </script>
</body></html>`

    const result = inspectFrameHeadless(html, { width: 1280, height: 800 })
    expect((globalThis as Record<string, unknown>)[marker]).toBe(false)
    delete (globalThis as Record<string, unknown>)[marker]

    const scriptErrors = result.problems.filter((p) => p.kind === 'script-syntax-error')
    expect(scriptErrors).toHaveLength(1)
    expect(scriptErrors[0].line).toBe(8)
  })

  test('detects small text, fixed widths exceeding frame width, contrast, duplicate ids, missing alt, and empty interactive elements', () => {
    const html = `<!doctype html>
<html>
<head>
  <style>
    body { background: #ffffff; color: #111111; font-size: 16px; }
    .tiny { font-size: 9px; }
    .tiny-rem { font-size: 0.6rem; }
    .hidden-tiny { display: none; font-size: 8px; }
    .too-wide { width: 600px; }
    .constrained { width: 600px; max-width: 100%; }
    .min-too-wide { min-width: 500px; max-width: 100%; }
    .low { color: #9ca3af; background: #ffffff; }
    .large-ok { font-size: 24px; color: #767676; background: #ffffff; }
    .gradient-bg { color: #dddddd; background: linear-gradient(90deg, #111, #222); }
    @media (min-width: 1000px) {
      .desktop-only { width: 1200px; }
    }
  </style>
</head>
<body>
  <p class="tiny">Micro caption</p>
  <p class="tiny-rem">Tiny rem text</p>
  <p class="hidden-tiny">Not visible</p>
  <div id="dup" class="too-wide">Wide box</div>
  <div id="dup" class="constrained">Constrained box</div>
  <div class="min-too-wide">Min wide box</div>
  <div class="desktop-only">Only wide on desktop</div>
  <p class="low">Hard to read</p>
  <p class="large-ok">Large accessible text</p>
  <p class="gradient-bg">On gradient</p>
  <img src="assets/hero.png">
  <img src="assets/deco.png" alt="">
  <button></button>
  <a href="/icon"><svg viewBox="0 0 16 16"></svg></a>
  <button aria-label="Close"><svg viewBox="0 0 16 16"></svg></button>
  <a href="/home">Home</a>
</body>
</html>`

    const result = inspectFrameHeadless(html, { width: 390, height: 844 })
    expect(result.problems.filter((p) => p.kind === 'small-text')).toHaveLength(2)
    expect(result.problems.filter((p) => p.kind === 'fixed-width-overflow')).toHaveLength(2)
    expect(result.problems.filter((p) => p.kind === 'low-contrast')).toHaveLength(1)
    expect(result.problems.filter((p) => p.kind === 'duplicate-id')).toHaveLength(1)
    expect(result.problems.filter((p) => p.kind === 'missing-alt')).toHaveLength(1)
    expect(result.problems.filter((p) => p.kind === 'empty-interactive')).toHaveLength(2)
  })

  test('returns compact element descriptors by default and detailed non-default styles for explicit selectors', () => {
    const html = `<!doctype html>
<html>
<head>
  <style>
    header { display: flex; gap: 12px; padding: 16px; margin: 0px; border-radius: 0px; background: transparent; }
    h1 { font-family: Inter, sans-serif; font-size: 28px; font-weight: 700; line-height: 1.2; color: #111111; margin: 0px; }
    p { font-size: 16px; font-weight: 400; line-height: normal; padding: 0px 0px; color: #333333; }
  </style>
</head>
<body>
  <header>
    <h1>Dashboard</h1>
    <p>Overview</p>
  </header>
</body>
</html>`

    const compact = inspectFrameHeadless(html, { width: 1280, height: 800 })
    const headerCompact = compact.elements.find((el) => el.tag === 'header')
    const h1Compact = compact.elements.find((el) => el.tag === 'h1')
    expect(headerCompact?.style).toEqual({ display: 'flex' })
    expect(h1Compact?.style).toEqual({ fontSize: '28px', color: '#111111' })
    expect(h1Compact?.style).not.toHaveProperty('fontFamily')
    expect(h1Compact?.style).not.toHaveProperty('padding')
    expect(h1Compact?.style).not.toHaveProperty('margin')

    const detailed = inspectFrameHeadless(html, { width: 1280, height: 800, selectors: ['header', 'h1', 'p', 'div >'] })
    const headerDetailed = detailed.elements.find((el) => el.tag === 'header')
    const h1Detailed = detailed.elements.find((el) => el.tag === 'h1')
    const pDetailed = detailed.elements.find((el) => el.tag === 'p')
    const invalid = detailed.elements.find((el) => el.error)

    expect(headerDetailed?.style).toEqual({ display: 'flex', padding: '16px', gap: '12px' })
    expect(h1Detailed?.style).toEqual({
      fontFamily: 'Inter',
      fontSize: '28px',
      fontWeight: '700',
      lineHeight: '1.2',
      color: '#111111'
    })
    expect(pDetailed?.style).toEqual({ fontSize: '16px', color: '#333333' })
    expect(invalid).toEqual({ selector: 'div >', tag: '', error: 'Invalid selector' })
  })
})

describe('inspectScript compact descriptors', () => {
  test('omits zero/default CSS values and only returns full style details for explicit selectors', () => {
    const runLive = (selectors: string[]) => {
      const makeElement = (tag: string, text: string, styles: Record<string, string>) => ({
        tagName: tag.toUpperCase(),
        id: '',
        parentElement: null as unknown,
        children: [] as unknown[],
        childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
        textContent: text,
        scrollWidth: 100,
        clientWidth: 100,
        scrollHeight: 20,
        clientHeight: 20,
        contains: () => false,
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 20, left: 0, top: 0, right: 100, bottom: 20 }),
        _styles: {
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          fontFamily: 'Inter, sans-serif',
          fontSize: '16px',
          fontWeight: '400',
          lineHeight: 'normal',
          color: 'rgb(17, 17, 17)',
          backgroundColor: 'rgba(0, 0, 0, 0)',
          backgroundImage: 'none',
          padding: '0px',
          margin: '0px',
          gap: 'normal',
          borderRadius: '0px',
          overflowX: 'visible',
          overflowY: 'visible',
          textOverflow: 'clip',
          ...styles
        }
      })

      const h1 = makeElement('h1', 'Hello', { fontSize: '28px', fontWeight: '700', padding: '8px', lineHeight: '34px' })
      const nav = makeElement('nav', '', { display: 'flex', gap: '12px' })
      const body = {
        tagName: 'BODY',
        id: '',
        parentElement: null,
        children: [nav, h1],
        querySelectorAll: (sel: string) => (sel === 'h1' ? [h1] : [nav, h1])
      }
      nav.parentElement = body
      h1.parentElement = body
      const documentElement = { scrollWidth: 800, scrollHeight: 600 }
      const sandbox = {
        innerWidth: 800,
        innerHeight: 600,
        Node: { TEXT_NODE: 3 },
        CSS: { escape: (value: string) => value },
        getComputedStyle: (el: { _styles?: Record<string, string> }) => el._styles ?? { display: 'block', backgroundImage: 'none', backgroundColor: 'rgb(255, 255, 255)' },
        document: {
          documentElement,
          body,
          querySelectorAll: (sel: string) => (sel === 'h1' ? [h1] : [nav, h1])
        }
      }
      const script = inspectScript(selectors)
      return new vm.Script(script).runInNewContext(sandbox) as {
        elements: Array<{ selector: string; tag: string; text?: string; style?: Record<string, string> }>
      }
    }

    const compact = runLive([])
    const compactH1 = compact.elements.find((el) => el.tag === 'h1')
    const compactNav = compact.elements.find((el) => el.tag === 'nav')
    expect(compactH1?.style).toEqual({ fontSize: '28px', color: 'rgb(17, 17, 17)' })
    expect(compactH1?.style).not.toHaveProperty('padding')
    expect(compactH1?.style).not.toHaveProperty('margin')
    expect(compactH1?.style).not.toHaveProperty('background')
    expect(compactNav?.text).toBeUndefined()
    expect(compactNav?.style).toEqual({ display: 'flex', fontSize: '16px', color: 'rgb(17, 17, 17)' })

    const detailed = runLive(['h1'])
    expect(detailed.elements).toHaveLength(1)
    expect(detailed.elements[0].style).toEqual({
      fontFamily: 'Inter',
      fontSize: '28px',
      fontWeight: '700',
      lineHeight: '34px',
      color: 'rgb(17, 17, 17)',
      padding: '8px'
    })
    expect(detailed.elements[0].style).not.toHaveProperty('margin')
    expect(detailed.elements[0].style).not.toHaveProperty('gap')
    expect(detailed.elements[0].style).not.toHaveProperty('borderRadius')
    expect(detailed.elements[0].style).not.toHaveProperty('background')
  })
})

describe('inspectFrameHeadless expanded components and color models', () => {
  test('inspects expanded component styles, nested data-theme scopes, and hsl/rgba contrast', () => {
    const library = makeLibrary({
      tokens: {
        'surface-bg': { type: 'color', value: '#ffffff' },
        'surface-ink': { type: 'color', value: '#111111' }
      },
      themes: {
        dark: {
          'surface-bg': '#0b1120',
          'surface-ink': '#1e293b'
        }
      },
      components: {
        badge: '<style>.badge { font-size: 9px; color: hsl(0 0% 80%); background: #fff; }</style><span class="badge"><slot>New</slot></span>'
      }
    })
    const html = `<!doctype html>
<html>
<head>
  <style>
    body { background: rgb(255 255 255); color: var(--surface-ink); }
    .panel { background: var(--surface-bg); color: var(--surface-ink); }
    .overlay { background: rgba(0, 0, 0, 0.1); color: rgba(255, 255, 255, 0.9); }
  </style>
</head>
<body>
  <anvil-use component="badge">Beta</anvil-use>
  <section class="panel" data-theme="dark">
    <p>Low contrast in nested dark scope</p>
  </section>
  <div class="overlay">Light text on faint overlay</div>
</body>
</html>`

    const result = inspectFrameHeadless(html, { width: 1280, height: 800, library })
    expect(result.componentsUsed).toEqual(['badge'])
    expect(result.problems.some((p) => p.kind === 'small-text')).toBe(true)
    expect(result.problems.filter((p) => p.kind === 'low-contrast').length).toBe(3)
  })
})
