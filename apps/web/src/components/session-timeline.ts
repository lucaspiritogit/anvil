import type { Task } from '@anvil/protocol/types'

const MIN_WIDTH = 4

export interface SessionTimelineBar {
  task: Task
  left: number
  width: number
}

export function sessionTimeline(children: readonly Task[], now: number): { start: number; end: number; bars: SessionTimelineBar[] } | null {
  if (!children.length) return null
  const spans = children
    .map((task) => ({ task, from: task.startedAt, to: Math.max(task.startedAt, task.endedAt ?? (task.status === 'running' ? now : task.startedAt)) }))
    .sort((first, second) => first.from - second.from)
  const start = spans[0].from
  const end = Math.max(start + 1000, ...spans.map((span) => span.to))
  const total = end - start
  return {
    start,
    end,
    bars: spans.map(({ task, from, to }) => {
      const width = Math.max(MIN_WIDTH, (to - from) / total * 100)
      return { task, width, left: Math.min(100 - width, (from - start) / total * 100) }
    })
  }
}
