import type { CrewPatternRunner } from '../engine'
import { builderRecipients, restartCycle, startBuild } from './builder-verifier'

/** One builder session: the flowchart's "simple" branch, run through the crew machinery. */
export const singlePattern: CrewPatternRunner = {
  start: (context, crew) => startBuild(context, crew),
  async onWorkerFinished(context, crew, worker, exit) {
    if (worker.role !== 'builder' || exit.cancelled) return
    if (exit.code !== 0) {
      await context.finish(crew.taskId, 'failed', exit.error ?? 'The builder stopped before finishing.')
      return
    }
    await context.commitWork(crew.taskId)
    await context.complete(crew.taskId)
  },
  recipients: builderRecipients,
  onUserMessage: restartCycle
}
