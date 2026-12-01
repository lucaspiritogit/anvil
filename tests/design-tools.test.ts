import { afterEach, expect, test, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Design, DesignFrameHtml } from '@anvil/protocol/design'
import type { Task } from '@anvil/protocol/types'
import { createDesigns } from '../apps/server/src/design/designs'
import { healPartialHtml, planReveal } from '../apps/server/src/design/html'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { callDesignTool, DESIGN_TOOLS, DesignToolServer } from '../apps/server/src/design-tools/server'
import { onTestCleanup } from './test-cleanup'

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
    getTasks: () => tasks as Task[]
  }
  const service = createDesigns(store, (channel, payload) => { sent.push({ channel, payload }) })
  onTestCleanup(() => {
    service.close()
    rmSync(home, { recursive: true, force: true })
  })
  const design = await service.create('default', 'Landing')
  const owner = { workspaceId: 'default', designId: design.id, taskId: 'task-a' }
  const call = (name: string, input: unknown = {}, as = owner) => callDesignTool(service, as, name, input)
  const frames = (phase?: string) => sent.filter((entry) => entry.channel === 'design:frame' && (!phase || entry.payload.phase === phase))
    .map((entry) => entry.payload as DesignFrameHtml)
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
  await expect(call('design_unknown')).rejects.toThrow('Unknown design tool')
  await expect(call('design_frame_create', {})).rejects.toThrow('Missing argument: name')
  await expect(call('design_frame_create', { name: 'A', extra: 1 })).rejects.toThrow('Unsupported argument: extra')
  await expect(call('design_frame_create', { name: 'A', width: 0 })).rejects.toThrow('width must be a number from 1 to 20000')
  await expect(call('design_frame_get', { frame_id: 'missing' })).rejects.toThrow('Frame not found')
  expect(await call('design_guide')).toContain('design_frame_append')
})

test('creating a frame places it right of the others and reveals its HTML', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { call, read, frames, sent } = await fixture()
  const html = `<!doctype html><html><body>${'<section>Plans</section>'.repeat(20)}</body></html>`
  const frame = await call('design_frame_create', { name: 'Pricing page', html, width: 390, height: 844 })
  expect(frame).toEqual({ id: 'pricing-page', name: 'Pricing page', file: 'frames/pricing-page.html', width: 390, height: 844, x: 1400, y: 0 })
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
  expect(activity()).toMatchObject({ taskId: 'task-a', agentLabel: 'Claude', ghost: { x: 1400, y: 0, width: 1280, height: 800 } })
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
  expect(await call('design_canvas')).toEqual({ frames: [] })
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
  await expect(server.open('plain')).rejects.toThrow('Task has no design')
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
