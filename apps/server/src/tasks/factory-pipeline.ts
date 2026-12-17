import type { FactoryExecution, FactoryPipeline, FactoryAttempt } from '@anvil/protocol/factories'
import type { TurnStartInfo, ExitInfo, TurnFailedInfo } from '../agents/process-manager'
import type { TaskContext } from './context'

export function factoryPipeline(factory: FactoryExecution): FactoryPipeline {
  const { blueprint, assignments, attempts = [], history } = factory
  const ids = Object.keys(blueprint.stages)
  if (typeof blueprint.start.to !== 'string') ids.unshift('start')
  return {
    workers: factory.workers,
    sharedContext: factory.sharedContext,
    attempts,
    history,
    stages: ids.map(id => {
      const stage = blueprint.stages[id]
      return {
        id, label: stage?.displayName || id, worker: stage?.worker ?? blueprint.worker,
        agent: assignments?.[id]?.agentLabel, model: assignments?.[id]?.model,
        prompt: typeof stage?.prompt === 'string' ? stage.prompt : 'Choose the initial route without making changes.',
        inputs: stage?.inputs, outputs: stage?.outputs
      }
    })
  }
}

export function trackFactoryAttempts(
  store: TaskContext['store'], agents: TaskContext['agentProcesses'], send: TaskContext['send']
) {
  function record(taskId: string, start: boolean, failed = false) {
    const task = store.getTask(taskId)
    if (!task?.factoryRun || task.factoryRun.stage === 'end') return
    const state = store.getTaskExecution(taskId)
    const factory = state?.factory
    if (!state || !factory) return
    const attempts = [...(factory.attempts ?? [])]
    const last = attempts.at(-1)
    const now = Date.now()
    if (last && !last.endedAt) {
      attempts[attempts.length - 1] = {
        ...last, endedAt: start ? Math.min(task.endedAt ?? now, now) : now,
        failed: failed || start, tokens: Math.max(0, task.totalTokens - last.initialTokens)
      }
    } else if (!start) return
    if (start) {
      attempts.push({
        stage: factory.run.stage, startedAt: now, historyIndex: factory.history.length,
        agent: task.agentLabel, model: task.model, initialTokens: task.totalTokens
      } satisfies FactoryAttempt)
    }
    store.saveTaskExecution({ ...state, factory: { ...factory, attempts } })
    if (start) send('task:updated', store.getTask(taskId))
  }
  agents.on('turn-start', ({ taskId, workerId }: TurnStartInfo) => {
    if (!workerId) record(taskId, true)
  })
  agents.on('turn-start-failed', ({ taskId, workerId }: TurnFailedInfo) => {
    if (!workerId) record(taskId, false, true)
  })
  agents.on('exit', (info: ExitInfo) => record(info.taskId, false, info.code !== 0 || info.cancelled))
}
