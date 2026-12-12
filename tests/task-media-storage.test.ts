import { expect, test } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { createTaskMediaUrls, taskMediaUrl } from '@anvil/client-api'
import { TASK_MEDIA_LIMITS, type TaskEvent, type TaskMediaToken } from '@anvil/protocol/types'
import { createAnvilHttpServer } from '../apps/server/src/http'
import { Store } from '../apps/server/src/store'
import { promptWithScreenshots, resolveTaskMedia, TaskMediaStorage, TaskMediaTokens } from '../apps/server/src/task-media-storage'
import { imageFixture, pngWithDimensions } from './image-fixtures'
import { testHome } from './issue-tracker-doubles'
import { onTestCleanup } from './test-cleanup'

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const limits = { ...TASK_MEDIA_LIMITS }

test('saves validated images once per hash, reads, removes and prunes', () => {
  const root = join(testHome, `media-${randomUUID()}`)
  const storage = new TaskMediaStorage(root)
  const png = imageFixture()
  const jpeg = imageFixture('sample.jpeg')

  const first = storage.save('task-1', { eventId: 'event-1', source: ' browser_screenshot\n', bytes: png })
  expect(first).toEqual({ id: sha(png), mimeType: 'image/png', bytes: png.byteLength, width: expect.any(Number), height: expect.any(Number), source: 'browser_screenshot' })
  expect(storage.save('task-1', { eventId: 'event-1', source: 'browser_screenshot', bytes: png })).toEqual(first)
  expect(storage.save('task-1', { eventId: 'event-2', source: 'browser_screenshot', bytes: png }).id).toBe(first.id)
  const second = storage.save('task-1', { eventId: 'event-2', source: 'browser_screenshot', bytes: jpeg })
  expect(second.mimeType).toBe('image/jpeg')
  storage.save('task-2', { eventId: 'event-3', source: 'browser_screenshot', bytes: imageFixture('sample.webp') })

  expect(readdirSync(join(root, 'task-1')).sort()).toEqual([`${first.id}.image`, `${second.id}.image`, 'manifest.json'].sort())
  if (process.platform !== 'win32') {
    expect(statSync(join(root, 'task-1')).mode & 0o777).toBe(0o700)
    expect(statSync(join(root, 'task-1', `${first.id}.image`)).mode & 0o777).toBe(0o600)
    expect(statSync(join(root, 'task-1', 'manifest.json')).mode & 0o777).toBe(0o600)
  }

  const reopened = new TaskMediaStorage(root)
  expect(reopened.read('task-1', first.id)).toEqual({ bytes: new Uint8Array(png), mimeType: 'image/png' })
  expect(reopened.read('task-1', second.id)).toEqual({ bytes: new Uint8Array(jpeg), mimeType: 'image/jpeg' })
  expect(reopened.read('task-1', sha(new Uint8Array([1])))).toBeUndefined()
  expect(reopened.read('task-1', '../manifest.json')).toBeUndefined()
  expect(reopened.read('missing', first.id)).toBeUndefined()
  expect(reopened.expired('task-1').size).toBe(0)

  writeFileSync(join(root, 'task-1', 'interrupted.pending'), 'partial')
  reopened.prune(new Set(['task-1']))
  expect(readdirSync(root)).toEqual(['task-1'])
  expect(existsSync(join(root, 'task-1', 'interrupted.pending'))).toBe(false)
  expect(reopened.read('task-1', first.id)).not.toBeUndefined()

  reopened.remove('task-1')
  expect(readdirSync(root)).toEqual([])
  expect(() => reopened.read('../escape', first.id)).toThrow('Invalid task media owner')
  expect(() => reopened.save('../escape', { eventId: 'event', source: 'tool', bytes: png })).toThrow('Invalid task media owner')
})

test('rejects bytes that are not a supported still image', () => {
  const root = join(testHome, `media-${randomUUID()}`)
  const storage = new TaskMediaStorage(root, { ...limits, perImageBytes: imageFixture().byteLength, pixels: 1_000_000 })
  const save = (bytes: Uint8Array) => storage.save('task', { eventId: 'event', source: 'tool', bytes })
  expect(() => save(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toThrow(/valid PNG, JPEG or WebP/)
  expect(() => save(new Uint8Array(0))).toThrow(/nonempty/)
  expect(() => save(imageFixture().subarray(0, 40))).toThrow()
  expect(() => save(Buffer.concat([imageFixture(), Buffer.from([0])]))).toThrow(/nonempty|PNG/)
  expect(() => save(pngWithDimensions(4000, 4000))).toThrow(/million pixels/)
  expect(() => storage.save('task', { eventId: 'event', source: '  ', bytes: imageFixture() })).toThrow(/source/)
  expect(existsSync(join(root, 'task'))).toBe(false)
})

test('retention evicts middle frames first and keeps expired references resolvable', () => {
  const root = join(testHome, `media-${randomUUID()}`)
  const storage = new TaskMediaStorage(root, { ...limits, count: 4 })
  const frame = (index: number): Buffer => pngWithDimensions(index + 1, 1)
  const single = storage.save('task', { eventId: 'single', source: 'browser_screenshot', bytes: imageFixture('sample.jpeg') })
  const frames = Array.from({ length: 6 }, (_, index) => storage.save('task', { eventId: 'video', source: 'record', bytes: frame(index) }))

  const state = (id: string): string => {
    const media = storage.read('task', id)
    return media === 'expired' ? 'expired' : media ? 'stored' : 'missing'
  }
  expect(state(single.id)).toBe('stored')
  expect(frames.map((media) => state(media.id))).toEqual(['stored', 'expired', 'expired', 'expired', 'stored', 'stored'])
  expect(storage.expired('task')).toEqual(new Set(frames.slice(1, 4).map((media) => media.id)))
  expect(readdirSync(join(root, 'task')).filter((name) => name.endsWith('.image'))).toHaveLength(4)

  storage.save('task', { eventId: 'video', source: 'record', bytes: frame(1) })
  expect(state(frames[1].id)).toBe('stored')
  expect(state(frames[4].id)).toBe('expired')

  const bytes = new TaskMediaStorage(join(root, 'bytes'), { ...limits, totalBytes: frame(0).byteLength * 3 })
  const sized = Array.from({ length: 5 }, (_, index) => bytes.save('task', { eventId: 'video', source: 'record', bytes: frame(index) }))
  expect(sized.map((media) => bytes.read('task', media.id) === 'expired')).toEqual([false, true, true, false, false])

  const edges = new TaskMediaStorage(join(root, 'edges'), { ...limits, count: 2 })
  const lone = Array.from({ length: 3 }, (_, index) => edges.save('task', { eventId: `event-${index}`, source: 'shot', bytes: frame(index) }))
  expect(lone.map((media) => edges.read('task', media.id) === 'expired')).toEqual([true, false, false])
})

function setupStore() {
  const store = new Store(join(testHome, randomUUID(), 'config.json'), { migrationsFolder: join(process.cwd(), 'apps/server/src/db/migrations') })
  onTestCleanup(() => store.close())
  store.addProject({ id: 'project', name: 'Test', path: testHome, createdAt: 0,
    monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
  for (const id of ['task', 'other']) store.addTask({
    id, projectId: 'project', title: id, prompt: 'Take a screenshot', cwd: testHome,
    agentId: 'codex', agentLabel: 'Codex', status: 'succeeded', deliveryStatus: 'no_changes', startedAt: 0,
    inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
    filesChanged: 0, additions: 0, deletions: 0
  })
  return store
}

test('events round-trip media references through storage, paging and task deletion', () => {
  const store = setupStore()
  const event: TaskEvent = { id: 'shot', taskId: 'task', ts: 1, stream: 'stdout', kind: 'output', category: 'tool_result', text: 'browser_screenshot' }
  const media = store.taskMedia.save('task', { eventId: event.id, source: 'browser_screenshot', bytes: imageFixture() })
  expect(store.appendEvent(event).media).toBeUndefined()
  expect(store.appendEvent({ ...event, media: [{ ...media, expired: true }] })).toMatchObject({ sequence: 1, media: [media] })
  store.appendEvent({ ...event, id: 'plain', text: 'no media' })

  expect(store.readEvents('task').map((entry) => entry.media)).toEqual([[media], undefined])
  expect(store.readEventsPage({ taskId: 'task', limit: 1, before: { taskId: 'task', sequence: 2 } }).events[0].media).toEqual([media])
  expect(store.readTaskOutput('task', { limit: 10 }).events[0].media).toEqual([media])

  const directory = join(store.getWorkspaceDirectory(store.getActiveWorkspace().id), 'task-media')
  store.taskMedia.remove('task')
  store.appendEvent({ ...event, media: undefined })
  expect(store.readEvents('task')[0].media).toBeUndefined()

  const limited = new TaskMediaStorage(directory, { ...limits, count: 1 })
  const old = limited.save('task', { eventId: 'frames', source: 'record', bytes: pngWithDimensions(2, 2) })
  const latest = limited.save('task', { eventId: 'frames', source: 'record', bytes: pngWithDimensions(3, 3) })
  store.appendEvent({ ...event, id: 'frames', media: [old, latest] })
  expect(store.readEvents('task').at(-1)!.media).toEqual([{ ...old, expired: true }, latest])

  store.deleteTaskCascade('task')
  expect(existsSync(join(directory, 'task'))).toBe(false)
})

test('media route serves bytes for a task-scoped token and rejects everything else', async () => {
  const store = setupStore()
  let now = 1_000
  const tokens = new TaskMediaTokens(10_000, () => now)
  const png = imageFixture()
  const media = store.taskMedia.save('task', { eventId: 'shot', source: 'browser_screenshot', bytes: png })
  const other = store.taskMedia.save('other', { eventId: 'shot', source: 'browser_screenshot', bytes: imageFixture('sample.webp') })
  const http = createAnvilHttpServer({
    invoke: () => undefined, subscribeAll: () => () => {},
    designFile: async () => undefined, designAuthorized: () => false,
    taskMedia: (token, taskId, mediaId) => resolveTaskMedia({ tokens, storage: store.taskMedia, hasTask: (id) => !!store.getTask(id) }, token, taskId, mediaId)
  }, { version: 'test', requireAuthentication: true, auth: { verifyPassword: async () => false }, externalOrigin: 'https://anvil.example.ts.net' })
  const url = await http.listen(0)
  onTestCleanup(() => http.close())

  const issued = tokens.issue('task')
  expect(tokens.issue('task')).toEqual(issued)
  expect((await fetch(`${url}/health`)).status).toBe(401)

  const response = await fetch(taskMediaUrl(url, issued.token, 'task', media.id))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(response.headers.get('cache-control')).toBe('private, max-age=3600, immutable')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(Buffer.from(await response.arrayBuffer()).equals(png)).toBe(true)

  const external = await new Promise<{ status?: number; type?: string }>((resolve, reject) => {
    const probe = request(taskMediaUrl(url, issued.token, 'task', media.id), { headers: { Host: 'anvil.example.ts.net' } }, (incoming) => {
      incoming.resume()
      incoming.on('end', () => resolve({ status: incoming.statusCode, type: incoming.headers['content-type'] }))
    })
    probe.on('error', reject)
    probe.end()
  })
  expect(external).toEqual({ status: 200, type: 'image/png' })

  const status = async (token: string, taskId: string, mediaId: string): Promise<number> =>
    (await fetch(taskMediaUrl(url, token, taskId, mediaId))).status
  expect(await status('wrong-token', 'task', media.id)).toBe(401)
  expect(await status(issued.token, 'other', other.id)).toBe(401)
  expect(await status(issued.token, 'missing', media.id)).toBe(401)
  expect(await status(issued.token, 'task', other.id)).toBe(404)
  expect(await status(issued.token, 'task', 'not-a-hash')).toBe(404)
  expect((await fetch(`${taskMediaUrl(url, issued.token, 'task', media.id)}?download=1`)).status).toBe(404)
  expect((await fetch(taskMediaUrl(url, issued.token, 'task', media.id), { headers: { Origin: 'https://evil.example' } })).status).toBe(403)

  const limited = new TaskMediaStorage(join(store.getWorkspaceDirectory(store.getActiveWorkspace().id), 'task-media'), { ...limits, count: 1 })
  limited.save('task', { eventId: 'later', source: 'browser_screenshot', bytes: pngWithDimensions(5, 5) })
  expect(await status(issued.token, 'task', media.id)).toBe(410)

  now += 6_000
  const rotated = tokens.issue('task')
  expect(rotated.token).not.toBe(issued.token)
  now += 5_000
  expect(await status(issued.token, 'task', media.id)).toBe(401)
  const deleted = tokens.issue('other')
  store.deleteTaskCascade('other')
  expect(await status(deleted.token, 'other', other.id)).toBe(404)
  tokens.revoke('other')
  expect(await status(deleted.token, 'other', other.id)).toBe(401)
})

test('client helper builds media URLs for local and remote servers and reuses tokens until they near expiry', async () => {
  expect(taskMediaUrl('http://127.0.0.1:4780', 'tok_en-1', 'task', 'abc')).toBe('http://127.0.0.1:4780/task-media/tok_en-1/task/abc')
  expect(taskMediaUrl('https://anvil.example.ts.net/', 'tok', 'task', 'abc')).toBe('https://anvil.example.ts.net/task-media/tok/task/abc')

  let now = 0
  const issued: string[] = []
  let fail = false
  const issue = async (taskId: string): Promise<TaskMediaToken> => {
    if (fail) throw new Error('offline')
    issued.push(taskId)
    return { taskId, token: `token-${issued.length}`, expiresAt: now + 600_000 }
  }
  const mediaUrl = createTaskMediaUrls('https://anvil.example.ts.net', issue, () => now)
  const [first, second] = await Promise.all([mediaUrl('task', { id: 'a' }), mediaUrl('task', { id: 'b' })])
  expect(first).toBe('https://anvil.example.ts.net/task-media/token-1/task/a')
  expect(second).toBe('https://anvil.example.ts.net/task-media/token-1/task/b')
  expect(await mediaUrl('other', { id: 'a' })).toContain('/token-2/other/a')
  expect(issued).toEqual(['task', 'other'])

  const refreshed = await Promise.all([mediaUrl('task', { id: 'a' }, { failedUrl: first }), mediaUrl('task', { id: 'b' }, { failedUrl: second })])
  expect(refreshed).toEqual(['https://anvil.example.ts.net/task-media/token-3/task/a', 'https://anvil.example.ts.net/task-media/token-3/task/b'])
  expect(await mediaUrl('task', { id: 'a' }, { failedUrl: first })).toBe(refreshed[0])

  now = 560_000
  fail = true
  await expect(mediaUrl('task', { id: 'a' })).rejects.toThrow('offline')
  fail = false
  expect(await mediaUrl('task', { id: 'a' })).toContain('/token-4/task/a')
})

test('attaches a stored screenshot as a readable file that survives eviction and is listed in the prompt', () => {
  const root = join(testHome, `media-${randomUUID()}`)
  const storage = new TaskMediaStorage(root)
  const png = imageFixture()
  const jpeg = imageFixture('sample.jpeg')
  const first = storage.save('task-1', { eventId: 'event-1', source: 'browser_screenshot', bytes: png })
  const second = storage.save('task-1', { eventId: 'event-2', source: 'page_snapshot', bytes: jpeg })

  expect(storage.attach('task-1', 'not-a-hash')).toBeUndefined()
  expect(storage.attach('task-1', sha(new Uint8Array([1])))).toBeUndefined()
  expect(storage.attach('task-2', first.id)).toBeUndefined()

  const file = storage.attach('task-1', first.id)
  if (!file || file === 'expired') throw new Error('Expected an attached file')
  expect(file).toEqual({ id: first.id, path: join(root, 'task-1', 'attached', `${first.id.slice(0, 16)}.png`), mimeType: 'image/png', width: first.width, height: first.height, source: 'browser_screenshot' })
  expect(new Uint8Array(readFileSync(file.path))).toEqual(new Uint8Array(png))
  expect(storage.attach('task-1', first.id)).toEqual(file)

  rmSync(join(root, 'task-1', `${first.id}.image`))
  rmSync(join(root, 'task-1', `${second.id}.image`))
  expect(storage.attach('task-1', first.id)).toEqual(file)
  expect(storage.attach('task-1', second.id)).toBe('expired')

  expect(promptWithScreenshots('Fix this', [])).toBe('Fix this')
  expect(promptWithScreenshots('Fix this', [file])).toBe(
    `Fix this\n\nAttached screenshot from earlier in this task (saved outside the repository; open it directly from this path):\n- ${file.path} (browser_screenshot, ${first.width}x${first.height})`)
  storage.remove('task-1')
  expect(existsSync(file.path)).toBe(false)
})
