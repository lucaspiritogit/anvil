import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { AGENT_RUN_RESTART_LIMIT, type AgentRun } from '@anvil/protocol/agent-runs'
import { hasIssuePlan } from '@anvil/protocol/task-checkout'
import { isSessionTask } from '@anvil/protocol/task-sessions'
import type { Task } from '@anvil/protocol/types'
import { getAgent } from '../agents/registry'
import { taskRecoveryPrompt } from '../agents/task-prompts'
import type { CrewEngine } from '../orchestration/engine'
import { restartableRun, type AgentRunJournal } from './agent-runs'
import type { RecordSystemEvent, TaskContext } from './context'
import { withTaskOperation } from './operations'
import { resumeTaskTurn } from './resume'
import { sessionTurn } from './session-context'
import type { TaskExecution } from './task-execution'

export interface DurableResumeDependencies extends TaskContext {
  journal: AgentRunJournal
  crews: Pick<CrewEngine, 'isCrewTask' | 'resumeInterrupted'>
  recordSystemEvent: RecordSystemEvent
  execution: Pick<TaskExecution, 'resumeTask' | 'acceptTaskResume' | 'rollbackTaskResume'>
}

function restartPrompt(restart: number): string {
  return [
    `Anvil restarted while your last turn was running (automatic resume ${restart}/${AGENT_RUN_RESTART_LIMIT}).`,
    'Tool calls from that turn may have been cut off. Inspect the working tree and any partial changes before you continue, and do not repeat steps that already took effect.'
  ].join('\n')
}

export function createDurableResume(deps: DurableResumeDependencies): { resumeInterrupted(workspaceIds: string[]): Promise<void> } {
  const { store, journal, crews, recordSystemEvent, execution } = deps

  const decline = (task: Task, runs: AgentRun[], reason: string, outcome: 'restart_limit' | 'not_resumable'): void => {
    for (const run of runs) journal.settleInterrupted(run, outcome, reason)
    recordSystemEvent(task.id, `Not resumed after the app restart: ${reason}`, 'delivery', 'error')
  }

  const blocker = (task: Task, runs: AgentRun[]): { reason: string; outcome: 'restart_limit' | 'not_resumable' } | undefined => {
    const restarts = Math.max(...runs.map((run) => run.restarts))
    if (restarts >= AGENT_RUN_RESTART_LIMIT) {
      return { outcome: 'restart_limit', reason: `it was already resumed ${restarts} times in a row. Send a follow-up to continue.` }
    }
    if (task.settledAt !== undefined) return { outcome: 'not_resumable', reason: 'the task is archived.' }
    if (task.status === 'cancelled') return { outcome: 'not_resumable', reason: 'you stopped it.' }
    if (task.status === 'running') return { outcome: 'not_resumable', reason: 'it is already running.' }
    const agent = getAgent(task.agentId)
    if (!agent) return { outcome: 'not_resumable', reason: `the agent ${task.agentId} is unavailable.` }
    return undefined
  }

  const resumeTask = async (task: Task, run: AgentRun): Promise<void> => {
    const agent = getAgent(task.agentId)!
    if (!task.sessionId) throw new Error('the agent never saved a session to resume.')
    if (!agentCapabilities(agent).resume) throw new Error(`${agent.label} cannot resume its saved session.`)
    const restart = run.restarts + 1
    await withTaskOperation(store, task.id, 'steer', (check) => resumeTaskTurn(deps, {
      recordSystemEvent,
      check,
      validate: (current) => {
        if (current.status === 'running' || current.settledAt !== undefined) throw new Error('The task changed before it could resume')
      },
      resumeExecution: execution.resumeTask,
      acceptExecution: execution.acceptTaskResume,
      rollbackExecution: execution.rollbackTaskResume,
      gitInstructions: true,
      prompt: (current, state) => {
        if (!state) throw new Error('The task has no saved execution state')
        if (hasIssuePlan(state) && state.phase === 'complete') throw new Error('The task plan is already complete')
        return `${restartPrompt(restart)}\n\n${taskRecoveryPrompt(current, state)}`
      },
      session: (current, prompt) => isSessionTask(current) ? sessionTurn(store, current, prompt, false) : undefined
    }))
    recordSystemEvent(task.id, `Resumed the saved agent session after the app restart (${restart}/${AGENT_RUN_RESTART_LIMIT}).`)
  }

  const resumeCrew = (task: Task, runs: AgentRun[]): void => {
    const restart = Math.max(...runs.map((run) => run.restarts)) + 1
    crews.resumeInterrupted(task.id, runs.map((run) => run.workerId!), restartPrompt(restart))
    recordSystemEvent(task.id, `Resumed ${runs.length} crew session${runs.length === 1 ? '' : 's'} after the app restart (${restart}/${AGENT_RUN_RESTART_LIMIT}).`)
  }

  const resumeOne = async (task: Task): Promise<void> => {
    const crew = crews.isCrewTask(task.id)
    const runs = crew
      ? [...new Set(journal.list(task.id).filter((run) => run.workerId).map((run) => run.workerId!))]
        .map((workerId) => journal.latest(task.id, workerId)).filter(restartableRun)
      : [journal.latest(task.id)].filter(restartableRun)
    if (!runs.length) return
    const blocked = blocker(task, runs)
    if (blocked) {
      decline(task, runs, blocked.reason, blocked.outcome)
      return
    }
    try {
      if (crew) resumeCrew(task, runs)
      else await resumeTask(task, runs[0])
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      decline(task, runs, message.endsWith('.') ? message : `${message}.`, 'not_resumable')
    }
  }

  return {
    async resumeInterrupted(workspaceIds) {
      for (const workspaceId of workspaceIds) {
        for (const task of store.getTasks(workspaceId)) {
          try {
            await resumeOne(task)
          } catch (error) {
            console.warn('Could not resume an interrupted task:', error)
          }
        }
      }
    }
  }
}
