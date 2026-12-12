const HIDDEN_FLUSH_MS = 100

export function frameBatched<T>(apply: (items: T[]) => void): { push: (item: T) => void; dispose: () => void } {
  let queue: T[] = []
  let frame = 0
  let timer = 0
  const flush = (): void => {
    window.cancelAnimationFrame(frame)
    window.clearTimeout(timer)
    frame = 0
    timer = 0
    const items = queue
    queue = []
    if (items.length) apply(items)
  }
  return {
    push(item) {
      queue.push(item)
      if (frame || timer) return
      frame = window.requestAnimationFrame(flush)
      timer = window.setTimeout(flush, HIDDEN_FLUSH_MS)
    },
    dispose() {
      flush()
    }
  }
}
