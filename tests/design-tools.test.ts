import { afterEach, expect, test, vi } from 'vitest'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Design, DesignFrameHtml } from '@anvil/protocol/design'
import type { Task } from '@anvil/protocol/types'
import { createDesigns } from '../apps/server/src/design/designs'
import { healPartialHtml, planReveal } from '../apps/server/src/design/html'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { callDesignTool, CODE_DESIGN_TOOLS, DESIGN_TOOLS, DesignToolServer } from '../apps/server/src/design-tools/server'
import { createHandlerRegistry } from '../apps/server/src/handler-registry'
import { registerDesignHandlers } from '../apps/server/src/handlers/designs'
import { designTaskPrompt } from '../apps/server/src/agents/task-prompts'
import { onTestCleanup } from './test-cleanup'
import { seedHomeFrame } from './design-fixtures'

afterEach(() => { vi.useRealTimers() })

async function fixture(tasks: Partial<Task>[] = []) {
  const home = mkdtempSync(join(tmpdir(), 'anvil-design-tools-'))
  const designs: Design[] = []
  const sent: Array<{ channel: string; payload: any }> = []
  const store = {
    getWorkspaceDirectory: () => home,
    getDesigns: () => designs,
    addDesign: (design: Design) => { designs.push(design); return design },
    renameDesign: () => undefined,
    removeDesign: () => {},
    getTasks: () => tasks as Task[],
    getProjects: () => [{ id: 'project', name: 'Anvil', path: '/work/anvil' }] as never,
    setDesignProject: (_workspaceId: string, id: string, projectId: string | null) => {
      const design = designs.find((entry) => entry.id === id)
      if (design) design.projectId = projectId
      return design
    }
  }
  const service = createDesigns(store, (channel, payload) => { sent.push({ channel, payload }) })
  onTestCleanup(() => {
    service.close()
    rmSync(home, { recursive: true, force: true })
  })
  const design = await service.create('default', 'Landing')
  seedHomeFrame(join(home, 'designs', design.id))
  const owner = { workspaceId: 'default', designId: design.id, taskId: 'task-a' }
  const call = (name: string, input: unknown = {}, as = owner) => callDesignTool(service, as, name, input)
  const frames = (phase?: string) => sent.filter((entry) => entry.channel === 'design:frame' && (!phase || entry.payload.phase === phase))
    .map((entry) => ({ ...entry.payload, html: entry.payload.html.replace(/ data-anvil-s="\d+"/g, '') }) as DesignFrameHtml)
  const activity = () => sent.filter((entry) => entry.channel === 'design:activity').at(-1)?.payload.activity
  const read = (path: string) => readFileSync(join(home, 'designs', design.id, path), 'utf8')
  return { service, design, owner, call, sent, frames, activity, read, home }
}

test('partial HTML is healed before it is shown', () => {
  expect(healPartialHtml('<main><h1>Hi</h1><p cla')).toBe('<main><h1>Hi</h1>')
  expect(healPartialHtml('<p>a</p><script>let x = 1')).toBe('<p>a</p>')
  expect(healPartialHtml('<style>h1 { color: red }')).toBe('<style>h1 { color: red }</style>')
  expect(healPartialHtml('<style>a{}</style><p>done</p>')).toBe('<style>a{}</style><p>done</p>')
})

test('small edits apply at once and large rewrites reveal from where they diverge', () => {
  const page = `<main>${'<p>same</p>'.repeat(50)}</main>`
  expect(planReveal(page, page.replace('same', 'new'))).toBeNull()
  const plan = planReveal('<main>old</main>', `<main>${'x'.repeat(30_000)}</main>`)!
  expect(plan.start).toBe('<main>'.length)
  expect(plan.steps.length).toBe(Math.round(3_750 / 80))
  expect(plan.steps.at(-1)).toBe(30_000 + '<main></main>'.length)
  expect(planReveal('', '<p>hi</p>')!.steps.length).toBe(Math.round(2_500 / 80))
})

test('every tool validates its arguments', async () => {
  const { call } = await fixture()
  expect(DESIGN_TOOLS.map((tool) => tool.name)).toContain('design_frame_append')
  expect(DESIGN_TOOLS.map((tool) => tool.name)).toContain('design_preview')
  expect(DESIGN_TOOLS.map((tool) => tool.name)).not.toContain('design_screenshot')
  await expect(call('design_unknown')).rejects.toThrow('Unknown design tool')
  await expect(call('design_screenshot', { frame_id: 'home' })).rejects.toThrow('Unknown design tool')
  await expect(call('design_frame_create', {})).rejects.toThrow('Missing argument: name')
  await expect(call('design_frame_create', { name: 'A', extra: 1 })).rejects.toThrow('Unsupported argument: extra')
  await expect(call('design_frame_create', { name: 'A', width: 0 })).rejects.toThrow('width must be a number from 1 to 20000')
  await expect(call('design_frame_get', { frame_id: 'missing' })).rejects.toThrow('Frame not found')
  const guide = await call('design_guide') as string
  expect(guide).toContain('design_frame_append')
  expect(guide).toContain('design_preview')
  expect(guide).toContain('Report progress through design_status, not chat messages')
  expect(guide).not.toContain('design_screenshot')
})

test('creating a frame places it right of the others and reveals its HTML', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { call, read, frames, sent } = await fixture()
  const html = `<!doctype html><html><body>${'<section>Plans</section>'.repeat(20)}</body></html>`
  const frame = await call('design_frame_create', { name: 'Pricing page', html, width: 390, height: 844 })
  expect(frame).toEqual({ id: 'pricing-page', name: 'Pricing page', page: 'page-1', file: 'frames/pricing-page.html', width: 390, height: 844, x: 1400, y: 0 })
  expect(read('frames/pricing-page.html')).toBe(html)
  expect(JSON.parse(read('canvas.json')).frames.map((entry: { id: string }) => entry.id)).toEqual(['home', 'pricing-page'])
  expect(sent.some((entry) => entry.channel === 'design:changed' && entry.payload.paths[0] === 'canvas.json')).toBe(true)
  expect(frames('reveal')[0].html).toBe('')
  vi.advanceTimersByTime(2_500)
  const reveals = frames('reveal').map((entry) => entry.html.length)
  expect(reveals.length).toBeGreaterThan(20)
  expect(reveals).toEqual([...reveals].sort((a, b) => a - b))
  expect(frames('final').at(-1)).toMatchObject({ frameId: 'pricing-page', html })
  expect((await call('design_frame_create', { name: 'Pricing page' }) as { id: string }).id).toBe('pricing-page-2')
})

test('a stream heals each section, belongs to one task and saves on done', async () => {
  const { call, read, frames, activity, service, owner } = await fixture()
  await service.frames.turnStarted('default', owner.designId, 'task-a', 'Claude')
  expect(activity()).toMatchObject({ taskId: 'task-a', agentLabel: 'Claude', ghost: null, targets: [] })
  await expect(call('design_frame_append', { frame_id: 'home', html_chunk: '<h1>' })).rejects.toThrow('start: true')
  expect(await call('design_frame_append', { frame_id: 'home', html_chunk: '<!doctype html><style>h1{', start: true }))
    .toEqual({ frameId: 'home', length: 25, open: true })
  expect(frames('stream').at(-1)!.html).toBe('<!doctype html><style>h1{</style>')
  expect(activity()).toMatchObject({ streamingFrameId: 'home', ghost: null })
  await expect(call('design_frame_append', { frame_id: 'home', html_chunk: 'x' }, { ...owner, taskId: 'task-b' })).rejects.toThrow('Another agent')
  await expect(call('design_frame_set', { frame_id: 'home', html: 'x' }, { ...owner, taskId: 'task-b' })).rejects.toThrow('Another agent')
  await call('design_frame_append', { frame_id: 'home', html_chunk: 'color:red}</style><h1>Hello</h1>', done: true })
  expect(read('frames/home.html')).toBe('<!doctype html><style>h1{color:red}</style><h1>Hello</h1>')
  expect(frames('final').at(-1)!.html).toBe(read('frames/home.html'))
  expect(activity()).toMatchObject({ streamingFrameId: null })
  await call('design_status', { text: '  Checking the hero  ' })
  expect(activity()).toMatchObject({ status: 'Checking the hero' })
  await service.frames.turnEnded(owner.designId, 'task-a')
  expect(activity()).toBeNull()
})

test('elements sent with a prompt are marked as being edited instead of ghosting a new frame', async () => {
  const { call, activity, service, owner } = await fixture()
  const entry = { frameId: 'home', frameName: 'Home', selector: 'h1', tag: 'h1', text: 'Hello', html: '<h1>Hello</h1>', box: { x: 10, y: 20, width: 300, height: 40 } }
  const target = { frameId: 'home', selector: 'h1', box: entry.box }
  service.select('default', owner.designId, [entry, { ...entry, frameId: 'gone' }], true)
  expect(service.selection('default', owner.designId)).toEqual([])
  await service.frames.turnStarted('default', owner.designId, 'task-a', 'Claude')
  expect(activity()).toMatchObject({ ghost: null, targets: [target] })
  await call('design_frame_set', { frame_id: 'home', html: '<h1>Hi</h1>' })
  expect(activity()).toMatchObject({ targets: [] })
  service.select('default', owner.designId, [entry], true)
  expect(activity()).toMatchObject({ targets: [target] })
  await service.frames.turnEnded(owner.designId, 'task-a')
  await service.frames.turnStarted('default', owner.designId, 'task-a', 'Claude')
  expect(activity()).toMatchObject({ targets: [target] })
  await service.frames.turnEnded(owner.designId, 'task-a')
  service.select('default', owner.designId, [], true)
  await service.frames.turnStarted('default', owner.designId, 'task-a', 'Claude')
  expect(activity()).toMatchObject({ targets: [] })
})

test('frames created during a turn stay drafts until the turn ends', async () => {
  const { call, activity, service, owner } = await fixture()
  await service.frames.turnStarted('default', owner.designId, 'task-a', 'Claude')
  expect(activity()).toMatchObject({ drafts: [] })
  await call('design_frame_create', { name: 'Sketch' })
  await call('design_frame_create', { name: 'Final' })
  expect(activity()).toMatchObject({ drafts: ['sketch', 'final'], ghost: null })
  await call('design_frame_delete', { frame_id: 'sketch' })
  expect(activity()).toMatchObject({ drafts: ['final'] })
  await call('design_frame_create', { name: 'Other task' }, { ...owner, taskId: 'task-b' })
  expect(activity()).toMatchObject({ drafts: ['final'] })
  await service.frames.turnEnded(owner.designId, 'task-a')
  expect(activity()).toBeNull()
})

test('an idle stream and a stream left open at turn end are both saved', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { call, read, service, owner } = await fixture()
  await call('design_frame_append', { frame_id: 'home', html_chunk: '<p>idle</p>', start: true })
  await vi.advanceTimersByTimeAsync(30_000)
  await vi.waitFor(() => expect(read('frames/home.html')).toBe('<p>idle</p>'))
  await call('design_frame_append', { frame_id: 'home', html_chunk: '<p>open</p>', start: true })
  await service.frames.turnEnded(owner.designId, 'task-a')
  expect(read('frames/home.html')).toBe('<p>open</p>')
})

test('pages group frames, follow the page the user views and take their frames when deleted', async () => {
  const { call, read, service, design, activity } = await fixture()
  const phone = await call('design_frame_create', { name: 'Phone', page: 'Mobile', width: 390, height: 844 })
  expect(phone).toMatchObject({ id: 'phone', page: 'mobile', x: 0, y: 0 })
  expect(await call('design_canvas')).toMatchObject({ pages: [{ id: 'page-1', name: 'Page 1' }, { id: 'mobile', name: 'Mobile' }], viewing: 'page-1' })
  service.viewPage('default', design.id, 'mobile')
  expect(await call('design_frame_create', { name: 'Tablet' })).toMatchObject({ page: 'mobile', x: 510 })
  await service.frames.turnStarted('default', design.id, 'task-a', 'Claude')
  expect(activity().ghost).toBeNull()
  service.viewPage('default', design.id, (await service.addPage('default', design.id, 'Empty')).pages[2].id)
  await service.frames.turnStarted('default', design.id, 'task-a', 'Claude')
  expect(activity().ghost).toMatchObject({ page: 'empty', x: 0, y: 0 })
  await service.deletePage('default', design.id, 'empty')
  service.viewPage('default', design.id, 'mobile')
  expect(await call('design_frame_update', { frame_id: 'home', page: 'mobile' })).toMatchObject({ page: 'mobile', x: 510 + 1280 + 120 })
  expect((await service.renamePage('default', design.id, 'mobile', 'Phones')).pages[1]).toEqual({ id: 'mobile', name: 'Phones' })
  const left = await service.deletePage('default', design.id, 'mobile')
  expect(left).toEqual({ pages: [{ id: 'page-1', name: 'Page 1' }], frames: [] })
  expect(JSON.parse(read('canvas.json')).pages).toEqual([{ id: 'page-1', name: 'Page 1' }])
  expect(() => read('frames/phone.html')).toThrow()
  await expect(service.deletePage('default', design.id, 'page-1')).rejects.toThrow('at least one page')
})

test('pasted references are saved for the agent and can be placed on the canvas as locked frames', async () => {
  const { call, read, service, design } = await fixture()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const image = { filename: 'Mood board.png', mimeType: 'image/png' as const, bytes: new Uint8Array(png) }
  expect(await service.addReferences('default', design.id, [image], false)).toEqual({ files: ['references/mood-board.png'], frameIds: [] })
  const placed = await service.addReferences('default', design.id, [image], true)
  expect(placed).toEqual({ files: ['references/mood-board-2.png'], frameIds: ['reference-mood-board'] })
  expect((await service.canvas('default', design.id)).frames.at(-1)).toMatchObject({ id: 'reference-mood-board', locked: true, width: 1, height: 1 })
  expect(read('frames/reference-mood-board.html')).toContain('src="../references/mood-board-2.png"')
  const result = await callDesignTool(service, { workspaceId: 'default', designId: design.id, taskId: 'task-a' }, 'design_reference', { file: 'references/mood-board.png' })
  expect(result).toMatchObject({ data: png.toString('base64'), mimeType: 'image/png' })
  await expect(call('design_reference', { file: '../canvas.json' })).rejects.toThrow('not found')
})

test('edits must match once, small changes flash, and frames can move, resize and go away', async () => {
  const { call, read, frames, home, design } = await fixture()
  const before = read('frames/home.html')
  await expect(call('design_frame_edit', { frame_id: 'home', old_str: 'missing', new_str: 'x' })).rejects.toThrow('matched 0 times')
  await expect(call('design_frame_edit', { frame_id: 'home', old_str: 'Untitled', new_str: 'x' })).rejects.toThrow('matched 2 times')
  await call('design_frame_edit', { frame_id: 'home', old_str: '<h1>Untitled design</h1>', new_str: '<h1>$& Pricing</h1>' })
  expect(read('frames/home.html')).toBe(before.split('<h1>Untitled design</h1>').join('<h1>$& Pricing</h1>'))
  expect(frames().at(-1)).toMatchObject({ phase: 'final', flash: true })
  expect(await call('design_frame_update', { frame_id: 'home', name: 'Landing', width: 390, x: -50 }))
    .toMatchObject({ id: 'home', name: 'Landing', width: 390, height: 800, x: -50 })
  expect(await call('design_frame_get', { frame_id: 'home' })).toMatchObject({ html: read('frames/home.html') })
  await call('design_frame_delete', { frame_id: 'home' })
  expect(await call('design_canvas')).toEqual({ pages: [{ id: 'page-1', name: 'Page 1' }], frames: [], viewing: 'page-1' })
  expect(existsSync(join(home, 'designs', design.id, 'frames', 'home.html'))).toBe(false)
})

test('the watcher ignores Anvil writes and pushes edits made by hand', async () => {
  const { service, design, call, frames, home } = await fixture()
  service.open('default', design.id)
  await new Promise((resolve) => setTimeout(resolve, 100))
  await call('design_frame_edit', { frame_id: 'home', old_str: '<h1>Untitled design</h1>', new_str: '<h1>Edited</h1>' })
  await call('design_frame_edit', { frame_id: 'home', old_str: '<h1>Edited</h1>', new_str: '<h1>Edited twice</h1>' })
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(frames().length).toBe(2)
  writeFileSync(join(home, 'designs', design.id, 'frames', 'home.html'), '<h1>By hand</h1>')
  await vi.waitFor(() => expect(frames().at(-1)).toMatchObject({ html: '<h1>By hand</h1>' }), { timeout: 2_000 })
})

test('a design with a running agent cannot be deleted', async () => {
  const tasks: Partial<Task>[] = []
  const { service, design } = await fixture(tasks)
  tasks.push({ id: 'task', designId: design.id, status: 'running' })
  await expect(service.remove('default', design.id)).rejects.toThrow('Stop the design agent')
  tasks[0].status = 'succeeded'
  await expect(service.remove('default', design.id)).resolves.toBeUndefined()
})

test('design tasks reach the tools over MCP only during their turn', async () => {
  const { service, design, activity } = await fixture()
  const tasks: Partial<Task>[] = [{ id: 'task-a', workspaceId: 'default', designId: design.id, agentLabel: 'Claude' }, { id: 'plain', workspaceId: 'default' }]
  const server = new DesignToolServer({ getTask: (id: string) => tasks.find((task) => task.id === id) } as never, service)
  onTestCleanup(() => server.close())
  await (await server.open('plain')).close()
  const connection = await server.open('task-a')
  await expect(server.open('task-a')).rejects.toThrow('already active')
  expect(activity()).toMatchObject({ taskId: 'task-a', agentLabel: 'Claude' })
  const client = new Client({ name: 'design-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(DESIGN_TOOLS.map((tool) => tool.name))
  const created = await client.callTool({ name: 'design_frame_create', arguments: { name: 'Hero' } })
  expect(JSON.parse((created.content as Array<{ text: string }>)[0].text)).toMatchObject({ id: 'hero' })
  const failed = await client.callTool({ name: 'design_frame_get', arguments: { frame_id: 'nope' } })
  expect(failed.isError).toBe(true)
  await client.close()
  await connection.close()
  expect(activity()).toBeNull()
  const response = await fetch(connection.url, { method: 'POST', headers: { ...connection.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
  expect(response.status).toBe(403)
})

test('writes return conditional inline headless diagnostics and inspect/preview work headlessly', async () => {
  const { service, design, owner, call } = await fixture()
  const clean = await call('design_frame_create', { name: 'Card', html: '<!doctype html><html><body><h1>Card</h1><p>Body</p></body></html>', width: 480.4, height: 360 }) as Record<string, unknown>
  expect(clean).not.toHaveProperty('review')
  expect(clean).not.toHaveProperty('problems')

  const broken = await call('design_frame_create', {
    name: 'Broken',
    html: '<!doctype html><html><body><p style="font-size:9px">Tiny</p><img src="https://evil.example/a.png"></body></html>',
    width: 320,
    height: 240
  }) as { id: string; problems?: Array<{ kind: string }> }
  expect(broken).not.toHaveProperty('review')
  expect(broken.problems?.map((problem) => problem.kind)).toEqual(expect.arrayContaining(['small-text', 'external-url', 'missing-alt']))

  expect(await call('design_frame_append', { frame_id: 'card', html_chunk: '<p style="font-size:9px">', start: true })).toEqual({ frameId: 'card', length: 25, open: true })
  const finished = await call('design_frame_append', { frame_id: 'card', html_chunk: 'Tiny</p>', done: true }) as { open: boolean; problems?: Array<{ kind: string }> }
  expect(finished.open).toBe(false)
  expect(finished).not.toHaveProperty('review')
  expect(finished.problems?.map((problem) => problem.kind)).toContain('small-text')

  const fixed = await call('design_frame_set', { frame_id: 'card', html: '<!doctype html><html><body><h1>Card</h1><p>Readable</p></body></html>' }) as Record<string, unknown>
  expect(fixed).not.toHaveProperty('problems')
  expect(await call('design_status', { text: 'x' })).toEqual({ ok: true })

  const headlessInspect = await call('design_inspect', { frame_id: 'broken' }) as { mode: string; viewport: { width: number; height: number }; problems: Array<{ kind: string }> }
  expect(headlessInspect.mode).toBe('headless')
  expect(headlessInspect.viewport).toEqual({ width: 320, height: 240 })
  expect(headlessInspect.problems.map((problem) => problem.kind)).toEqual(expect.arrayContaining(['small-text', 'external-url', 'missing-alt']))

  const failing = async () => { throw new Error('The desktop browser host is unavailable') }
  const fallbackInspect = await callDesignTool(service, owner, 'design_inspect', { frame_id: 'broken' }, failing) as { mode: string; problems: Array<{ kind: string }> }
  expect(fallbackInspect.mode).toBe('headless')
  expect(fallbackInspect.problems.map((problem) => problem.kind)).toContain('small-text')

  const requests: unknown[] = []
  const render = async (taskId: string, request: Record<string, unknown>) => {
    requests.push({ taskId, ...request })
    return {
      result: JSON.stringify({
        document: { width: 480, height: 500 },
        problems: [
          { kind: 'overlap', selector: 'h1', detail: 'Overlaps p by 20x10px.' },
          { kind: 'taller-than-frame', selector: null, detail: 'Content is 500px tall.' }
        ],
        elements: [{ selector: 'body > h1', tag: 'h1', box: { x: 8, y: 12, width: 120, height: 32 } }]
      })
    }
  }
  const merged = await callDesignTool(service, owner, 'design_inspect', { frame_id: 'card', selectors: ['h1'] }, render as never) as {
    mode: string
    document: { width: number; height: number }
    problems: Array<{ kind: string }>
    elements: Array<{ selector: string; box?: { x: number; y: number; width: number; height: number } }>
  }
  const token = service.open('default', design.id)
  expect(requests[0]).toMatchObject({
    taskId: 'task-a',
    path: `/design-files/${token}/${design.id}/__frame`,
    width: 480,
    height: 360,
    capture: false,
    script: expect.stringContaining('["h1"]')
  })
  expect(merged.mode).toBe('live')
  expect(merged.document).toEqual({ width: 480, height: 500 })
  expect(merged.problems.map((problem) => problem.kind)).toEqual(['overlap', 'taller-than-frame'])
  expect(merged.elements[0]).toMatchObject({ selector: 'body > h1', box: { x: 8, y: 12, width: 120, height: 32 } })
  await expect(callDesignTool(service, owner, 'design_inspect', { frame_id: 'card', selectors: [''] }, render as never)).rejects.toThrow('selectors')

  const preview = await call('design_preview', { frame_id: 'broken' }) as {
    frame_id: string
    preview_path: string
    width: number
    height: number
    tokensUsed: string[]
    componentsUsed: string[]
    problems: Array<{ kind: string }>
  }
  expect(preview).toMatchObject({
    frame_id: 'broken',
    preview_path: `/design-files/${token}/${design.id}/__preview/broken`,
    width: 320,
    height: 240,
    tokensUsed: [],
    componentsUsed: []
  })
  expect(preview.problems.map((problem) => problem.kind)).toContain('small-text')

  const indexPreview = await call('design_preview') as { preview_path: string; frames: Array<{ frame_id: string }>; problems: Array<{ frame_id?: string }> }
  expect(indexPreview.preview_path).toBe(`/design-files/${token}/${design.id}/__preview`)
  expect(indexPreview.frames.map((entry) => entry.frame_id)).toEqual(['home', 'card', 'broken'])
  expect(indexPreview.problems.some((problem) => problem.frame_id === 'broken')).toBe(true)

  const tasks: Partial<Task>[] = [{ id: 'task-a', workspaceId: 'default', designId: design.id, agentLabel: 'Claude' }]
  const server = new DesignToolServer({ getTask: (id: string) => tasks.find((task) => task.id === id) } as never, service)
  onTestCleanup(() => server.close())
  const connection = await server.open('task-a')
  const client = new Client({ name: 'design-preview-mcp', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  const mcpPreview = await client.callTool({ name: 'design_preview', arguments: { frame_id: 'card' } })
  expect(mcpPreview.isError).toBeUndefined()
  expect((mcpPreview.content as Array<{ type: string; text: string }>)[0].type).toBe('text')
  expect(JSON.parse((mcpPreview.content as Array<{ text: string }>)[0].text)).toMatchObject({
    frame_id: 'card',
    preview_path: `/design-files/${token}/${design.id}/__preview/card`,
    width: 480,
    height: 360,
    problems: []
  })
  await client.close()
  await connection.close()
})

test('design_frame_get supports outline, composed, diff, selector slicing, and line ranges', async () => {
  const { call } = await fixture()
  await call('design_tokens_set', { tokens: { 'color-ink': { type: 'color', value: '#111827' } } })
  await call('design_component_set', { name: 'pill', html: '<span class="pill"><slot>New</slot></span>' })
  const html = [
    '<!doctype html>',
    '<html data-theme="light">',
    '<head><title>Pricing</title><style>body{color:var(--color-ink)}</style></head>',
    '<body>',
    '  <header id="top"><nav><a href="/docs">Docs</a></nav></header>',
    '  <main>',
    '    <section class="pricing">',
    '      <h1>Plans</h1>',
    '      <anvil-use component="pill">Pro</anvil-use>',
    '    </section>',
    '  </main>',
    '</body>',
    '</html>'
  ].join('\n')
  await call('design_frame_set', { frame_id: 'home', html })

  const source = await call('design_frame_get', { frame_id: 'home' }) as Record<string, unknown>
  expect(source).toEqual({
    frame_id: 'home',
    html,
    lines: 13,
    bytes: Buffer.byteLength(html, 'utf8'),
    tokensUsed: ['color-ink'],
    componentsUsed: ['pill']
  })

  const outline = await call('design_frame_get', { frame_id: 'home', view: 'outline' }) as {
    view: string
    lines: number
    bytes: number
    title: string
    theme: string
    tokensUsed: string[]
    componentsUsed: string[]
    outline: Array<{ tag: string }>
  }
  expect(outline).not.toHaveProperty('html')
  expect(outline).toMatchObject({
    frame_id: 'home',
    view: 'outline',
    lines: 13,
    title: 'Pricing',
    theme: 'light',
    tokensUsed: ['color-ink'],
    componentsUsed: ['pill']
  })
  expect(outline.outline.map((node) => node.tag)).toContain('main')

  const slicedByLines = await call('design_frame_get', { frame_id: 'home', start_line: 7, end_line: 10 }) as Record<string, unknown>
  expect(slicedByLines).toMatchObject({
    frame_id: 'home',
    startLine: 7,
    endLine: 10,
    lines: 13,
    html: '    <section class="pricing">\n      <h1>Plans</h1>\n      <anvil-use component="pill">Pro</anvil-use>\n    </section>'
  })

  const slicedBySelector = await call('design_frame_get', { frame_id: 'home', selector: 'section.pricing' }) as Record<string, unknown>
  expect(slicedBySelector).toMatchObject({
    frame_id: 'home',
    selector: 'section.pricing',
    matches: 1,
    startLine: 7,
    endLine: 10,
    html: '<section class="pricing">\n      <h1>Plans</h1>\n      <anvil-use component="pill">Pro</anvil-use>\n    </section>'
  })

  const composedSlice = await call('design_frame_get', { frame_id: 'home', view: 'composed', selector: 'section.pricing' }) as { html: string }
  expect(composedSlice.html).toContain('data-anvil-component="pill"')

  const diffFallback = await call('design_frame_get', { frame_id: 'home', view: 'diff' }) as { html: string }
  expect(diffFallback.html).toBe(html)

  await expect(call('design_frame_get', { frame_id: 'home', view: 'outline', start_line: 1 })).rejects.toThrow('cannot be used with view: outline')
  await expect(call('design_frame_get', { frame_id: 'home', start_line: 5, end_line: 2 })).rejects.toThrow('start_line must be less than or equal to end_line')
})

test('render requests and responses are validated at the browser host boundary', async () => {
  const { isBrowserHostRequest } = await import('@anvil/protocol/browser-host')
  const render = { path: '/design-files/t/d/__frame', html: '<p>', base: './', width: 400, height: 300, scale: 1, capture: true }
  const request = (patch: Record<string, unknown>) => ({ type: 'anvil-browser-host-request', requestId: 'r', operation: 'render', taskId: 't', render: { ...render, ...patch } })
  expect(isBrowserHostRequest(request({}))).toBe(true)
  expect(isBrowserHostRequest(request({ script: '1' }))).toBe(true)
  for (const patch of [{ path: '/rpc' }, { scale: 3 }, { width: 0 }, { height: 9_000 }, { width: 1.5 }, { capture: 'yes' }, { script: 1 }]) {
    expect(isBrowserHostRequest(request(patch)), JSON.stringify(patch)).toBe(false)
  }
})

test('design_selection returns what the user picked', async () => {
  const { service, design, call } = await fixture()
  expect(await call('design_selection')).toEqual({ selection: [], note: 'Nothing is selected on the canvas.' })
  const entry = { frameId: 'home', frameName: 'Home', selector: '#title', tag: 'h1', text: 'Pricing', html: '<h1 id="title">Pricing</h1>', box: { x: 0, y: 0, width: 300, height: 40 } }
  service.select('default', design.id, [entry])
  expect(await call('design_selection')).toEqual({ selection: [entry] })
  service.select('default', design.id, [{ ...entry, source: '42', component: 'button', inComponent: true, textOnly: true }])
  expect(await call('design_selection')).toEqual({ selection: [entry] })
})

test('coding tasks read designs by id and cannot change them', async () => {
  const { service, design, call } = await fixture()
  await call('design_frame_append', { frame_id: 'home', html_chunk: '<p>Ready</p>', start: true, done: true })
  const coding = { workspaceId: 'default', taskId: 'coding' }
  const read = (name: string, input: unknown = {}) => callDesignTool(service, coding, name, input)
  expect(await read('design_list')).toEqual([{ id: design.id, name: 'Landing', projectId: null, frames: [{ id: 'home', name: 'Home', page: 'page-1', width: 1280, height: 800 }] }])
  expect(await read('design_frame_get', { design_id: design.id, frame_id: 'home' })).toEqual({
    frame_id: 'home', html: '<p>Ready</p>', lines: 1, bytes: 12, tokensUsed: [], componentsUsed: []
  })
  expect(await read('design_preview', { design_id: design.id, frame_id: 'home' })).toMatchObject({
    frame_id: 'home',
    preview_path: expect.stringContaining(`/${design.id}/__preview/home`),
    width: 1280,
    height: 800,
    problems: []
  })
  expect(await read('design_inspect', { design_id: design.id, frame_id: 'home' })).toMatchObject({ mode: 'headless', problems: [] })
  await expect(read('design_frame_get', { frame_id: 'home' })).rejects.toThrow('design_id must be a design')
  await expect(read('design_frame_get', { design_id: 'other', frame_id: 'home' })).rejects.toThrow('design_id must be a design')
  await expect(read('design_frame_set', { design_id: design.id, frame_id: 'home', html: 'x' })).rejects.toThrow('Only reading designs')
  await expect(read('design_status', { design_id: design.id, text: 'x' })).rejects.toThrow('Only reading designs')
  await expect(read('design_selection', { design_id: design.id })).rejects.toThrow('Only reading designs')
  await expect(read('design_screenshot', { design_id: design.id, frame_id: 'home' })).rejects.toThrow('Only reading designs')
  expect(CODE_DESIGN_TOOLS.map((tool) => tool.name)).toEqual(['design_list', 'design_canvas', 'design_frame_get', 'design_preview', 'design_inspect', 'design_reference', 'design_tokens', 'design_components'])
  expect(CODE_DESIGN_TOOLS.find((tool) => tool.name === 'design_frame_get')!.inputSchema.required).toEqual(['design_id', 'frame_id'])

  const tasks: Partial<Task>[] = [{ id: 'coding', workspaceId: 'default', agentLabel: 'Codex' }]
  const server = new DesignToolServer({ getTask: (id: string) => tasks.find((task) => task.id === id) } as never, service)
  onTestCleanup(() => server.close())
  const connection = await server.open('coding')
  const client = new Client({ name: 'design-read', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(CODE_DESIGN_TOOLS.map((tool) => tool.name))
  await client.close()
  await connection.close()
})

test('handing off builds every frame first and then sends only what changed headlessly without screenshots', async () => {
  const { service, design, call } = await fixture()
  const filler = '\n<!-- footer -->'.repeat(8)
  await call('design_frame_create', { name: 'Pricing', html: '<!doctype html>\n<body>\n<h1>Pricing</h1>\n<p>Monthly</p>\n</body>' + filler })
  const registry = createHandlerRegistry()
  const started: Array<{ prompt: string; images?: Array<{ filename: string; bytes: Uint8Array }> }> = []
  registerDesignHandlers(registry, service, {
    startTask: async (input) => { started.push(input as never); return { id: `task-${started.length}` } as Task }
  })
  const target = { workspaceId: 'default', designId: design.id, projectId: 'project' }
  const input = { ...target, agentId: 'claude', instructions: ' Keep checkout ' }
  expect(await registry.invoke('designs:handoffPlan', target)).toMatchObject({ update: false, added: expect.arrayContaining(['Pricing']) })
  expect(await registry.invoke('designs:handoff', input)).toEqual({ id: 'task-1' })
  expect(started[0]).toMatchObject({ workspaceId: 'default', projectId: 'project', agentId: 'claude' })
  expect(started[0].images).toBeUndefined()
  expect(started[0].prompt).toContain('- Pricing (frame_id pricing, 1280x800)')
  expect(started[0].prompt).toContain(`design_id ${JSON.stringify(design.id)}`)
  expect(started[0].prompt).toContain('design_tokens')
  expect(started[0].prompt).toContain('design_components')
  expect(started[0].prompt).toContain('design_frame_get')
  expect(started[0].prompt).toContain('view: "outline"')
  expect(started[0].prompt).toContain('design_inspect')
  expect(started[0].prompt).toContain('design_preview')
  expect(started[0].prompt).toContain('Notes from the user: Keep checkout')
  expect(started[0].prompt.toLowerCase()).not.toContain('screenshot')
  expect(started[0].prompt).not.toContain('composed: true')
  await expect(registry.invoke('designs:handoff', input)).rejects.toThrow('Nothing changed since the last handoff')
  await expect(registry.invoke('designs:handoff', { ...input, agentId: 'nope', full: true })).rejects.toThrow('Unknown agent')

  await call('design_frame_set', { frame_id: 'pricing', html: '<!doctype html>\n<body>\n<h1>Pricing</h1>\n<p>Yearly</p>\n</body>' + filler })
  await call('design_frame_create', { name: 'Checkout' })
  expect(await registry.invoke('designs:handoffPlan', target)).toEqual({ update: true, added: ['Checkout'], changed: ['Pricing'], removed: [], library: false })
  expect(await registry.invoke('designs:handoffPlan', { ...target, projectId: 'other' })).toMatchObject({ update: false })
  await registry.invoke('designs:handoff', input)
  expect(started[1].images).toBeUndefined()
  expect(started[1].prompt).toContain('Changed frames:\n- Pricing (frame_id pricing')
  expect(started[1].prompt).toContain('New frames:\n- Checkout (frame_id checkout')
  expect(started[1].prompt).toContain('view: "diff"')
  expect(started[1].prompt).toContain('view: "source"')
  expect(started[1].prompt).toContain('design_inspect')
  expect(started[1].prompt).toContain('design_preview')
  expect(started[1].prompt.toLowerCase()).not.toContain('screenshot')
  expect(started[1].prompt).not.toContain('composed: true')
  expect(started[1].prompt).not.toContain('frame_id home')
  expect(await service.frameChanges('default', design.id, 'pricing')).toBe('@@ line 2 @@\n <body>\n <h1>Pricing</h1>\n-<p>Monthly</p>\n+<p>Yearly</p>\n </body>\n <!-- footer -->')
  expect(await service.frameChanges('default', design.id, 'checkout')).toBeNull()

  await call('design_tokens_set', { tokens: { 'color-accent': { type: 'color', value: '#2563eb' } } })
  expect(await registry.invoke('designs:handoffPlan', target)).toEqual({ update: true, added: [], changed: [], removed: [], library: true })
  await registry.invoke('designs:handoff', input)
  expect(started[2].images).toBeUndefined()
  expect(started[2].prompt).toContain('Re-read shared tokens once with design_tokens')
  expect(started[2].prompt).toContain('batch-read shared components once with design_components')
  expect(started[2].prompt.toLowerCase()).not.toContain('screenshot')

  const checkout = (await service.canvas('default', design.id)).frames.find((frame) => frame.id === 'checkout')!
  await service.frames.replace('default', design.id, { ...checkout, locked: true })
  expect(await registry.invoke('designs:handoffPlan', target)).toEqual({ update: true, added: [], changed: [], removed: [], library: false })
  await service.deleteFrame('default', design.id, 'checkout')
  expect(await registry.invoke('designs:handoffPlan', target)).toMatchObject({ removed: ['Checkout'] })

  await registry.invoke('designs:handoff', { ...input, full: true })
  expect(started[3].images).toBeUndefined()
  expect(started[3].prompt).toContain('Implement the design')
  expect(started[3].prompt.toLowerCase()).not.toContain('screenshot')

  const designPrompt = designTaskPrompt('Build a pricing page')
  expect(designPrompt).toContain('HTML/CSS/JS')
  expect(designPrompt).toContain('design_inspect')
  expect(designPrompt).toContain('design_preview')
  expect(designPrompt).toContain('design_frame_get')
  expect(designPrompt.toLowerCase()).not.toContain('screenshot')
})

async function startFixtureHttpServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  onTestCleanup(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture server failed to bind')
  return `http://127.0.0.1:${address.port}`
}

test('a linked design captures locked baselines from the running app and falls back headlessly', async () => {
  const { service, design, call, owner, read } = await fixture()
  expect(await call('design_guide')).not.toContain('Linked project')
  expect(() => service.link('default', design.id, 'missing')).toThrow('Project not found')
  expect(service.link('default', design.id, 'project')).toMatchObject({ projectId: 'project' })
  expect(await call('design_guide')).toContain('linked to the project "Anvil" at /work/anvil')
  expect(await call('design_guide')).toContain('If the app is not running, start it yourself without asking')

  const baseUrl = await startFixtureHttpServer((req, res) => {
    if (req.url === '/styles.css') {
      res.writeHead(200, { 'content-type': 'text/css' })
      res.end('h1 { color: #111827; }')
      return
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><h1>Headless Tasks</h1></body></html>')
  })

  const headlessBaseline = await call('design_capture', { url: `${baseUrl}/app`, name: 'Headless App', width: 1280 }) as Record<string, unknown>
  expect(headlessBaseline).toMatchObject({ id: 'baseline-headless-app', name: 'Baseline · Headless App', width: 1280, height: 800, locked: true })
  expect(headlessBaseline).not.toHaveProperty('review')
  expect(read('frames/baseline-headless-app.html')).toContain('Headless Tasks')
  expect(read('frames/baseline-headless-app.html')).toContain('color: #111827')

  const unavailableHost = async () => { throw new Error('The desktop browser host is unavailable') }
  const fallbackBaseline = await callDesignTool(service, owner, 'design_capture', { url: `${baseUrl}/fallback`, name: 'Fallback' }, undefined, unavailableHost as never) as Record<string, unknown>
  expect(fallbackBaseline).toMatchObject({ id: 'baseline-fallback', name: 'Baseline · Fallback', locked: true })
  expect(read('frames/baseline-fallback.html')).toContain('Headless Tasks')

  const requests: unknown[] = []
  const capture = async (_taskId: string, request: Record<string, unknown>) => {
    requests.push(request)
    return { result: JSON.stringify('<!doctype html><html><body><h1>Tasks</h1></body></html>') }
  }
  const baseline = await callDesignTool(service, owner, 'design_capture', { url: 'http://localhost:3000/tasks', width: 1440 }, undefined, capture as never) as Record<string, unknown>
  expect(baseline).toMatchObject({ id: 'baseline-localhost-3000-tasks', name: 'Baseline · localhost:3000/tasks', width: 1440, height: 800, locked: true })
  expect(baseline).not.toHaveProperty('review')
  expect(requests[0]).toMatchObject({ url: 'http://localhost:3000/tasks', width: 1440, height: 800, script: expect.stringContaining('serializePage') })
  await expect(call('design_frame_set', { frame_id: baseline.id, html: '<p>x</p>' })).rejects.toThrow('locked baseline')
  await expect(call('design_frame_append', { frame_id: baseline.id, html_chunk: 'x', start: true })).rejects.toThrow('locked baseline')
  expect(await call('design_frame_update', { frame_id: baseline.id, x: 0 })).toMatchObject({ locked: true, x: 0 })
  await expect(callDesignTool(service, owner, 'design_capture', { url: 'file:///etc/passwd' }, undefined, capture as never)).rejects.toThrow('http or https')
  const failing = async () => { throw new Error('net::ERR_CONNECTION_REFUSED') }
  await expect(callDesignTool(service, owner, 'design_capture', { url: 'http://localhost:9' }, undefined, failing)).rejects.toThrow('Could not capture http://localhost:9/: net::ERR_CONNECTION_REFUSED')
  const { isBrowserHostRequest } = await import('@anvil/protocol/browser-host')
  const request = (patch: Record<string, unknown>) => ({ type: 'anvil-browser-host-request', requestId: 'r', operation: 'capture', taskId: 't', capture: { url: 'http://localhost:3000', width: 1280, height: 800, script: '1', ...patch } })
  expect(isBrowserHostRequest(request({}))).toBe(true)
  for (const patch of [{ url: 'file:///x' }, { url: 'nope' }, { width: 0 }, { script: 1 }]) expect(isBrowserHostRequest(request(patch)), JSON.stringify(patch)).toBe(false)
  await call('design_frame_delete', { frame_id: baseline.id })
  expect((await service.canvas('default', design.id)).frames.some((frame) => frame.id === baseline.id)).toBe(false)
})
