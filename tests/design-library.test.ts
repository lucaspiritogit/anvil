import { expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Design, DesignFrameHtml } from '@anvil/protocol/design'
import type { Task } from '@anvil/protocol/types'
import { composeFrame, expandInstances, exportTokens, mergeTokens, parseComponent, parseTokens, emptyTokens } from '../apps/server/src/design/library'
import { createDesigns } from '../apps/server/src/design/designs'
import { callDesignTool } from '../apps/server/src/design-tools/server'
import { onTestCleanup } from './test-cleanup'
import { seedHomeFrame } from './design-fixtures'

const tokens = mergeTokens(emptyTokens(), {
  tokens: {
    'color-brand': { type: 'color', value: '#ff5a1f' },
    'color-primary': { type: 'color', value: '{color-brand}', description: 'Buttons and links' },
    'color-surface': { type: 'color', value: '#ffffff' },
    'spacing-4': { type: 'spacing', value: '16px' }
  },
  themes: { dark: { 'color-surface': '#0b0b0b' } }
})

test('token changes are validated, aliased, themed and deletable', () => {
  expect(tokens.tokens['color-primary']).toEqual({ type: 'color', value: '{color-brand}', description: 'Buttons and links' })
  expect(() => mergeTokens(tokens, { tokens: { Bad: { type: 'color', value: 'red' } } })).toThrow('lowercase')
  expect(() => mergeTokens(tokens, { tokens: { 'color-x': { type: 'paint', value: 'red' } } })).toThrow('type must be one of')
  expect(() => mergeTokens(tokens, { tokens: { 'color-x': { type: 'color', value: 'red;} body{display:none' } } })).toThrow('cannot contain')
  expect(() => mergeTokens(tokens, { tokens: { 'color-x': { type: 'color', value: '{missing}' } } })).toThrow('aliases missing')
  expect(() => mergeTokens(tokens, { themes: { dark: { 'color-none': '#000' } } })).toThrow('does not exist')
  const removed = mergeTokens(tokens, { tokens: { 'color-surface': null } })
  expect(removed.tokens).not.toHaveProperty('color-surface')
  expect(removed.themes).toEqual({ dark: {} })
  expect(mergeTokens(removed, { themes: { dark: null } }).themes).toEqual({})
  expect(parseTokens({ tokens: { ok: { type: 'size', value: '1px' }, bad: { type: 'size', value: '<x>' }, Wrong: { type: 'size', value: '1px' } }, themes: { dark: { ok: '2px', nope: '1px' } } }))
    .toEqual({ tokens: { ok: { type: 'size', value: '1px' } }, themes: { dark: { ok: '2px' } } })
})

test('tokens export as CSS, a Tailwind theme, JSON and Markdown', () => {
  expect(exportTokens(tokens, 'css')).toBe([
    ':root {', '  --color-brand: #ff5a1f;', '  --color-primary: var(--color-brand);', '  --color-surface: #ffffff;', '  --spacing-4: 16px;', '}',
    '[data-theme="dark"] {', '  --color-surface: #0b0b0b;', '}'
  ].join('\n'))
  expect(exportTokens(tokens, 'tailwind')).toMatch(/^@theme \{\n {2}--color-brand: #ff5a1f;/)
  expect(exportTokens(tokens, 'json')).toBe(tokens)
  expect(exportTokens(tokens, 'markdown')).toContain('| `--color-primary` | color | `{color-brand}` |  | Buttons and links |')
})

test('components expand with props, variants, slots and nesting', () => {
  const components = new Map([
    ['button', parseComponent('button', '<!-- Primary action -->\n<style>.button{padding:var(--spacing-4)}</style>\n<a class="button" href="#"><slot>Click</slot></a>')],
    ['card', parseComponent('card', '<style>.card{color:var(--color-primary)}</style><div class="card"><h3><slot name="title">Plan</slot></h3><slot></slot></div>')]
  ])
  expect(components.get('button')).toMatchObject({ description: 'Primary action', slots: ['default'] })
  expect(components.get('card')!.slots).toEqual(['title', 'default'])
  const { html, used } = expandInstances(
    '<main><anvil-use component="card" class="wide" data-variant="pro"><template slot="title">Pro</template><anvil-use component="button" href="/buy">Buy</anvil-use></anvil-use><anvil-use component="nope"/></main>',
    components
  )
  expect([...used].sort()).toEqual(['button', 'card'])
  expect(html).toBe('<main><div class="card wide" data-variant="pro" data-anvil-component="card"><h3>Pro</h3><a class="button" href="/buy" data-anvil-component="button">Buy</a></div>' +
    '<div data-anvil-missing-component="nope" style="outline:1px dashed #dc2626;padding:8px;font:12px monospace;color:#dc2626">missing component: nope</div></main>')
  expect(expandInstances('<anvil-use component="button"></anvil-use>', components).html).toBe('<a class="button" href="#" data-anvil-component="button">Click</a>')
  expect(expandInstances('<anvil-use data-anvil-s="7" component="card"><template slot="title">Pro</template>Body &amp; more</anvil-use>', components).html)
    .toBe('<div class="card" data-anvil-s="7" data-anvil-component="card"><h3><!--anvil-slot:title-->Pro<!--/anvil-slot--></h3><!--anvil-slot:default-->Body &amp; more<!--/anvil-slot--></div>')
  expect(expandInstances('<anvil-use data-anvil-s="7" component="button"><b data-anvil-s="40">Buy</b></anvil-use>', components).html)
    .toBe('<a class="button" href="#" data-anvil-s="7" data-anvil-component="button"><b data-anvil-s="40">Buy</b></a>')
  const field = new Map([['field', parseComponent('field', '<textarea class="field"><slot></slot></textarea>')]])
  expect(expandInstances('<anvil-use data-anvil-s="7" component="field">Notes</anvil-use>', field).html)
    .toBe('<textarea class="field" data-anvil-s="7" data-anvil-component="field">Notes</textarea>')
})

test('composition inserts only the tokens and component styles a frame uses', () => {
  const library = { tokens, components: new Map([['card', parseComponent('card', '<style>.card{color:var(--color-primary)}</style><div class="card"></div>')]]) }
  const composed = composeFrame('<!doctype html><html><head><title>x</title></head><body><anvil-use component="card"></anvil-use></body></html>', library)
  expect(composed).toContain('<head><style data-anvil-tokens>\n:root {\n  --color-brand: #ff5a1f;\n  --color-primary: var(--color-brand);\n}\n</style><style data-anvil-components>\n.card{color:var(--color-primary)}\n</style><title>')
  expect(composed).not.toContain('--spacing-4')
  expect(composeFrame('<!doctype html><p style="background:var(--color-surface)">x</p>', library))
    .toBe('<!doctype html><style data-anvil-tokens>\n:root {\n  --color-surface: #ffffff;\n}\n[data-theme="dark"] {\n  --color-surface: #0b0b0b;\n}\n</style><p style="background:var(--color-surface)">x</p>')
  expect(composeFrame('<p>plain</p>', library)).toBe('<p>plain</p>')
  expect(composeFrame('', library)).toBe('')
})

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'anvil-design-library-'))
  const designs: Design[] = []
  const sent: Array<{ channel: string; payload: any }> = []
  const service = createDesigns({
    getWorkspaceDirectory: () => home, getDesigns: () => designs, addDesign: (design: Design) => { designs.push(design); return design },
    renameDesign: () => undefined, removeDesign: () => {}, getTasks: () => [] as Task[],
    getProjects: () => [], setDesignProject: () => undefined
  }, (channel, payload) => { sent.push({ channel, payload }) })
  onTestCleanup(() => { service.close(); rmSync(home, { recursive: true, force: true }) })
  const design = await service.create('default', 'Library')
  seedHomeFrame(join(home, 'designs', design.id))
  const owner = { workspaceId: 'default', designId: design.id, taskId: 'task' }
  const call = (name: string, input: unknown = {}) => callDesignTool(service, owner, name, input)
  const pushes = () => sent.filter((entry) => entry.channel === 'design:frame').map((entry) => ({ ...entry.payload, html: entry.payload.html.replace(/ data-anvil-s="\d+"/g, '') }) as DesignFrameHtml)
  return { service, design, call, pushes, sent, home }
}

test('token and component tools recompose every frame, report inline diagnostics, and support batching/filtering', async () => {
  const { call, pushes, sent } = await fixture()
  const appended = await call('design_frame_append', { frame_id: 'home', html_chunk: '<html><head></head><body><anvil-use component="badge">New</anvil-use></body></html>', start: true, done: true }) as { problems?: Array<{ kind: string }> }
  expect(appended).not.toHaveProperty('review')
  expect(appended.problems?.map((problem) => problem.kind)).toContain('missing-component')
  expect(pushes().at(-1)!.html).toContain('missing component: badge')
  const component = await call('design_component_set', { name: 'badge', html: '<!-- Small label --><style>.badge{color:var(--color-ink)}</style><span class="badge"><slot></slot></span>' }) as { name: string; description: string; slots: string[]; problems?: Array<{ kind: string; frame_id?: string }> }
  expect(component).toMatchObject({ name: 'badge', description: 'Small label', slots: ['default'] })
  expect(component).not.toHaveProperty('review')
  expect(component.problems).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'undefined-token', frame_id: 'home' })]))
  expect(pushes().at(-1)).toMatchObject({ frameId: 'home', phase: 'final', html: expect.stringContaining('<span class="badge" data-anvil-component="badge"><!--anvil-slot:default-->New<!--/anvil-slot--></span>') })
  const tokenUpdate = await call('design_tokens_set', {
    tokens: {
      'color-ink': { type: 'color', value: '#111' },
      'color-unused': { type: 'color', value: '#999' }
    }
  }) as Record<string, unknown>
  expect(tokenUpdate).not.toHaveProperty('review')
  expect(tokenUpdate).not.toHaveProperty('problems')
  expect(pushes().at(-1)!.html).toContain('--color-ink: #111;')
  expect(sent.filter((entry) => entry.channel === 'design:changed').map((entry) => entry.payload.paths[0])).toEqual(['components/badge.html', 'tokens.json'])

  expect(await call('design_tokens')).toBe(':root {\n  --color-ink: #111;\n  --color-unused: #999;\n}')
  expect(await call('design_tokens', { used_by: 'home' })).toBe(':root {\n  --color-ink: #111;\n}')
  expect(await call('design_tokens', { format: 'tailwind', used_by: 'home' })).toBe('@theme {\n  --color-ink: #111;\n}')
  expect(await call('design_tokens', { format: 'json', used_by: 'home' })).toEqual({
    tokens: { 'color-ink': { type: 'color', value: '#111' } },
    themes: {}
  })
  await expect(call('design_tokens', { used_by: 'missing' })).rejects.toThrow('Frame not found')

  await call('design_component_set', { name: 'pill', html: '<span class="pill"><slot>Tag</slot></span>' })
  expect(await call('design_components')).toEqual([
    { name: 'badge', description: 'Small label', slots: ['default'] },
    { name: 'pill', description: '', slots: ['default'] }
  ])
  expect(await call('design_components', { name: 'badge' })).toMatchObject({ html: expect.stringContaining('<span class="badge">') })
  expect(await call('design_components', { names: ['pill', 'badge'] })).toEqual({
    components: [
      { name: 'pill', slots: ['default'], html: '<span class="pill"><slot>Tag</slot></span>' },
      { name: 'badge', description: 'Small label', slots: ['default'], html: '<!-- Small label --><style>.badge{color:var(--color-ink)}</style><span class="badge"><slot></slot></span>' }
    ]
  })
  expect(await call('design_components', { names: ['pill', 'missing'] })).toEqual({
    components: [{ name: 'pill', slots: ['default'], html: '<span class="pill"><slot>Tag</slot></span>' }],
    missing: ['missing']
  })
  expect(await call('design_components', { all: true })).toEqual({
    components: [
      { name: 'badge', description: 'Small label', slots: ['default'], html: '<!-- Small label --><style>.badge{color:var(--color-ink)}</style><span class="badge"><slot></slot></span>' },
      { name: 'pill', slots: ['default'], html: '<span class="pill"><slot>Tag</slot></span>' }
    ]
  })
  await expect(call('design_components', { name: 'badge', all: true })).rejects.toThrow('Pass only one')
  await expect(call('design_components', { names: [] })).rejects.toThrow('names must be an array')

  expect(await call('design_frame_get', { frame_id: 'home' })).toMatchObject({ html: expect.stringContaining('<anvil-use component="badge">'), componentsUsed: ['badge'], tokensUsed: ['color-ink'] })
  expect(await call('design_frame_get', { frame_id: 'home', composed: true })).toMatchObject({ html: expect.stringContaining('data-anvil-component="badge"') })
  await expect(call('design_component_set', { name: 'Bad', html: '<b></b>' })).rejects.toThrow('lowercase')
  await expect(call('design_component_set', { name: 'loop', html: '<div><anvil-use component="loop"></anvil-use></div>' })).rejects.toThrow('cannot use itself')
  await expect(call('design_component_set', { name: 'text', html: 'just text' })).rejects.toThrow('one root element')
  await expect(call('design_tokens_set', {})).rejects.toThrow('Pass tokens')
  await call('design_component_delete', { name: 'badge' })
  expect(pushes().at(-1)!.html).toContain('missing component: badge')
  await expect(call('design_component_delete', { name: 'badge' })).rejects.toThrow('not found')
})

test('hand edits to tokens.json and components recompose open frames', async () => {
  const { service, design, call, pushes, home } = await fixture()
  await call('design_frame_append', { frame_id: 'home', html_chunk: '<p style="color:var(--color-ink)">x</p>', start: true, done: true })
  service.open('default', design.id)
  await new Promise((resolve) => setTimeout(resolve, 100))
  writeFileSync(join(home, 'designs', design.id, 'tokens.json'), JSON.stringify({ tokens: { 'color-ink': { type: 'color', value: '#222' } } }))
  await expect.poll(() => pushes().at(-1)?.html, { timeout: 2_000 }).toContain('--color-ink: #222;')
  mkdirSync(join(home, 'designs', design.id, 'components'), { recursive: true })
  writeFileSync(join(home, 'designs', design.id, 'components', 'note.html'), '<em><slot></slot></em>')
  await expect.poll(async () => (await service.library('default', design.id)).components.map((entry) => entry.name), { timeout: 2_000 }).toEqual(['note'])
})
