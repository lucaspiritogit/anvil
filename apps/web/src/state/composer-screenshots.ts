import { create } from 'zustand'
import { TASK_IMAGE_LIMITS, type TaskEventMedia } from '@anvil/protocol/types'

export interface ComposerScreenshot {
  taskId: string
  media: TaskEventMedia
  ts: number
}

interface ComposerScreenshotDraft {
  items: ComposerScreenshot[]
  target: string | null
}

export interface OutputJump {
  taskId: string
  eventId: string
  sequence?: number
  nonce: number
}

interface ComposerScreenshotState {
  drafts: Record<string, ComposerScreenshotDraft>
  focus: { taskId: string; nonce: number; notice: string } | null
  jump: OutputJump | null
}

const EMPTY: ComposerScreenshotDraft = { items: [], target: null }
let nonce = 0

export const useComposerScreenshots = create<ComposerScreenshotState>(() => ({ drafts: {}, focus: null, jump: null }))

export function useComposerScreenshotDraft(taskId: string): ComposerScreenshotDraft {
  return useComposerScreenshots((state) => state.drafts[taskId] ?? EMPTY)
}

function patchDraft(taskId: string, patch: (draft: ComposerScreenshotDraft) => ComposerScreenshotDraft): void {
  useComposerScreenshots.setState((state) => {
    const next = patch(state.drafts[taskId] ?? EMPTY)
    const drafts = { ...state.drafts }
    if (next.items.length || next.target) drafts[taskId] = next
    else delete drafts[taskId]
    return { drafts }
  })
}

export function askAboutScreenshot(input: ComposerScreenshot, target?: string): { ok: boolean; text: string } {
  const { taskId, media } = input
  const draft = useComposerScreenshots.getState().drafts[taskId] ?? EMPTY
  const known = draft.items.some((item) => item.media.id === media.id)
  if (!known) {
    if (draft.items.length >= TASK_IMAGE_LIMITS.count) {
      return { ok: false, text: `Attach at most ${TASK_IMAGE_LIMITS.count} screenshots. Remove one first.` }
    }
    if (media.bytes > TASK_IMAGE_LIMITS.perImageBytes) return { ok: false, text: 'Screenshots must be at most 10 MiB each' }
    if (draft.items.reduce((sum, item) => sum + item.media.bytes, media.bytes) > TASK_IMAGE_LIMITS.totalBytes) {
      return { ok: false, text: 'Combined screenshots must be at most 20 MiB' }
    }
  }
  const text = known ? 'Already in composer' : 'Added to composer'
  useComposerScreenshots.setState((state) => ({
    drafts: { ...state.drafts, [taskId]: { items: known ? draft.items : [...draft.items, input], target: target ?? draft.target } },
    focus: { taskId, nonce: ++nonce, notice: text }
  }))
  return { ok: true, text }
}

export function removeComposerScreenshot(taskId: string, mediaId: string): void {
  patchDraft(taskId, (draft) => ({ ...draft, items: draft.items.filter((item) => item.media.id !== mediaId) }))
}

export function setComposerScreenshotTarget(taskId: string, target: string | null): void {
  patchDraft(taskId, (draft) => ({ ...draft, target }))
}

export function clearComposerScreenshots(taskId: string): void {
  patchDraft(taskId, () => EMPTY)
}

export function requestOutputJump(input: Omit<OutputJump, 'nonce'>): void {
  useComposerScreenshots.setState({ jump: { ...input, nonce: ++nonce } })
}

export function finishOutputJump(done: OutputJump): void {
  useComposerScreenshots.setState((state) => state.jump?.nonce === done.nonce ? { jump: null } : {})
}
