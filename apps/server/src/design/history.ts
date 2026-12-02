import type { DesignCanvas, DesignFrame, DesignFrameContent, DesignHistoryResult, DesignHistoryState } from '@anvil/protocol/design'
import type { createFrameWrites } from './frame-writes'

export const HISTORY_LIMIT = 100
export const COALESCE_MS = 1_000

type Direction = 'undo' | 'redo'

export type HistoryEntry =
  | { kind: 'source'; frameId: string; before: string; after: string; beforeTargets: string[]; afterTargets: string[]; coalesce: boolean }
  | { kind: 'record'; frameId: string; before: DesignFrame; after: DesignFrame; coalesce: boolean }
  | { kind: 'create' | 'delete'; frameId: string; frame: DesignFrame; html: string; index: number }

type Stored = HistoryEntry & { at: number }
type Change = Pick<DesignHistoryResult, 'removed' | 'targets' | 'html' | 'revision'>

interface HistoryDependencies {
  frames: Pick<ReturnType<typeof createFrameWrites>, 'editSource' | 'replace' | 'restore' | 'remove'>
  readCanvas(workspaceId: string, designId: string): Promise<DesignCanvas>
  readFrame(workspaceId: string, designId: string, frame: DesignFrame): Promise<string>
  present(designId: string, html: string): DesignFrameContent
  now(): number
}

class Conflict extends Error {}

const FRAME_KEYS = ['id', 'name', 'page', 'file', 'width', 'height', 'x', 'y'] as const
const sameFrame = (left: DesignFrame, right: DesignFrame): boolean =>
  FRAME_KEYS.every((key) => left[key] === right[key]) && Boolean(left.locked) === Boolean(right.locked)
const sameSet = (left: string[], right: string[]): boolean => left.length === right.length && left.every((entry) => right.includes(entry))

export function createDesignHistory({ frames, readCanvas, readFrame, present, now }: HistoryDependencies) {
  const stacks = new Map<string, { undo: Stored[]; redo: Stored[] }>()
  const queues = new Map<string, Promise<void>>()
  const stacksOf = (designId: string): { undo: Stored[]; redo: Stored[] } => {
    let entry = stacks.get(designId)
    if (!entry) {
      entry = { undo: [], redo: [] }
      stacks.set(designId, entry)
    }
    return entry
  }
  const state = (designId: string): DesignHistoryState => {
    const entry = stacks.get(designId)
    return { undo: entry?.undo.length ?? 0, redo: entry?.redo.length ?? 0 }
  }
  const serial = <T>(designId: string, run: () => Promise<T>): Promise<T> => {
    const next = (queues.get(designId) ?? Promise.resolve()).then(run, run)
    const settled = next.then(() => {}, () => {}).then(() => { if (queues.get(designId) === settled) queues.delete(designId) })
    queues.set(designId, settled)
    return next
  }

  const merge = (top: Stored | undefined, entry: HistoryEntry, at: number): boolean => {
    if (!top || top.frameId !== entry.frameId || at - top.at > COALESCE_MS) return false
    if (entry.kind === 'record' && top.kind === 'create' && sameFrame(top.frame, entry.before)) {
      top.frame = entry.after
      return true
    }
    if (entry.kind === 'record' && top.kind === 'record' && entry.coalesce && top.coalesce && sameFrame(top.after, entry.before)) {
      top.after = entry.after
      return true
    }
    if (entry.kind === 'source' && top.kind === 'source' && entry.coalesce && top.coalesce && top.after === entry.before && sameSet(top.afterTargets, entry.beforeTargets)) {
      top.after = entry.after
      top.afterTargets = entry.afterTargets
      return true
    }
    return false
  }

  const record = (designId: string, entry: HistoryEntry): void => {
    if (entry.kind === 'record' && sameFrame(entry.before, entry.after)) return
    const { undo, redo } = stacksOf(designId)
    redo.length = 0
    const at = now()
    const top = undo.at(-1)
    if (merge(top, entry, at)) {
      top!.at = at
      const unchanged = (top!.kind === 'record' && sameFrame(top!.before, top!.after)) || (top!.kind === 'source' && top!.before === top!.after)
      if (unchanged) undo.pop()
      return
    }
    undo.push({ ...entry, at })
    if (undo.length > HISTORY_LIMIT) undo.splice(0, undo.length - HISTORY_LIMIT)
  }

  const apply = async (workspaceId: string, designId: string, entry: Stored, direction: Direction): Promise<Change> => {
    const canvas = await readCanvas(workspaceId, designId)
    const index = canvas.frames.findIndex((frame) => frame.id === entry.frameId)
    const current: DesignFrame | undefined = canvas.frames[index]
    if (entry.kind === 'source') {
      if (!current) throw new Conflict()
      const [from, to] = direction === 'undo' ? [entry.after, entry.before] : [entry.before, entry.after]
      await frames.editSource(workspaceId, designId, entry.frameId, (source) => {
        if (source !== from) throw new Conflict()
        return { source: to }
      })
      return { ...present(designId, to), targets: direction === 'undo' ? entry.beforeTargets : entry.afterTargets }
    }
    if (entry.kind === 'record') {
      const [from, to] = direction === 'undo' ? [entry.after, entry.before] : [entry.before, entry.after]
      if (!current || !sameFrame(current, from) || !canvas.pages.some((page) => page.id === to.page)) throw new Conflict()
      await frames.replace(workspaceId, designId, to)
      return {}
    }
    if ((entry.kind === 'create') === (direction === 'undo')) {
      if (!current || !sameFrame(current, entry.frame) || await readFrame(workspaceId, designId, current).catch(() => undefined) !== entry.html) throw new Conflict()
      await frames.remove(workspaceId, designId, null, entry.frameId)
      return { removed: true }
    }
    if (current || canvas.frames.some((frame) => frame.file === entry.frame.file) || !canvas.pages.some((page) => page.id === entry.frame.page)) throw new Conflict()
    await frames.restore(workspaceId, designId, entry.frame, entry.html, Math.min(entry.index, canvas.frames.length))
    return present(designId, entry.html)
  }

  return {
    state,
    serial,
    record,
    clear(designId: string): void {
      stacks.delete(designId)
    },
    step(workspaceId: string, designId: string, direction: Direction): Promise<DesignHistoryResult> {
      return serial(designId, async () => {
        const all = stacksOf(designId)
        const [from, to] = direction === 'undo' ? [all.undo, all.redo] : [all.redo, all.undo]
        const entry = from.at(-1)
        if (!entry) return { applied: false, history: state(designId) }
        let change: Change
        try {
          change = await apply(workspaceId, designId, entry, direction)
        } catch (error) {
          if (!(error instanceof Conflict)) throw error
          all.undo = all.undo.filter((other) => other.frameId !== entry.frameId)
          all.redo = all.redo.filter((other) => other.frameId !== entry.frameId)
          return { applied: false, frameId: entry.frameId, history: state(designId), message: `Nothing to ${direction} for this frame because it changed` }
        }
        from.pop()
        entry.at = 0
        to.push(entry)
        return { applied: true, frameId: entry.frameId, history: state(designId), ...change }
      })
    }
  }
}
