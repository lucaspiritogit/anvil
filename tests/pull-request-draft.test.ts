import { testWorkspace } from './workspace-fixture'
import { expect, test } from 'vitest'
import { onTestCleanup } from './test-cleanup'
import { existsSync } from 'node:fs'
import { AgentProcessManager } from '../apps/server/src/agents/process-manager'
import type { AgentExecutor, TaskInput } from '../apps/server/src/agents/agent-executor'
import { draftPullRequestField } from '../apps/server/src/agents/pull-request-draft'
import type { Task, TaskDiff } from '@anvil/protocol/types'

test('drafts isolated read-only PR fields with validation, cleanup', async () => {
  const inputs: TaskInput[] = []
  let output = 'Improve task review'
  let fail = false
  let closed = 0
  const executor: AgentExecutor = {
    async execute(input) {
      inputs.push(input)
      expect(input.readOnly).toBe(true)
      expect(input.resumeSessionId).toBe(undefined)
      expect(input.cwd).not.toBe(process.cwd())
      expect(existsSync(input.cwd)).toBeTruthy()
      expect(input.reasoningEffort).toBe('high')
      return { taskId: input.taskId, status: fail ? 'failed' : 'succeeded', error: fail ? 'Draft failed' : undefined, output, changedFiles: [] }
    },
    async close() { closed += 1 }
  }
  const manager = new AgentProcessManager(executor)
  onTestCleanup(() => manager.close())
  let lifecycleEvents = 0
  for (const name of ['event', 'exit', 'session', 'usage']) manager.on(name, () => { lifecycleEvents += 1 })
  const task = { workspaceId: 'default', id: 'task', agentId: 'codex', model: 'chosen-model', sessionId: 'original-session', prompt: 'Improve task review' } as Task
  const diff: TaskDiff = { patch: '+changed line', commits: [{ sha: 'commit', subject: 'Improve review' }] }
  try {
    expect(await draftPullRequestField(manager, testWorkspace(), task, diff, 'title', 'Old title', 'Existing description', 'high')).toBe(output)
    expect(inputs[0].model).toBe('chosen-model')
    expect(existsSync(inputs[0].cwd), 'Remove temporary drafting directories').toBe(false)
    output = '## Changes\nImprove the review layout.'
    expect(await draftPullRequestField(manager, testWorkspace(), { ...task, agentId: 'claude' }, diff, 'description', 'Edited title', '', 'high')).toBe(output)
    expect(inputs[0].taskId).not.toBe(inputs[1].taskId)
    expect(lifecycleEvents, 'PR metadata must not restart or finalize the task').toBe(0)
    output = 'Invalid\nmultiline title'
    await expect(draftPullRequestField(manager, testWorkspace(), task, diff, 'title', '', '', 'high')).rejects.toThrow(/invalid PR draft/)
    output = ' '
    await expect(draftPullRequestField(manager, testWorkspace(), task, diff, 'title', '', '', 'high')).rejects.toThrow(/empty draft/)
    fail = true
    await expect(draftPullRequestField(manager, testWorkspace(), task, diff, 'description', '', '', 'high')).rejects.toThrow(/Draft failed/)
    expect(inputs.every((input) => !existsSync(input.cwd)), 'Cleanup also runs after failures').toBeTruthy()
    expect(manager.isRunning(task.id)).toBe(false)
    await manager.close()
    expect(closed).toBeTruthy()
    await expect(draftPullRequestField(manager, testWorkspace(), task, diff, 'description', '', '', 'high')).rejects.toThrow(/shutting down/)
  } finally {
    await manager.close()
  }
})
