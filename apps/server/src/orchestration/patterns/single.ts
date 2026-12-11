import type { CrewPatternRunner } from '../engine'

/** One builder session: the flowchart's "simple" branch, run through the crew machinery. */
export const singlePattern: CrewPatternRunner = {
  start(context, crew) {
    const seat = crew.workflow.roles.builder?.[0]
    if (!seat) throw new Error('Choose a builder for the crew')
    context.setStage(crew.taskId, 'Build', 1)
    context.spawnWorker(crew.taskId, { role: 'builder', label: 'Builder', seat })
  },
  async onWorkerFinished(context, crew, worker, exit) {
    if (worker.role !== 'builder') return
    if (exit.cancelled) return
    if (exit.code === 0) await context.finish(crew.taskId, 'succeeded')
    else await context.finish(crew.taskId, 'failed', exit.error ?? 'The builder stopped before finishing.')
  }
}
