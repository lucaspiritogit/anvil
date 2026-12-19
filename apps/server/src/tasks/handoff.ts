import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import type { ConversationOrigin, Task } from '@anvil/protocol/types'
import { formatMemory } from '@anvil/protocol/session-memory'
import { clipMiddle, contextCharacters } from '../context/budget'
import type { Store } from '../store'
import { handoffPrompt, sessionExchanges } from './session-context'

export function buildHandoff(store: Store, task: Task, sequence?: number, checkpointId?: string, side = false) {
  const events = checkpointId ? store.checkpointConversation(task.id, checkpointId, 300)
    : store.readConversation(task.id, 300, sequence)
  if (sequence !== undefined && !checkpointId && events.at(-1)?.sequence !== sequence) throw Error('This message is no longer available.')
  const historical = sequence !== undefined || Boolean(checkpointId)
  const notes = checkpointId ? store.checkpointNotes(task.id, checkpointId) : historical ? undefined : task.sessionNotes
  const handoff = task.origin ? store.getConversationState(task.id).handoff : undefined
  const execution = store.getTaskExecution(task.id)
  const factory = historical ? undefined : execution?.factory
  const history = sessionExchanges(task, events, events.length < 300)
  const limit = side ? contextCharacters.sideChat : contextCharacters.handoff
  const fit = (text: string, size: number) => {
    let value = clipMiddle(text, size)
    while (JSON.stringify(value).length > size + 2) value = clipMiddle(value, Math.floor(value.length * 0.75))
    return value
  }
  const context = {
    objective: fit(task.prompt, side ? 900 : 2000),
    memory: fit(formatMemory(notes), side ? 700 : 1800),
    inherited: handoff ? fit([handoff.objective, handoff.memory,
      handoff.inherited, handoff.recentTurns.at(-1)?.reply].filter(Boolean).join('\n'), 1100) : undefined,
    branch: task.branchName && fit(task.branchName, 200),
    changedFiles: historical ? undefined : task.reviewPaths?.slice(0, side ? 5 : 20).map(path => fit(path, 120)),
    stage: factory && fit(factory.run.stage, 120),
    pending: factory?.run.waitingFor && fit(factory.run.waitingFor, side ? 400 : 1000),
    workerReports: factory?.history.slice(side ? -1 : -3).map(entry => fit(entry, side ? 500 : 1000)),
    blocker: historical ? undefined : fit(task.error || task.deliveryError || '', 500),
    recentTurns: [] as { source: string; message: string; reply: string }[]
  }
  const serialize = () => handoffPrompt(context)
  for (const exchange of history.reverse()) {
    const size = limit - serialize().length - 100
    if (size < 180) break
    const message = exchange.text === task.prompt ? '' : fit(exchange.text, Math.min(1400, Math.floor(size / 2)))
    const reply = fit(exchange.replies.join('\n'), Math.min(2400, size - JSON.stringify(message).length))
    if (!message && !reply) continue
    context.recentTurns.unshift({ source: exchange.fromAnvil ? 'Anvil' : 'user', message, reply })
    if (serialize().length > limit) {
      context.recentTurns.shift()
      break
    }
  }
  return context
}

export function resolveBranch(store: Store, workspaceId: string, input: IpcRequests['tasks:start']) {
  const branch = input.branchOf
  if (!branch) return
  const task = store.getTask(branch.taskId)
  if (!task || task.workspaceId !== workspaceId || task.projectId !== input.projectId) throw Error('Source conversation not found in this project.')
  if (branch.sequence !== undefined && branch.checkpointId) throw Error('Select a message or a checkpoint.')
  if (input.parentTaskId || input.crew || input.factoryId || input.startBase || input.dependsOn?.length) throw Error('A branch must start independently.')
  const origin: ConversationOrigin = { ...branch, title: task.title }
  const checkpoint = branch.checkpointId ? store.listCheckpoints(task.id).find(item => item.id === branch.checkpointId) : undefined
  if (branch.checkpointId && !checkpoint) throw Error('Checkpoint not found.')
  if (branch.kind === 'implementation') {
    if (!task.projectId || input.kind === 'session' || input.checkoutMode !== 'worktree' || !input.prompt.trim()) throw Error('An implementation requires a project, a worktree and instructions.')
    if (branch.sequence !== undefined) throw Error('Choose a checkpoint for a historical implementation.')
    if (checkpoint && !checkpoint.commit) throw Error('This checkpoint has no file snapshot.')
    const commit = checkpoint ? task.baseCommit : task.headCommit
    if (checkpoint && !commit) throw Error('The checkpoint has no project base.')
    if (commit) origin.base = { commit, branch: task.baseBranch ?? task.branchName ?? commit,
      ...(checkpoint?.commit ? { snapshot: checkpoint.commit } : {}) }
  } else {
    if (input.kind !== 'session' || !input.runTitle?.trim() || input.prompt.trim() || input.attachments?.length || input.images?.length || input.fileReferences?.length) throw Error('Open a named conversation before sending a message.')
    if (branch.kind === 'side' && !agentCapabilities(input.agentId).readOnlyChat) throw Error('Choose a provider that supports read-only side chats.')
  }
  return { origin, handoff: buildHandoff(store, task, branch.sequence, branch.checkpointId, branch.kind === 'side') }
}
