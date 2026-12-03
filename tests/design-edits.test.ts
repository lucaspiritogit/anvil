import { expect, test } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Design, DesignCanvas, DesignElementEdit } from '@anvil/protocol/design'
import type { Task } from '@anvil/protocol/types'
import { applyElementEdits, frameRevision, sanitizeAttribute, sanitizeStyle, stampSource } from '../apps/server/src/design/edits'
import { createDesigns } from '../apps/server/src/design/designs'
import { callDesignTool } from '../apps/server/src/design-tools/server'
import { validateIpcRequest } from '../apps/server/src/handlers/validation'
import { onTestCleanup } from './test-cleanup'
import { HOME_FRAME_HTML, seedHomeFrame } from './design-fixtures'

const PAGE = `<!doctype html>
<html lang="en">
<head>
  <title>Pricing</title>
  <style>.card { color: red }</style>
</head>
<body>
  <header class="top" style="padding: 8px; color: red">
    <h1>Simple   pricing</h1>
    <p>
      Pay for what you use
    </p>
  </header>
  <ul>
    <li>One</li>
    <li>Two <b>bold</b> tail</li>
    <li>Three</li>
  </ul>
  <img src="assets/a.png" alt="A"><input placeholder='Your "name"' disabled>
  <svg viewBox="0 0 1 1"><path d="M0 0"/></svg>
  <script>document.title = '<b>'</script>
</body>
</html>
`

const at = (source: string, snippet: string): string => {
  const offset = source.indexOf(snippet)
  if (offset < 0) throw new Error(`Missing ${snippet}`)
  return String(offset)
}
const edit = (source: string, ...operations: DesignElementEdit[]) => applyElementEdits(source, operations)
const changedSpan = (before: string, after: string): [string, string] => {
  let prefix = 0
  while (prefix < before.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++
  return [before.slice(prefix, before.length - suffix), after.slice(prefix, after.length - suffix)]
}

test('stamps mark source elements with their offset and leave head, scripts and svg internals alone', () => {
  const stamped = stampSource(PAGE)
  expect(stamped.replace(/ data-anvil-s="\d+"/g, '')).toBe(PAGE)
  expect(stamped).toContain(`<h1 data-anvil-s="${at(PAGE, '<h1')}">Simple   pricing</h1>`)
  expect(stamped).toContain(`<body data-anvil-s="${at(PAGE, '<body')}">`)
  expect(stamped).toContain(`<svg data-anvil-s="${at(PAGE, '<svg')}" viewBox="0 0 1 1"><path d="M0 0"/></svg>`)
  for (const untouched of ['<html lang="en">', '<head>', '<title>', '<style>', '<script>']) expect(stamped).toContain(untouched)
  expect(stampSource('')).toBe('')
  expect(stampSource('<p>Loose<li>fragment')).toBe('<p data-anvil-s="0">Loose<li data-anvil-s="8">fragment')
  expect(frameRevision(PAGE)).toMatch(/^[a-f0-9]{16}$/)
  expect(frameRevision(PAGE)).not.toBe(frameRevision(`${PAGE} `))
})

test('setText replaces only the text and escapes it', () => {
  const heading = edit(PAGE, { type: 'setText', target: at(PAGE, '<h1'), text: '  Fair & <simple> plans ' })
  expect(changedSpan(PAGE, heading.source)).toEqual(['Simple   pricing', 'Fair &amp; &lt;simple&gt; plans'])
  expect(heading.targets).toEqual([at(PAGE, '<h1')])

  const paragraph = edit(PAGE, { type: 'setText', target: at(PAGE, '<p>'), text: 'Pay monthly' })
  expect(paragraph.source).toContain('<p>\n      Pay monthly\n    </p>')
  expect(changedSpan(PAGE, paragraph.source)).toEqual(['for what you use', 'monthly'])

  const mixed = at(PAGE, '<li>Two')
  expect(() => edit(PAGE, { type: 'setText', target: mixed, text: 'x' })).toThrow('contains other elements')
  expect(() => edit(PAGE, { type: 'setText', target: mixed, text: 'x', child: 1 })).toThrow('not a text node')
  expect(edit(PAGE, { type: 'setText', target: mixed, text: 'end', child: 2 }).source).toContain('<li>Two <b>bold</b> end</li>')
  expect(edit(PAGE, { type: 'setText', target: mixed, text: 'Second', child: 0 }).source).toContain('<li>Second <b>bold</b> tail</li>')
  expect(() => edit(PAGE, { type: 'setText', target: at(PAGE, '<img'), text: 'x' })).toThrow('no text to edit')
  expect(edit('<div></div>', { type: 'setText', target: '0', text: 'Filled' }).source).toBe('<div>Filled</div>')
  expect(edit('<p>Unclosed', { type: 'setText', target: '0', text: 'Closed' }).source).toBe('<p>Closed')
})

test('setStyle sets, replaces and removes single declarations in place', () => {
  const header = at(PAGE, '<header')
  const updated = edit(PAGE, { type: 'setStyle', target: header, styles: { color: 'blue', 'Margin-Top': '4px' } })
  expect(changedSpan(PAGE, updated.source)).toEqual(['red', 'blue; margin-top: 4px'])
  expect(updated.source).toContain('<header class="top" style="padding: 8px; color: blue; margin-top: 4px">')

  expect(edit(PAGE, { type: 'setStyle', target: header, styles: { padding: null } }).source).toContain('<header class="top" style="color: red">')
  expect(edit(PAGE, { type: 'setStyle', target: header, styles: { padding: null, color: '' } }).source).toContain('<header class="top">\n')
  const added = edit(PAGE, { type: 'setStyle', target: at(PAGE, '<h1'), styles: { 'font-family': '"Inter", sans-serif', '--gap': '2px' } })
  expect(changedSpan(PAGE, added.source)).toEqual(['', ' style="font-family: &quot;Inter&quot;, sans-serif; --gap: 2px"'])
  expect(edit(`<p style='color:red;background:url("a;b.png")'>x</p>`, { type: 'setStyle', target: '0', styles: { color: 'var(--ink)', top: '0' } }).source)
    .toBe(`<p style='color:var(--ink);background:url("a;b.png");top:0'>x</p>`)
  expect(edit('<p style="color: red;">x</p>', { type: 'setStyle', target: '0', styles: { top: '0' } }).source).toBe('<p style="color: red; top: 0;">x</p>')
  expect(edit('<p style=color:red>x</p>', { type: 'setStyle', target: '0', styles: { color: 'rgb(0 0 0 / 50%)' } }).source).toBe('<p style="rgb(0 0 0 / 50%)">x</p>'.replace('"rgb', '"color:rgb'))
})

test('style and attribute values are sanitised', () => {
  for (const [property, value] of [
    ['color', 'red; position: fixed'], ['color', 'red } body { display: none'], ['width', 'expression(alert(1))'], ['background', 'url(https://evil.test/x.png)'],
    ['background', 'url("//evil.test/x.png")'], ['background', 'url( JaVaScRiPt:alert(1) )'], ['background', 'image-set("https://evil.test/a.png" 1x)'],
    ['background', 'url(data:text/html,<b>)'], ['color', 'red /* x'], ['color', '\\72 ed'], ['content', '"open'], ['width', 'calc(1px'],
    ['color', 'x'.repeat(501)], ['behavior', 'url(a.htc)'], ['bad prop', 'red'], ['color:red;x', 'red'], ['', 'red']
  ]) expect(() => sanitizeStyle(property, value), `${property}: ${value}`).toThrow()
  expect(sanitizeStyle('Background-Image', ' url("../assets/hero.png") ')).toEqual({ property: 'background-image', value: 'url("../assets/hero.png")' })
  expect(sanitizeStyle('background', 'url(data:image/png;base64,AAAA//8=)'.replace(';', '%3B')).property).toBe('background')
  expect(sanitizeStyle('--Brand', 'linear-gradient(90deg, #fff, var(--x))')).toEqual({ property: '--Brand', value: 'linear-gradient(90deg, #fff, var(--x))' })
  expect(sanitizeStyle('content', '"Note: hello"').value).toBe('"Note: hello"')

  for (const [name, value] of [
    ['src', 'https://evil.test/a.png'], ['src', '//evil.test/a.png'], ['src', 'java\tscript:alert(1)'], ['src', 'data:text/html,x'],
    ['href', 'javascript:alert(1)'], ['href', ' JavaScript:alert(1)'], ['href', 'data:text/html,x'], ['alt', 'line\nbreak'], ['alt', 'x'.repeat(2_001)],
    ['onclick', 'alert(1)'], ['style', 'color:red'], ['id', 'x']
  ]) expect(() => sanitizeAttribute(name, value), `${name}: ${value}`).toThrow()
  for (const [name, value] of [['src', 'assets/b.png'], ['src', 'data:image/png;base64,AAAA'], ['href', 'https://example.com/a?b=1&c=2'], ['href', '#top'], ['href', 'mailto:a@b.co'], ['class', 'a b']]) {
    expect(sanitizeAttribute(name, value)).toBe(value)
  }
})

test('setAttribute rewrites, adds and removes allowlisted attributes', () => {
  const image = at(PAGE, '<img')
  expect(changedSpan(PAGE, edit(PAGE, { type: 'setAttribute', target: image, name: 'src', value: 'assets/b.png' }).source)).toEqual(['a', 'b'])
  expect(edit(PAGE, { type: 'setAttribute', target: image, name: 'alt', value: 'Tom & "Jerry"' }).source).toContain('<img src="assets/a.png" alt="Tom &amp; &quot;Jerry&quot;">')
  expect(edit(PAGE, { type: 'setAttribute', target: image, name: 'alt', value: null }).source).toContain('<img src="assets/a.png"><input')
  expect(edit(PAGE, { type: 'setAttribute', target: image, name: 'class', value: 'hero' }).source).toContain('<img src="assets/a.png" alt="A" class="hero">')
  const input = at(PAGE, '<input')
  expect(edit(PAGE, { type: 'setAttribute', target: input, name: 'placeholder', value: 'It\'s "you"' }).source).toContain(`<input placeholder='It&#39;s "you"' disabled>`)
  expect(edit('<input value>', { type: 'setAttribute', target: '0', name: 'value', value: '1' }).source).toBe('<input value="1">')
  expect(edit('<input value=a />', { type: 'setAttribute', target: '0', name: 'value', value: 'b c' }).source).toBe('<input value="b c" />')
  expect(() => edit(PAGE, { type: 'setAttribute', target: image, name: 'src', value: 'https://evil.test/a.png' })).toThrow('design directory')
  expect(() => edit(PAGE, { type: 'setAttribute', target: image, name: 'onerror' as 'src', value: 'x' })).toThrow('cannot be edited')
})

test('move, remove and duplicate splice whole elements and keep the surrounding formatting', () => {
  const [one, two, three] = [at(PAGE, '<li>One'), at(PAGE, '<li>Two'), at(PAGE, '<li>Three')]
  const list = at(PAGE, '<ul>')
  const lines = (source: string): string => source.slice(source.indexOf('  <ul>'), source.indexOf('</ul>') + 6)
  const rest = (source: string): string => source.replace(lines(source), '')

  const first = edit(PAGE, { type: 'move', target: three, reference: one, position: 'before' })
  expect(lines(first.source)).toBe('  <ul>\n    <li>Three</li>\n    <li>One</li>\n    <li>Two <b>bold</b> tail</li>\n  </ul>\n')
  expect(rest(first.source)).toBe(rest(PAGE))
  expect(first.targets).toEqual([one])
  expect(lines(edit(PAGE, { type: 'move', target: one, reference: two, position: 'after' }).source))
    .toBe('  <ul>\n    <li>Two <b>bold</b> tail</li>\n    <li>One</li>\n    <li>Three</li>\n  </ul>\n')
  const last = edit(PAGE, { type: 'move', target: one, reference: list, position: 'inside' })
  expect(lines(last.source)).toBe('  <ul>\n    <li>Two <b>bold</b> tail</li>\n    <li>Three</li>\n    <li>One</li>\n  </ul>\n')
  expect(last.source.slice(Number(last.targets[0]))).toMatch(/^<li>One<\/li>/)
  const out = edit(PAGE, { type: 'move', target: at(PAGE, '<h1'), reference: at(PAGE, '<header'), position: 'after' })
  expect(out.source).toContain('  <header class="top" style="padding: 8px; color: red">\n    <p>\n      Pay for what you use\n    </p>\n  </header>\n  <h1>Simple   pricing</h1>\n  <ul>')
  expect(edit('<a>1</a><b>2</b><i>3</i>', { type: 'move', target: '16', reference: '0', position: 'before' }).source).toBe('<i>3</i><a>1</a><b>2</b>')
  expect(edit('<div><a>1</a></div><p>2</p>', { type: 'move', target: '19', reference: '0', position: 'inside' }).source).toBe('<div><a>1</a><p>2</p></div>')

  expect(() => edit(PAGE, { type: 'move', target: list, reference: one, position: 'after' })).toThrow('into itself')
  expect(() => edit(PAGE, { type: 'move', target: one, reference: one, position: 'before' })).toThrow('into itself')
  expect(() => edit(PAGE, { type: 'move', target: one, reference: at(PAGE, '<img'), position: 'inside' })).toThrow('cannot contain')
  expect(() => edit(PAGE, { type: 'move', target: one, reference: at(PAGE, '<body'), position: 'after' })).toThrow('Cannot move an element beside <body>')
  expect(() => edit(PAGE, { type: 'remove', target: at(PAGE, '<body') })).toThrow('Cannot remove <body>')

  const removed = edit(PAGE, { type: 'remove', target: two })
  expect(lines(removed.source)).toBe('  <ul>\n    <li>One</li>\n    <li>Three</li>\n  </ul>\n')
  expect(rest(removed.source)).toBe(rest(PAGE))
  expect(removed.targets).toEqual([null])
  expect(edit(PAGE, { type: 'remove', target: at(PAGE, '<img') }).source).toContain('\n  <input placeholder')

  const copied = edit(PAGE, { type: 'duplicate', target: two })
  expect(lines(copied.source)).toBe('  <ul>\n    <li>One</li>\n    <li>Two <b>bold</b> tail</li>\n    <li>Two <b>bold</b> tail</li>\n    <li>Three</li>\n  </ul>\n')
  expect(rest(copied.source)).toBe(rest(PAGE))
  expect(copied.targets).toEqual([String(Number(three))])
  expect(edit('<a>1</a><b>2</b>', { type: 'duplicate', target: '0' })).toEqual({ source: '<a>1</a><a>1</a><b>2</b>', targets: ['8'] })
})

test('a batch addresses elements by their ids in the loaded revision and reports where they ended up', () => {
  const [one, two, three] = [at(PAGE, '<li>One'), at(PAGE, '<li>Two'), at(PAGE, '<li>Three')]
  const result = edit(PAGE,
    { type: 'setText', target: at(PAGE, '<h1'), text: 'A much longer heading than before' },
    { type: 'move', target: three, reference: one, position: 'before' },
    { type: 'setStyle', target: three, styles: { color: 'green' } },
    { type: 'remove', target: two },
    { type: 'setText', target: one, text: 'First' },
    { type: 'duplicate', target: three }
  )
  expect(result.source).toContain('  <ul>\n    <li style="color: green">Three</li>\n    <li style="color: green">Three</li>\n    <li>First</li>\n  </ul>\n')
  expect(result.source).toContain('<h1>A much longer heading than before</h1>')
  const landed = (id: string | null): string => result.source.slice(Number(id)).split('\n')[0]
  expect(result.targets.map((id) => id === null ? null : landed(id))).toEqual([
    '<h1>A much longer heading than before</h1>', '<li style="color: green">Three</li>', '<li style="color: green">Three</li>', null, '<li>First</li>', '<li style="color: green">Three</li>'
  ])
  expect(new Set(result.targets).size).toBe(5)
  expect(() => edit(PAGE, { type: 'remove', target: two }, { type: 'setText', target: two, text: 'x' })).toThrow('Element not found')
  expect(() => edit(PAGE, { type: 'remove', target: at(PAGE, '<ul>') }, { type: 'setText', target: one, text: 'x' })).toThrow('Element not found')
  expect(() => edit(PAGE, { type: 'remove', target: String(Number(one) + 1) })).toThrow('Element not found')
  expect(() => edit(PAGE, { type: 'remove', target: at(PAGE, '<path') })).toThrow('Element not found')
  expect(() => edit(PAGE, { type: 'remove', target: at(PAGE, '<script') })).toThrow('Element not found')
  expect(() => applyElementEdits(PAGE, [])).toThrow('1 to 100')
})

const INSTANCES = `<main>
  <anvil-use component="card" class="wide"><template slot="title">Pro</template><p>Slot <em>copy</em></p></anvil-use>
  <anvil-use component="button" href="/buy">Buy</anvil-use>
  <anvil-use component="button"/>
  <footer>After</footer>
</main>
`

test('canvas drags, resizes and nudges persist as group moves and inline styles with ids to re-select', () => {
  const items = ['<li>One', '<li>Two', '<li>Three'].map((snippet) => at(PAGE, snippet))
  const group = edit(PAGE,
    { type: 'move', target: items[1], reference: items[0], position: 'before' },
    { type: 'move', target: items[2], reference: items[1], position: 'after' })
  expect(group.source).toContain('<ul>\n    <li>Two <b>bold</b> tail</li>\n    <li>Three</li>\n    <li>One</li>\n  </ul>')
  expect(group.targets).toEqual([at(group.source, '<li>Two'), at(group.source, '<li>Three')])

  const header = at(PAGE, '<header')
  const styled = edit(PAGE,
    { type: 'setStyle', target: header, styles: { translate: '12px -4px' } },
    { type: 'setStyle', target: header, styles: { width: '320px', height: '48px', 'flex-basis': null } },
    { type: 'setStyle', target: at(PAGE, '<h1'), styles: { left: '20px', top: '8px' } })
  expect(styled.source).toContain('<header class="top" style="padding: 8px; color: red; translate: 12px -4px; width: 320px; height: 48px">')
  expect(styled.source).toContain('<h1 style="left: 20px; top: 8px">Simple   pricing</h1>')
  expect(styled.targets).toEqual([header, header, at(styled.source, '<h1')])

  const reset = edit(styled.source, { type: 'setStyle', target: header, styles: { translate: null, width: null, height: null } },
    { type: 'setStyle', target: at(styled.source, '<h1'), styles: { left: null, top: null } })
  expect(reset.source).toBe(PAGE)

  const copies = edit(PAGE, { type: 'duplicate', target: items[0] }, { type: 'remove', target: items[2] })
  expect(copies.source).toContain('<ul>\n    <li>One</li>\n    <li>One</li>\n    <li>Two <b>bold</b> tail</li>\n  </ul>')
  expect(copies.targets).toEqual([String(Number(items[0]) + '<li>One</li>\n    '.length), null])

  const selection = {
    frameId: 'home', frameName: 'Home', selector: '#one', tag: 'div', text: 'One', html: '<div id="one">One</div>',
    box: { x: 0, y: 0, width: 80, height: 40 }, source: '12', offset: true
  }
  expect(validateIpcRequest('designs:select', [{ workspaceId: 'default', designId: 'design-1', selection: [selection] }]).selection[0].offset).toBe(true)
})

test('component instances allow instance operations and slot text only', () => {
  const card = at(INSTANCES, '<anvil-use component="card"')
  const button = at(INSTANCES, '<anvil-use component="button" href')
  const empty = at(INSTANCES, '<anvil-use component="button"/>')
  const footer = at(INSTANCES, '<footer')
  const slotted = at(INSTANCES, '<p>Slot')

  expect(changedSpan(INSTANCES, edit(INSTANCES, { type: 'setText', target: button, text: 'Buy now' }).source)).toEqual(['', ' now'])
  expect(changedSpan(INSTANCES, edit(INSTANCES, { type: 'setText', target: card, text: 'Team', slot: 'title' }).source)).toEqual(['Pro', 'Team'])
  expect(edit(INSTANCES, { type: 'setText', target: slotted, text: 'Body', child: 0 }).source).toContain('<p>Body <em>copy</em></p>')
  expect(edit(INSTANCES, { type: 'setText', target: at(INSTANCES, '<em>'), text: 'text' }).source).toContain('<em>text</em>')
  expect(() => edit(INSTANCES, { type: 'setText', target: card, text: 'x' })).toThrow('no plain text content')
  expect(() => edit(INSTANCES, { type: 'setText', target: card, text: 'x', slot: 'missing' })).toThrow('missing slot')
  expect(() => edit(INSTANCES, { type: 'setText', target: empty, text: 'x' })).toThrow('no plain text content')
  expect(() => edit(INSTANCES, { type: 'setText', target: footer, text: 'x', slot: 'title' })).toThrow('not a component instance')
  expect(() => edit(INSTANCES, { type: 'setAttribute', target: button, name: 'href', value: '/x' })).toThrow('component instance')

  expect(edit(INSTANCES, { type: 'setStyle', target: button, styles: { 'margin-top': '8px' } }).source).toContain('<anvil-use component="button" href="/buy" style="margin-top: 8px">Buy</anvil-use>')
  expect(edit(INSTANCES, { type: 'remove', target: empty }).source).toBe(INSTANCES.replace('  <anvil-use component="button"/>\n', ''))
  expect(edit(INSTANCES, { type: 'duplicate', target: empty }).source).toContain('  <anvil-use component="button"/>\n  <anvil-use component="button"/>\n  <footer>')
  expect(edit(INSTANCES, { type: 'move', target: empty, reference: card, position: 'before' }).source)
    .toBe(INSTANCES.replace('  <anvil-use component="button"/>\n', '').replace('  <anvil-use component="card"', '  <anvil-use component="button"/>\n  <anvil-use component="card"'))
  expect(edit(INSTANCES, { type: 'move', target: footer, reference: empty, position: 'before' }).source).toContain('  <footer>After</footer>\n  <anvil-use component="button"/>\n</main>')
  expect(edit(INSTANCES, { type: 'move', target: slotted, reference: footer, position: 'after' }).source).toContain('</template></anvil-use>')

  for (const [reference, position] of [[card, 'inside'], [button, 'inside'], [empty, 'inside'], [slotted, 'before'], [slotted, 'inside']] as const) {
    expect(() => edit(INSTANCES, { type: 'move', target: footer, reference, position }), `${position} ${reference}`).toThrow('into a component instance')
  }
})

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'anvil-design-edits-'))
  const designs: Design[] = []
  const sent: Array<{ channel: string; payload: any }> = []
  const clock = { now: 10_000 }
  const service = createDesigns({
    getWorkspaceDirectory: () => home, getDesigns: () => designs, addDesign: (design: Design) => { designs.push(design); return design },
    renameDesign: () => undefined, removeDesign: () => {}, getTasks: () => [] as Task[],
    getProjects: () => [], setDesignProject: () => undefined
  }, (channel, payload) => { sent.push({ channel, payload }) }, () => clock.now)
  onTestCleanup(() => { service.close(); rmSync(home, { recursive: true, force: true }) })
  return { home, service, sent, clock }
}

test('canvas html is stamped and versioned while agent reads, renders and disk stay clean', async () => {
  const { home, service, sent } = fixture()
  const design = await service.create('default', 'Edits')
  const directory = join(home, 'designs', design.id)
  seedHomeFrame(directory)
  const file = join(directory, 'frames', 'home.html')
  const owner = { workspaceId: 'default', designId: design.id, taskId: 'task' }
  await callDesignTool(service, owner, 'design_component_set', { name: 'card', html: '<style>.card{color:red}</style><div class="card"><h3><slot name="title">Plan</slot></h3><span>inner</span><slot></slot></div>' })
  const source = '<!doctype html>\n<html><body>\n  <h1 style="color: red">Title</h1>\n  <anvil-use component="card" class="wide"><template slot="title">Pro</template><p>Slot</p></anvil-use>\n</body></html>\n'
  writeFileSync(file, source)

  const content = await service.frameContent('default', design.id, 'home')
  const [instance, slot, heading] = [at(source, '<anvil-use'), at(source, '<p>Slot'), at(source, '<h1')]
  expect(content.revision).toBe(frameRevision(source))
  expect(content.html).toContain(`<h1 data-anvil-s="${heading}" style="color: red">Title</h1>`)
  expect(content.html).toContain(`<div class="card wide" data-anvil-s="${instance}" data-anvil-component="card"><h3><!--anvil-slot:title-->Pro<!--/anvil-slot--></h3><span>inner</span><p data-anvil-s="${slot}">Slot</p></div>`)
  expect(content.html).toContain('<style data-anvil-components>')

  expect(readFileSync(file, 'utf8')).toBe(source)
  expect(await callDesignTool(service, owner, 'design_frame_get', { frame_id: 'home' })).toEqual({
    frame_id: 'home',
    html: source,
    lines: 5,
    bytes: Buffer.byteLength(source, 'utf8'),
    tokensUsed: [],
    componentsUsed: ['card']
  })
  expect(JSON.stringify(await callDesignTool(service, owner, 'design_frame_get', { frame_id: 'home', composed: true }))).not.toContain('data-anvil-s')
  expect((await service.renderRequest('default', design.id, 'home', { capture: true })).html).not.toContain('data-anvil-s')

  const before = sent.length
  const result = await service.editElement('default', design.id, 'home', content.revision, [
    { type: 'setText', target: heading, text: 'Pricing' },
    { type: 'setStyle', target: heading, styles: { color: 'blue' } },
    { type: 'setText', target: instance, slot: 'title', text: 'Team' },
    { type: 'setText', target: slot, text: 'Body' },
    { type: 'setStyle', target: instance, styles: { margin: '4px' } }
  ])
  const edited = source.replace('color: red">Title', 'color: blue">Pricing').replace('>Pro<', '>Team<').replace('<p>Slot', '<p>Body').replace('class="wide">', 'class="wide" style="margin: 4px">')
  expect(readFileSync(file, 'utf8')).toBe(edited)
  expect(result).toMatchObject({ revision: frameRevision(edited), targets: [heading, heading, String(edited.indexOf('<anvil-use')), String(edited.indexOf('<p>Body')), String(edited.indexOf('<anvil-use'))] })
  expect(result.html).toBe((await service.frameContent('default', design.id, 'home')).html)
  expect(result.html).toContain('<h3><!--anvil-slot:title-->Team<!--/anvil-slot--></h3>')
  expect(sent.slice(before)).toEqual([{ channel: 'design:frame', payload: { designId: design.id, frameId: 'home', html: result.html, revision: result.revision, phase: 'final' } }])
  expect(service.activity('default', design.id)).toBeNull()
  expect(await callDesignTool(service, owner, 'design_frame_edit', { frame_id: 'home', old_str: '<h1 style="color: blue">Pricing</h1>', new_str: '<h1>Plans</h1>' })).toBeTruthy()
  await service.frames.turnEnded(design.id, 'task')

  await expect(service.editElement('default', design.id, 'home', result.revision, [{ type: 'remove', target: heading }])).rejects.toThrow('Frame changed since it was loaded')
  const stale = await service.frameContent('default', design.id, 'home')
  await expect(service.editElement('default', design.id, 'home', stale.revision, [{ type: 'remove', target: '99999' }])).rejects.toThrow('Element not found')
  await expect(service.editElement('default', design.id, 'home', stale.revision, [
    { type: 'setText', target: heading, text: 'Kept out' }, { type: 'setAttribute', target: at(readFileSync(file, 'utf8'), '<anvil-use'), name: 'class', value: 'x' }
  ])).rejects.toThrow('component instance')
  expect((await service.frameContent('default', design.id, 'home')).revision).toBe(stale.revision)
  await expect(service.editElement('default', design.id, 'missing', stale.revision, [{ type: 'remove', target: heading }])).rejects.toThrow('not found')

  const racing = await Promise.allSettled(['First', 'Second'].map((text) => service.editElement('default', design.id, 'home', stale.revision, [{ type: 'setText', target: heading, text }])))
  expect(racing.map((entry) => entry.status)).toEqual(['fulfilled', 'rejected'])
  expect(readFileSync(file, 'utf8')).toContain('<h1>First</h1>')
})

test('edits are refused on locked frames and while the agent writes the frame', async () => {
  const { home, service } = fixture()
  const design = await service.create('default', 'Guards')
  const directory = join(home, 'designs', design.id)
  seedHomeFrame(directory)
  const owner = { workspaceId: 'default', designId: design.id, taskId: 'task' }
  const remove = async (frameId: string) => {
    const { html, revision } = await service.frameContent('default', design.id, frameId)
    return service.editElement('default', design.id, frameId, revision, [{ type: 'remove', target: /<h1 data-anvil-s="(\d+)"/.exec(html)![1] }])
  }

  const canvas = JSON.parse(readFileSync(join(directory, 'canvas.json'), 'utf8')) as DesignCanvas
  writeFileSync(join(directory, 'frames', 'baseline.html'), '<h1>Baseline</h1>')
  writeFileSync(join(directory, 'canvas.json'), JSON.stringify({ frames: [...canvas.frames, { id: 'baseline', name: 'Baseline', file: 'frames/baseline.html', width: 100, height: 100, x: 2000, y: 0, locked: true }] }))
  await expect(remove('baseline')).rejects.toThrow('locked baseline')

  await service.frames.turnStarted('default', design.id, 'task', 'Agent')
  await callDesignTool(service, owner, 'design_frame_append', { frame_id: 'home', html_chunk: '<!doctype html><h1>Streaming</h1>', start: true })
  const loaded = await service.frameContent('default', design.id, 'home')
  await expect(service.editElement('default', design.id, 'home', loaded.revision, [{ type: 'remove', target: '0' }])).rejects.toThrow('agent is writing this frame')
  await expect(service.deleteFrame('default', design.id, 'home')).rejects.toThrow('agent is writing this frame')
  await expect(service.duplicateFrame('default', design.id, 'home')).rejects.toThrow('agent is writing this frame')
  await callDesignTool(service, owner, 'design_frame_append', { frame_id: 'home', html_chunk: '<p>Done</p>', done: true })

  await callDesignTool(service, owner, 'design_frame_set', { frame_id: 'home', html: `<!doctype html><h1>Revealing</h1>${'<p>Long section of new content</p>'.repeat(40)}` })
  await expect(remove('home')).rejects.toThrow('agent is writing this frame')
  await service.frames.turnEnded(design.id, 'task')
})

test('the user renames, moves, resizes, duplicates and deletes frames without agent activity', async () => {
  const { home, service, sent } = fixture()
  const design = await service.create('default', 'Frames')
  const directory = join(home, 'designs', design.id)
  seedHomeFrame(directory)

  expect((await service.updateFrame('default', design.id, 'home', { name: ' Landing ', x: 40, width: 390 })).frame).toMatchObject({ id: 'home', name: 'Landing', x: 40, y: 0, width: 390, height: 800 })
  const { frame: copy } = await service.duplicateFrame('default', design.id, 'home')
  expect(copy).toEqual({ id: 'landing-copy', name: 'Landing copy', page: 'page-1', file: 'frames/landing-copy.html', width: 390, height: 800, x: 550, y: 0 })
  expect(readFileSync(join(directory, copy.file), 'utf8')).toBe(readFileSync(join(directory, 'frames', 'home.html'), 'utf8'))
  expect(sent.filter((entry) => entry.channel === 'design:frame').at(-1)!.payload).toMatchObject({ frameId: 'landing-copy', phase: 'final', revision: (await service.frameContent('default', design.id, 'home')).revision })
  expect((await service.duplicateFrame('default', design.id, 'home')).frame.id).toBe('landing-copy-2')

  await service.deleteFrame('default', design.id, 'home')
  expect((await service.canvas('default', design.id)).frames.map((frame) => frame.id)).toEqual(['landing-copy', 'landing-copy-2'])
  expect(() => readFileSync(join(directory, 'frames', 'home.html'))).toThrow()
  await expect(service.deleteFrame('default', design.id, 'home')).rejects.toThrow('not found')
  expect(sent.some((entry) => entry.channel === 'design:activity')).toBe(false)
  expect(sent.filter((entry) => entry.channel === 'design:changed').length).toBe(4)
})

test('edit requests are validated before they reach the engine', () => {
  const base = { workspaceId: 'default', designId: 'design', frameId: 'home', revision: 'abc123' }
  const parse = (operations: unknown, extra: object = {}) => validateIpcRequest('designs:editElement', [{ ...base, ...extra, operations }])
  expect(parse([
    { type: 'setText', target: '12', text: '', child: 0 }, { type: 'setStyle', target: '12', styles: { color: null, top: '1px' } },
    { type: 'setAttribute', target: '12', name: 'href', value: null }, { type: 'move', target: '12', reference: '30', position: 'inside' },
    { type: 'remove', target: '12' }, { type: 'duplicate', target: '12' }
  ])).toMatchObject({ revision: 'abc123' })
  for (const operations of [
    [], [{ type: 'explode', target: '1' }], [{ type: 'remove', target: 'h1' }], [{ type: 'remove', target: '1', extra: true }], [null],
    [{ type: 'setAttribute', target: '1', name: 'onclick', value: 'x' }], [{ type: 'move', target: '1', reference: '2', position: 'under' }],
    [{ type: 'setStyle', target: '1', styles: {} }], [{ type: 'setStyle', target: '1', styles: { color: 1 } }], [{ type: 'setText', target: '1', text: 'x', child: -1 }],
    Array.from({ length: 101 }, () => ({ type: 'remove', target: '1' }))
  ]) expect(() => parse(operations), JSON.stringify(operations).slice(0, 80)).toThrow('Invalid IPC request')
  expect(() => parse([{ type: 'remove', target: '1' }], { revision: 'NOT HEX' })).toThrow('Invalid IPC request')
  expect(validateIpcRequest('designs:updateFrame', [{ workspaceId: 'default', designId: 'design', frameId: 'home', patch: { name: 'Home', x: -10.5, width: 390 } }])).toMatchObject({ patch: { name: 'Home', x: -10.5, width: 390 } })
  for (const patch of [{ width: 0 }, { page: 'other' }, { name: '' }, { x: Infinity }]) {
    expect(() => validateIpcRequest('designs:updateFrame', [{ workspaceId: 'default', designId: 'design', frameId: 'home', patch }])).toThrow('Invalid IPC request')
  }
})

async function historyFixture() {
  const context = fixture()
  const design = await context.service.create('default', 'History')
  const directory = join(context.home, 'designs', design.id)
  seedHomeFrame(directory)
  const file = join(directory, 'frames', 'home.html')
  const heading = at(HOME_FRAME_HTML, '<h1')
  const setText = async (text: string) => {
    const { revision } = await context.service.frameContent('default', design.id, 'home')
    return context.service.editElement('default', design.id, 'home', revision, [{ type: 'setText', target: heading, text }])
  }
  const offset = async (target: string, translate: string, coalesce = true) => {
    const { revision } = await context.service.frameContent('default', design.id, 'home')
    return context.service.editElement('default', design.id, 'home', revision, [{ type: 'setStyle', target, styles: { translate } }], coalesce)
  }
  const frame = async (frameId: string) => (await context.service.canvas('default', design.id)).frames.find((entry) => entry.id === frameId)
  return {
    ...context, design, directory, file, heading, setText, offset, frame,
    undo: () => context.service.undo('default', design.id), redo: () => context.service.redo('default', design.id),
    owner: { workspaceId: 'default', designId: design.id, taskId: 'task' }
  }
}

test('undo and redo cover element edits and frame moves, duplicates and deletes', async () => {
  const { service, design, directory, file, heading, setText, frame, undo, redo, sent } = await historyFixture()
  expect(await undo()).toEqual({ applied: false, history: { undo: 0, redo: 0 } })
  expect(await redo()).toEqual({ applied: false, history: { undo: 0, redo: 0 } })

  const edited = HOME_FRAME_HTML.replace('Untitled design', 'Launch')
  expect((await setText('Launch')).history).toEqual({ undo: 1, redo: 0 })
  const before = sent.length
  const undone = await undo()
  expect(undone).toMatchObject({ applied: true, frameId: 'home', targets: [heading], revision: frameRevision(HOME_FRAME_HTML), history: { undo: 0, redo: 1 } })
  expect(undone.html).toBe((await service.frameContent('default', design.id, 'home')).html)
  expect(readFileSync(file, 'utf8')).toBe(HOME_FRAME_HTML)
  expect(sent.slice(before)).toEqual([{ channel: 'design:frame', payload: { designId: design.id, frameId: 'home', html: undone.html, revision: undone.revision, phase: 'final' } }])
  expect(await redo()).toMatchObject({ applied: true, frameId: 'home', targets: [heading], revision: frameRevision(edited), history: { undo: 1, redo: 0 } })
  expect(readFileSync(file, 'utf8')).toBe(edited)

  expect((await service.updateFrame('default', design.id, 'home', { x: 300, y: 20, width: 390, name: 'Landing' })).history).toEqual({ undo: 2, redo: 0 })
  expect((await service.updateFrame('default', design.id, 'home', { x: 300 })).history).toEqual({ undo: 2, redo: 0 })
  expect(await undo()).toEqual({ applied: true, frameId: 'home', history: { undo: 1, redo: 1 } })
  expect(await frame('home')).toMatchObject({ x: 0, y: 0, width: 1280, name: 'Home' })
  expect(await redo()).toEqual({ applied: true, frameId: 'home', history: { undo: 2, redo: 0 } })
  expect(await frame('home')).toMatchObject({ x: 300, y: 20, width: 390, name: 'Landing' })

  const { frame: copy, history } = await service.duplicateFrame('default', design.id, 'home')
  expect(history).toEqual({ undo: 3, redo: 0 })
  expect(await undo()).toEqual({ applied: true, frameId: copy.id, removed: true, history: { undo: 2, redo: 1 } })
  expect(await frame(copy.id)).toBeUndefined()
  expect(() => readFileSync(join(directory, copy.file))).toThrow()
  expect(await redo()).toMatchObject({ applied: true, frameId: copy.id, revision: frameRevision(edited), history: { undo: 3, redo: 0 } })
  expect(await frame(copy.id)).toEqual(copy)
  expect(readFileSync(join(directory, copy.file), 'utf8')).toBe(edited)

  expect(await service.deleteFrame('default', design.id, 'home')).toEqual({ undo: 4, redo: 0 })
  expect((await service.canvas('default', design.id)).frames.map((entry) => entry.id)).toEqual([copy.id])
  expect(await undo()).toMatchObject({ applied: true, frameId: 'home', revision: frameRevision(edited), history: { undo: 3, redo: 1 } })
  expect((await service.canvas('default', design.id)).frames.map((entry) => entry.id)).toEqual(['home', copy.id])
  expect(await frame('home')).toMatchObject({ x: 300, name: 'Landing', file: 'frames/home.html' })
  expect(readFileSync(file, 'utf8')).toBe(edited)
  expect(await redo()).toEqual({ applied: true, frameId: 'home', removed: true, history: { undo: 4, redo: 0 } })
  expect(() => readFileSync(file)).toThrow()
  await undo()

  await undo()
  await undo()
  expect(service.history('default', design.id)).toEqual({ undo: 1, redo: 3 })
  expect((await setText('Fresh start')).history).toEqual({ undo: 2, redo: 0 })
  expect(await redo()).toEqual({ applied: false, history: { undo: 2, redo: 0 } })
  expect(sent.some((entry) => entry.channel === 'design:activity')).toBe(false)

  await service.remove('default', design.id)
  expect(service.history('default', design.id)).toEqual({ undo: 0, redo: 0 })
})

test('undo never overwrites a frame the agent changed since the edit', async () => {
  const { service, design, file, setText, frame, undo, redo, owner } = await historyFixture()
  const { frame: copy } = await service.duplicateFrame('default', design.id, 'home')
  await service.updateFrame('default', design.id, 'home', { x: 500 })
  await setText('Mine')
  await callDesignTool(service, owner, 'design_frame_edit', { frame_id: 'home', old_str: '<h1>Mine</h1>', new_str: '<h1>Agent</h1>' })
  await service.frames.turnEnded(design.id, 'task')
  const agent = readFileSync(file, 'utf8')

  expect(await undo()).toEqual({ applied: false, frameId: 'home', message: 'Nothing to undo for this frame because it changed', history: { undo: 1, redo: 0 } })
  expect(readFileSync(file, 'utf8')).toBe(agent)
  expect(await frame('home')).toMatchObject({ x: 500 })
  expect(await undo()).toMatchObject({ applied: true, frameId: copy.id, removed: true, history: { undo: 0, redo: 1 } })

  await service.updateFrame('default', design.id, 'home', { x: 700 })
  await undo()
  await service.frames.update('default', design.id, 'task', 'home', { x: 900 })
  expect(await redo()).toEqual({ applied: false, frameId: 'home', message: 'Nothing to redo for this frame because it changed', history: { undo: 0, redo: 0 } })
  expect(await frame('home')).toMatchObject({ x: 900 })

  await setText('Again')
  await service.updateFrame('default', design.id, 'home', { x: 40 })
  await callDesignTool(service, owner, 'design_frame_edit', { frame_id: 'home', old_str: 'Again', new_str: 'Agent again' })
  await service.frames.turnEnded(design.id, 'task')
  expect(await undo()).toMatchObject({ applied: true, frameId: 'home', history: { undo: 1, redo: 1 } })
  expect(await frame('home')).toMatchObject({ x: 900 })
  expect(await undo()).toMatchObject({ applied: false, history: { undo: 0, redo: 0 } })
  expect(readFileSync(file, 'utf8')).toContain('Agent again')

  await setText('Streaming')
  await service.frames.turnStarted('default', design.id, 'task', 'Agent')
  await callDesignTool(service, owner, 'design_frame_append', { frame_id: 'home', html_chunk: '<!doctype html><h1>Stream</h1>', start: true })
  await expect(undo()).rejects.toThrow('agent is writing this frame')
  expect(service.history('default', design.id)).toEqual({ undo: 1, redo: 0 })
  await callDesignTool(service, owner, 'design_frame_append', { frame_id: 'home', html_chunk: '', done: true })
  await service.frames.turnEnded(design.id, 'task')
  expect(await undo()).toMatchObject({ applied: false, history: { undo: 0, redo: 0 } })
})

test('rapid nudges coalesce into one entry and the history stays bounded', async () => {
  const { service, design, file, heading, offset, frame, undo, clock } = await historyFixture()
  const move = (x: number, coalesce = true) => service.updateFrame('default', design.id, 'home', { x }, coalesce)

  await move(1)
  clock.now += 400
  await move(2)
  clock.now += 900
  expect((await move(3)).history).toEqual({ undo: 1, redo: 0 })
  clock.now += 1_500
  expect((await move(4)).history).toEqual({ undo: 2, redo: 0 })
  expect((await move(5, false)).history).toEqual({ undo: 3, redo: 0 })
  expect((await move(6)).history).toEqual({ undo: 4, redo: 0 })
  expect((await move(5)).history).toEqual({ undo: 3, redo: 0 })
  await undo()
  await undo()
  expect(await frame('home')).toMatchObject({ x: 3 })
  expect((await undo()).history).toEqual({ undo: 0, redo: 3 })
  expect(await frame('home')).toMatchObject({ x: 0 })

  await offset(heading, '1px 0px')
  clock.now += 300
  await offset(heading, '2px 0px')
  clock.now += 300
  expect((await offset(heading, '3px 0px')).history).toEqual({ undo: 1, redo: 0 })
  expect((await offset(at(HOME_FRAME_HTML, '<body'), '1px 0px')).history).toEqual({ undo: 2, redo: 0 })
  expect((await offset(at(readFileSync(file, 'utf8'), '<h1'), '4px 0px', false)).history).toEqual({ undo: 3, redo: 0 })
  await undo()
  await undo()
  expect(readFileSync(file, 'utf8')).toBe(HOME_FRAME_HTML.replace('<h1>', '<h1 style="translate: 3px 0px">'))
  await undo()
  expect(readFileSync(file, 'utf8')).toBe(HOME_FRAME_HTML)

  const { frame: copy } = await service.duplicateFrame('default', design.id, 'home')
  expect((await service.updateFrame('default', design.id, copy.id, { x: 77, y: 33 })).history).toEqual({ undo: 1, redo: 0 })
  expect(await undo()).toMatchObject({ applied: true, frameId: copy.id, removed: true })
  expect(await service.redo('default', design.id)).toMatchObject({ applied: true, frameId: copy.id })
  expect(await frame(copy.id)).toMatchObject({ x: 77, y: 33 })

  for (let x = 1; x <= 120; x++) await move(1_000 + x, false)
  expect(service.history('default', design.id)).toEqual({ undo: 100, redo: 0 })
  for (let count = 0; count < 100; count++) await undo()
  expect(await undo()).toEqual({ applied: false, history: { undo: 0, redo: 100 } })
  expect(await frame('home')).toMatchObject({ x: 1_020 })
})

test('undo, redo and history requests are validated', () => {
  const base = { workspaceId: 'default', designId: 'design' }
  for (const channel of ['designs:undo', 'designs:redo', 'designs:history'] as const) {
    expect(validateIpcRequest(channel, [base])).toEqual(base)
    for (const input of [{ workspaceId: 'default' }, { ...base, frameId: 'home' }, null]) expect(() => validateIpcRequest(channel, [input])).toThrow('Invalid IPC request')
  }
  expect(validateIpcRequest('designs:updateFrame', [{ ...base, frameId: 'home', patch: { x: 1 }, coalesce: true }])).toMatchObject({ coalesce: true })
  expect(validateIpcRequest('designs:editElement', [{ ...base, frameId: 'home', revision: 'abc123', operations: [{ type: 'remove', target: '1' }], coalesce: true }])).toMatchObject({ coalesce: true })
  expect(() => validateIpcRequest('designs:updateFrame', [{ ...base, frameId: 'home', patch: { x: 1 }, coalesce: 'yes' }])).toThrow('Invalid IPC request')
})

test('design_frame_edit supports atomic batch edits with a single canvas push and inline validation', async () => {
  const { home, service, sent } = fixture()
  const design = await service.create('default', 'BatchEdits')
  const directory = join(home, 'designs', design.id)
  seedHomeFrame(directory)
  const file = join(directory, 'frames', 'home.html')
  const owner = { workspaceId: 'default', designId: design.id, taskId: 'task' }
  const initial = '<!doctype html>\n<html><body>\n  <h1>Hello</h1>\n  <p>First copy</p>\n  <footer>Old footer</footer>\n</body></html>\n'
  writeFileSync(file, initial)

  const beforePushes = sent.filter((entry) => entry.channel === 'design:frame').length
  const edited = await callDesignTool(service, owner, 'design_frame_edit', {
    frame_id: 'home',
    edits: [
      { old_str: '<h1>Hello</h1>', new_str: '<h1>Welcome</h1>' },
      { old_str: '<p>First copy</p>', new_str: '<p>Updated copy</p>' },
      { old_str: '<footer>Old footer</footer>', new_str: '<footer>New footer</footer>' }
    ]
  }) as Record<string, unknown>
  expect(edited).toMatchObject({ id: 'home' })
  expect(edited).not.toHaveProperty('review')
  expect(edited).not.toHaveProperty('problems')
  const afterPushes = sent.filter((entry) => entry.channel === 'design:frame').length
  expect(afterPushes - beforePushes).toBe(1)
  const persisted = readFileSync(file, 'utf8')
  expect(persisted).toContain('<h1>Welcome</h1>')
  expect(persisted).toContain('<p>Updated copy</p>')
  expect(persisted).toContain('<footer>New footer</footer>')

  const pushesBeforeFail = sent.filter((entry) => entry.channel === 'design:frame').length
  await expect(callDesignTool(service, owner, 'design_frame_edit', {
    frame_id: 'home',
    edits: [
      { old_str: '<h1>Welcome</h1>', new_str: '<h1>Should Roll Back</h1>' },
      { old_str: '<p>Does not exist</p>', new_str: '<p>Nope</p>' }
    ]
  })).rejects.toThrow('edits[1].old_str must match exactly once; it matched 0 times')
  expect(readFileSync(file, 'utf8')).toBe(persisted)
  expect(sent.filter((entry) => entry.channel === 'design:frame').length).toBe(pushesBeforeFail)

  await expect(callDesignTool(service, owner, 'design_frame_edit', {
    frame_id: 'home',
    old_str: '<h1>Welcome</h1>',
    new_str: '<h1>X</h1>',
    edits: [{ old_str: '<h1>Welcome</h1>', new_str: '<h1>Y</h1>' }]
  })).rejects.toThrow('Pass either edits or old_str/new_str')
  await expect(callDesignTool(service, owner, 'design_frame_edit', { frame_id: 'home', edits: [] })).rejects.toThrow('edits must be an array')

  const badContrast = await callDesignTool(service, owner, 'design_frame_edit', {
    frame_id: 'home',
    edits: [{ old_str: '<p>Updated copy</p>', new_str: '<p style="color:#f5f5f5;background:#ffffff">Faint</p>' }]
  }) as { problems?: Array<{ kind: string }> }
  expect(badContrast.problems?.map((problem) => problem.kind)).toContain('low-contrast')
})
