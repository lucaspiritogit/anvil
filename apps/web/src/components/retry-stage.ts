import type { Task } from '@anvil/protocol/types'
import { canRetryStage } from '@anvil/protocol/factories'

export { canRetryStage }

export async function retryStage(task: Task): Promise<void> {
  if (!canRetryStage(task) || !task.factoryRun) throw Error('This stage cannot be retried.')
  await window.anvil.tasks.steer({
    taskId: task.id,
    retryStage: { stage: task.factoryRun.stage, endedAt: task.endedAt },
    message: 'Retry the failed stage. Inspect partial progress before continuing. Preserve prior decisions and respect all approval gates.'
  })
}
