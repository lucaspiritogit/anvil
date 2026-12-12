import { useStore } from './store'

const INTENT_DELAY_MS = 90
let intentTimer = 0

export function intendToOpenTask(taskId: string): void {
  window.clearTimeout(intentTimer)
  intentTimer = window.setTimeout(() => useStore.getState().prefetchTaskEvents(taskId), INTENT_DELAY_MS)
}

export function cancelTaskIntent(): void {
  window.clearTimeout(intentTimer)
}
