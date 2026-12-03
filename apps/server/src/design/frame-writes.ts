import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DesignActivity, DesignActivityTarget, DesignCanvas, DesignFrame, DesignFrameContent, DesignFramePatch, DesignFramePhase, DesignPage } from '@anvil/protocol/design'
import { healPartialHtml, planReveal, REVEAL_TICK_MS } from './html'

export const DEFAULT_FRAME_SIZE = { width: 1280, height: 800 }
const FRAME_GAP = 120
const STREAM_IDLE_MS = 30_000
const WRITING = 'The agent is writing this frame. Try again when it finishes.'

export interface FrameInput {
  name?: string
  page?: string
  html?: string
  width?: number
  height?: number
  x?: number
  y?: number
}

export interface FrameEdit {
  old_str: string
  new_str: string
}

export type FramePatch = Omit<FrameInput, 'html'>

export const slug = (name: string, fallback: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || fallback

const uniqueId = (base: string, taken: (id: string) => boolean): string => {
  let id = base
  for (let suffix = 2; taken(id); suffix++) id = `${base}-${suffix}`
  return id
}

const unlocked = (frame: DesignFrame): DesignFrame => {
  if (frame.locked) throw new Error(`Frame ${frame.id} is a locked baseline. Create a new frame beside it for the redesign, or delete it if it is wrong.`)
  return frame
}

interface Stream {
  workspaceId: string
  designId: string
  frame: DesignFrame
  taskId: string
  html: string
  idle?: NodeJS.Timeout
}

interface FrameWriteDependencies {
  directory(workspaceId: string, designId: string): string
  readCanvas(workspaceId: string, designId: string): Promise<DesignCanvas>
  viewedPage(designId: string): string | undefined
  remember(designId: string, path: string, content: string | undefined): void
  send(channel: string, payload: unknown): void
  compose(designId: string, html: string): string
  present(designId: string, html: string): DesignFrameContent
  ensureLibrary(workspaceId: string, designId: string): Promise<void>
}

export function createFrameWrites({ directory, readCanvas, viewedPage, remember, send, compose, present, ensureLibrary }: FrameWriteDependencies) {
  const streams = new Map<string, Stream>()
  const reveals = new Map<string, NodeJS.Timeout>()
  const activities = new Map<string, DesignActivity>()
  const aimed = new Map<string, DesignActivityTarget[]>()
  const edits = new Map<string, Promise<void>>()
  const key = (designId: string, frameId: string): string => `${designId}:${frameId}`

  const push = (designId: string, frameId: string, html: string, phase: DesignFramePhase, flash = false): void => {
    send('design:frame', { designId, frameId, ...(phase === 'final' ? present(designId, html) : { html: compose(designId, html) }), phase, ...(flash ? { flash } : {}) })
  }
  const setActivity = (designId: string, activity: DesignActivity | null): void => {
    if (activity) activities.set(designId, activity)
    else activities.delete(designId)
    send('design:activity', { designId, activity })
  }
  const updateActivity = (designId: string, taskId: string | null, patch: Partial<DesignActivity>): void => {
    const activity = activities.get(designId)
    if (activity?.taskId === taskId) setActivity(designId, { ...activity, ...patch })
  }
  const touch = (designId: string, taskId: string | null, frameId?: string): void => {
    const activity = activities.get(designId)
    if (!activity) return
    const targets = frameId ? activity.targets.filter((target) => target.frameId !== frameId) : activity.targets
    if (activity.ghost || targets.length !== activity.targets.length) updateActivity(designId, taskId, { ghost: null, targets })
  }

  const write = async (workspaceId: string, designId: string, path: string, content: string): Promise<void> => {
    const file = join(directory(workspaceId, designId), path)
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    remember(designId, path, content)
    await writeFile(file, content)
  }
  const writeCanvas = async (workspaceId: string, designId: string, { pages, frames }: DesignCanvas): Promise<void> => {
    await write(workspaceId, designId, 'canvas.json', `${JSON.stringify({ pages, frames }, null, 2)}\n`)
    send('design:changed', { designId, paths: ['canvas.json'] })
  }
  const readHtml = (workspaceId: string, designId: string, frame: DesignFrame): Promise<string> =>
    readFile(join(directory(workspaceId, designId), frame.file), 'utf8').catch(() => '')
  const requireFrame = (frames: DesignFrame[], frameId: string): DesignFrame => {
    const frame = frames.find((entry) => entry.id === frameId)
    if (!frame) throw new Error(`Frame ${frameId} not found. Call design_canvas for frame ids.`)
    return frame
  }
  const placement = (canvas: DesignCanvas, page: string): { x: number; y: number } => {
    const frames = canvas.frames.filter((frame) => frame.page === page)
    return frames.length
      ? { x: Math.max(...frames.map((frame) => frame.x + frame.width)) + FRAME_GAP, y: Math.min(...frames.map((frame) => frame.y)) }
      : { x: 0, y: 0 }
  }
  const defaultPage = (canvas: DesignCanvas, designId: string): string => {
    const viewed = viewedPage(designId)
    return canvas.pages.some((page) => page.id === viewed) ? viewed! : canvas.pages[0].id
  }
  const resolvePage = (canvas: DesignCanvas, designId: string, wanted: string | undefined): { pages: DesignPage[]; page: string } => {
    const name = wanted?.trim()
    if (!name) return { pages: canvas.pages, page: defaultPage(canvas, designId) }
    const found = canvas.pages.find((page) => page.id === name) ?? canvas.pages.find((page) => page.name.toLowerCase() === name.toLowerCase())
    if (found) return { pages: canvas.pages, page: found.id }
    const page = { id: uniqueId(slug(name, 'page'), (id) => canvas.pages.some((entry) => entry.id === id)), name: name.slice(0, 80) }
    return { pages: [...canvas.pages, page], page: page.id }
  }
  const requirePage = (canvas: DesignCanvas, pageId: string): DesignPage => {
    const page = canvas.pages.find((entry) => entry.id === pageId)
    if (!page) throw new Error('Page not found')
    return page
  }
  const removeFrameFiles = async (workspaceId: string, designId: string, removed: DesignFrame[], kept: DesignFrame[]): Promise<void> => {
    for (const frame of removed) {
      cancelReveal(designId, frame.id)
      if (kept.some((entry) => entry.file === frame.file)) continue
      remember(designId, frame.file, undefined)
      await rm(join(directory(workspaceId, designId), frame.file), { force: true })
    }
  }

  const cancelReveal = (designId: string, frameId: string): void => {
    clearInterval(reveals.get(key(designId, frameId)))
    reveals.delete(key(designId, frameId))
  }
  const show = (designId: string, frameId: string, before: string, after: string): void => {
    cancelReveal(designId, frameId)
    const plan = planReveal(before, after)
    if (!plan) {
      push(designId, frameId, after, 'final', before.trim() !== '')
      return
    }
    let step = 0
    const timer = setInterval(() => {
      const end = plan.steps[step++]
      if (step < plan.steps.length) {
        push(designId, frameId, healPartialHtml(after.slice(0, end)), 'reveal')
        return
      }
      cancelReveal(designId, frameId)
      push(designId, frameId, after, 'final')
    }, REVEAL_TICK_MS)
    timer.unref()
    reveals.set(key(designId, frameId), timer)
    push(designId, frameId, healPartialHtml(after.slice(0, plan.start)), 'reveal')
  }

  const finishStream = async (stream: Stream): Promise<void> => {
    const streamKey = key(stream.designId, stream.frame.id)
    if (streams.get(streamKey) !== stream) return
    clearTimeout(stream.idle)
    streams.delete(streamKey)
    await write(stream.workspaceId, stream.designId, stream.frame.file, stream.html)
    push(stream.designId, stream.frame.id, stream.html, 'final')
    updateActivity(stream.designId, stream.taskId, { streamingFrameId: null })
  }
  const claim = (designId: string, frameId: string, taskId: string | null): void => {
    const stream = streams.get(key(designId, frameId))
    if (!stream) return
    if (stream.taskId !== taskId) throw new Error(taskId === null ? WRITING : 'Another agent is streaming this frame')
    clearTimeout(stream.idle)
    streams.delete(key(designId, frameId))
    updateActivity(designId, taskId, { streamingFrameId: null })
  }

  return {
    async create(workspaceId: string, designId: string, taskId: string, input: FrameInput & { locked?: boolean }): Promise<DesignFrame> {
      await ensureLibrary(workspaceId, designId)
      const canvas = await readCanvas(workspaceId, designId)
      const id = uniqueId(slug(input.name ?? '', 'frame'), (taken) => canvas.frames.some((frame) => frame.id === taken))
      const { pages, page } = resolvePage(canvas, designId, input.page)
      const position = placement(canvas, page)
      const frame: DesignFrame = {
        id, name: input.name?.trim() || id, page, file: `frames/${id}.html`,
        width: input.width ?? DEFAULT_FRAME_SIZE.width, height: input.height ?? DEFAULT_FRAME_SIZE.height,
        x: input.x ?? position.x, y: input.y ?? position.y, ...(input.locked ? { locked: true } : {})
      }
      await write(workspaceId, designId, frame.file, input.html ?? '')
      await writeCanvas(workspaceId, designId, { pages, frames: [...canvas.frames, frame] })
      const drafts = activities.get(designId)?.drafts ?? []
      updateActivity(designId, taskId, { ghost: null, drafts: [...drafts, frame.id] })
      if (input.html) show(designId, frame.id, '', input.html)
      return frame
    },

    async set(workspaceId: string, designId: string, taskId: string, frameId: string, html: string): Promise<DesignFrame> {
      const frame = unlocked(requireFrame((await readCanvas(workspaceId, designId)).frames, frameId))
      claim(designId, frameId, taskId)
      await ensureLibrary(workspaceId, designId)
      const before = await readHtml(workspaceId, designId, frame)
      await write(workspaceId, designId, frame.file, html)
      touch(designId, taskId, frameId)
      show(designId, frame.id, before, html)
      return frame
    },

    async edit(workspaceId: string, designId: string, taskId: string, frameId: string, find: string, replace: string): Promise<DesignFrame> {
      return this.editBatch(workspaceId, designId, taskId, frameId, [{ old_str: find, new_str: replace }])
    },

    async editBatch(workspaceId: string, designId: string, taskId: string, frameId: string, replacements: FrameEdit[]): Promise<DesignFrame> {
      if (!replacements.length) throw new Error('edits must contain at least one edit')
      const frame = unlocked(requireFrame((await readCanvas(workspaceId, designId)).frames, frameId))
      const before = await readHtml(workspaceId, designId, frame)
      let current = before
      for (let index = 0; index < replacements.length; index++) {
        const { old_str: find, new_str: replace } = replacements[index]
        const label = replacements.length > 1 ? `edits[${index}].old_str` : 'old_str'
        if (!find) throw new Error(`${label} must not be empty`)
        const matches = current.split(find).length - 1
        if (matches !== 1) throw new Error(`${label} must match exactly once; it matched ${matches} times. Include more surrounding text.`)
        current = current.replace(find, () => replace)
      }
      return this.set(workspaceId, designId, taskId, frameId, current)
    },

    async append(workspaceId: string, designId: string, taskId: string, frameId: string, chunk: string, start: boolean, done: boolean): Promise<{ frameId: string; length: number; open: boolean }> {
      const streamKey = key(designId, frameId)
      let stream = streams.get(streamKey)
      if (stream && stream.taskId !== taskId) throw new Error('Another agent is streaming this frame')
      if (start || !stream) {
        if (!start) throw new Error('No stream is open on this frame. Send the first section with start: true.')
        const frame = unlocked(requireFrame((await readCanvas(workspaceId, designId)).frames, frameId))
        await ensureLibrary(workspaceId, designId)
        if (stream) clearTimeout(stream.idle)
        cancelReveal(designId, frameId)
        stream = { workspaceId, designId, frame, taskId, html: '' }
        streams.set(streamKey, stream)
        updateActivity(designId, taskId, { streamingFrameId: frameId })
      }
      const open = stream
      open.html += chunk
      clearTimeout(open.idle)
      open.idle = setTimeout(() => { void finishStream(open) }, STREAM_IDLE_MS)
      open.idle.unref()
      touch(designId, taskId, frameId)
      if (done) await finishStream(open)
      else push(designId, frameId, healPartialHtml(open.html), 'stream')
      return { frameId, length: open.html.length, open: !done }
    },

    async update(workspaceId: string, designId: string, taskId: string | null, frameId: string, patch: FramePatch | DesignFramePatch): Promise<DesignFrame> {
      const canvas = await readCanvas(workspaceId, designId)
      const frame = requireFrame(canvas.frames, frameId)
      const { page: wanted, ...rest }: FramePatch = patch
      const { pages, page } = wanted === undefined ? { pages: canvas.pages, page: frame.page } : resolvePage(canvas, designId, wanted)
      const updated: DesignFrame = { ...frame, ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)), page }
      if (patch.name !== undefined) updated.name = patch.name.trim() || frame.name
      if (page !== frame.page && rest.x === undefined && rest.y === undefined) Object.assign(updated, placement(canvas, page))
      await writeCanvas(workspaceId, designId, { pages, frames: canvas.frames.map((entry) => entry.id === frameId ? updated : entry) })
      touch(designId, taskId)
      return updated
    },

    async remove(workspaceId: string, designId: string, taskId: string | null, frameId: string): Promise<void> {
      const canvas = await readCanvas(workspaceId, designId)
      const frame = requireFrame(canvas.frames, frameId)
      claim(designId, frameId, taskId)
      const kept = canvas.frames.filter((entry) => entry.id !== frameId)
      await writeCanvas(workspaceId, designId, { pages: canvas.pages, frames: kept })
      await removeFrameFiles(workspaceId, designId, [frame], kept)
      touch(designId, taskId, frameId)
      const drafts = activities.get(designId)?.drafts
      if (drafts?.includes(frameId)) updateActivity(designId, taskId ?? activities.get(designId)!.taskId, { drafts: drafts.filter((id) => id !== frameId) })
    },

    async duplicate(workspaceId: string, designId: string, frameId: string): Promise<DesignFrame> {
      const canvas = await readCanvas(workspaceId, designId)
      const frame = requireFrame(canvas.frames, frameId)
      if (streams.has(key(designId, frameId))) throw new Error(WRITING)
      await ensureLibrary(workspaceId, designId)
      const html = await readHtml(workspaceId, designId, frame)
      const id = uniqueId(slug(`${frame.name} copy`, 'frame'), (taken) => canvas.frames.some((entry) => entry.id === taken))
      const copy: DesignFrame = {
        id, name: `${frame.name} copy`.slice(0, 200), page: frame.page, file: `frames/${id}.html`,
        width: frame.width, height: frame.height, ...placement(canvas, frame.page)
      }
      await write(workspaceId, designId, copy.file, html)
      await writeCanvas(workspaceId, designId, { pages: canvas.pages, frames: [...canvas.frames, copy] })
      push(designId, copy.id, html, 'final')
      return copy
    },

    async replace(workspaceId: string, designId: string, frame: DesignFrame): Promise<void> {
      const canvas = await readCanvas(workspaceId, designId)
      requireFrame(canvas.frames, frame.id)
      await writeCanvas(workspaceId, designId, { pages: canvas.pages, frames: canvas.frames.map((entry) => entry.id === frame.id ? frame : entry) })
    },

    async restore(workspaceId: string, designId: string, frame: DesignFrame, html: string, index: number): Promise<void> {
      await ensureLibrary(workspaceId, designId)
      const canvas = await readCanvas(workspaceId, designId)
      await write(workspaceId, designId, frame.file, html)
      await writeCanvas(workspaceId, designId, { pages: canvas.pages, frames: [...canvas.frames.slice(0, index), frame, ...canvas.frames.slice(index)] })
      push(designId, frame.id, html, 'final')
    },

    editSource<T extends { source: string }>(workspaceId: string, designId: string, frameId: string, change: (source: string) => T): Promise<T> {
      const editKey = key(designId, frameId)
      const run = async (): Promise<T> => {
        const frame = unlocked(requireFrame((await readCanvas(workspaceId, designId)).frames, frameId))
        if (streams.has(editKey) || reveals.has(editKey)) throw new Error(WRITING)
        await ensureLibrary(workspaceId, designId)
        const before = await readHtml(workspaceId, designId, frame)
        const result = change(before)
        if (result.source !== before) {
          await write(workspaceId, designId, frame.file, result.source)
          push(designId, frameId, result.source, 'final')
        }
        return result
      }
      const next = (edits.get(editKey) ?? Promise.resolve()).then(run, run)
      const settled = next.then(() => {}, () => {}).then(() => { if (edits.get(editKey) === settled) edits.delete(editKey) })
      edits.set(editKey, settled)
      return next
    },

    async turnStarted(workspaceId: string, designId: string, taskId: string, agentLabel: string): Promise<void> {
      const canvas = await readCanvas(workspaceId, designId).catch(() => null)
      const page = canvas ? defaultPage(canvas, designId) : null
      const targets = (aimed.get(designId) ?? []).filter((target) => canvas?.frames.some((frame) => frame.id === target.frameId))
      aimed.delete(designId)
      const blank = canvas && page && !canvas.frames.some((frame) => frame.page === page)
      setActivity(designId, { taskId, agentLabel, status: null, streamingFrameId: null, drafts: [], targets, ghost: blank ? { page, ...placement(canvas, page), ...DEFAULT_FRAME_SIZE } : null })
    },

    aim(designId: string, targets: DesignActivityTarget[]): void {
      if (targets.length) aimed.set(designId, targets)
      else aimed.delete(designId)
      const activity = activities.get(designId)
      if (activity && targets.length) setActivity(designId, { ...activity, ghost: null, targets })
    },

    async addPage(workspaceId: string, designId: string, name: string): Promise<DesignCanvas> {
      const canvas = await readCanvas(workspaceId, designId)
      const page = { id: uniqueId(slug(name, 'page'), (id) => canvas.pages.some((entry) => entry.id === id)), name: name.trim() }
      const next = { pages: [...canvas.pages, page], frames: canvas.frames }
      await writeCanvas(workspaceId, designId, next)
      return next
    },

    async renamePage(workspaceId: string, designId: string, pageId: string, name: string): Promise<DesignCanvas> {
      const canvas = await readCanvas(workspaceId, designId)
      requirePage(canvas, pageId)
      const next = { pages: canvas.pages.map((page) => page.id === pageId ? { ...page, name: name.trim() } : page), frames: canvas.frames }
      await writeCanvas(workspaceId, designId, next)
      return next
    },

    async deletePage(workspaceId: string, designId: string, pageId: string): Promise<DesignCanvas> {
      const canvas = await readCanvas(workspaceId, designId)
      requirePage(canvas, pageId)
      if (canvas.pages.length === 1) throw new Error('A design needs at least one page')
      const removed = canvas.frames.filter((frame) => frame.page === pageId)
      if (removed.some((frame) => streams.has(key(designId, frame.id)))) throw new Error('The agent is writing a frame on this page')
      const next = { pages: canvas.pages.filter((page) => page.id !== pageId), frames: canvas.frames.filter((frame) => frame.page !== pageId) }
      await writeCanvas(workspaceId, designId, next)
      await removeFrameFiles(workspaceId, designId, removed, next.frames)
      return next
    },

    async turnEnded(designId: string, taskId: string): Promise<void> {
      for (const stream of [...streams.values()]) if (stream.designId === designId && stream.taskId === taskId) await finishStream(stream)
      if (activities.get(designId)?.taskId === taskId) setActivity(designId, null)
    },

    status(designId: string, taskId: string, status: string): void {
      updateActivity(designId, taskId, { status: status.trim().slice(0, 140) || null })
    },

    activity: (designId: string): DesignActivity | null => activities.get(designId) ?? null,

    busy: (designId: string, frameId: string): boolean => streams.has(key(designId, frameId)) || reveals.has(key(designId, frameId)),

    close(): void {
      for (const stream of streams.values()) clearTimeout(stream.idle)
      for (const timer of reveals.values()) clearInterval(timer)
      streams.clear()
      reveals.clear()
    }
  }
}
