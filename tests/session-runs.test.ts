import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { delegationPrompt, parseDelegationPrompt } from '@anvil/protocol/session-delegation'
import { RunSummary } from '../apps/web/src/components/RunSummary'
import { expect, test } from 'vitest'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { buildRows, foldStream } from '../apps/web/src/components/output-steps'
import { sessionReplyMarks } from '../apps/web/src/components/session-conversation'
import { activeSessionRuns, currentSessionRuns, factoryGateReply, factorySelectionLabel, liveRunTarget, sameRunTarget, sessionRequests, sessionRunPositions, sessionRunState, workerActivity, workerProgress } from '../apps/web/src/components/session-runs'

const run = (startedAt: number, patch: Partial<Task> = {}): Task => ({
  id: String(startedAt), parentTaskId: 'session', workspaceId: 'ws', title: 'Build', prompt: 'Do work',
  agentId: 'codex', agentLabel: 'Codex', cwd: '/tmp', status: 'running', deliveryStatus: 'working',
  startedAt, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
  filesChanged: 0, additions: 0, deletions: 0, ...patch
})

const message = (ts: number, category: TaskEvent['category'] = 'message'): TaskEvent => ({
  id: String(ts), taskId: 'session', ts, stream: 'stdout', kind: 'output', category, text: 'Planning'
})

const history = { hasOlder: false, hasNewer: false }
const items = foldStream(buildRows([message(10), message(20)]), { mode: 'all', open: new Set() })

test('places direct children chronologically after their preceding message or initial prompt', () => {
  const tasks = [run(21), run(16), run(11, { parentTaskId: 'other' }), run(15), run(5)]
  const positions = sessionRunPositions('session', tasks, items, history)
  expect([...positions]).toEqual([[0, [run(5)]], [1, [run(15), run(16)]], [2, [run(21)]]])
  expect([...sessionRunPositions('session', [run(1)], [], history)]).toEqual([[0, [run(1)]]])
})

test('hides runs outside partial history and preserves runs inside closed folds', () => {
  const folded = foldStream(buildRows([message(10, 'thinking'), message(20, 'thinking')]), { mode: 'focus', open: new Set() })
  expect(folded[0].type).toBe('fold')
  const positions = sessionRunPositions('session', [run(5), run(15), run(21)], folded, { hasOlder: true, hasNewer: true })
  expect([...positions]).toEqual([[1, [run(15)]]])
})

test('surfaces gate questions and only offers changes when a diff is available', () => {
  const factoryRun = { id: 'factory', revision: 'v1', name: 'Factory', stage: 'plan', waitingFor: 'Approve?' }
  expect(sessionRunState(run(1, { factoryRun, status: 'pending' }))).toMatchObject({ label: 'Needs input', question: 'Approve?', hasDiff: false })
  expect(sessionRunState(run(1, { factoryRun, status: 'cancelled' }))).toMatchObject({ label: 'Cancelled', question: undefined })
  expect(sessionRunState(run(1, { baseCommit: 'base', headCommit: 'head', filesChanged: 1 })).hasDiff).toBe(true)
  expect(sessionRunState(run(1, { status: 'succeeded', deliveryStatus: 'reviewable' }))).toMatchObject({ label: 'Ready for review', hasDiff: true })
  expect(sessionRunState(run(1, { status: 'succeeded', deliveryStatus: 'approved' }))).toMatchObject({ label: 'Shipped', hasDiff: true })
})

const gate = run(1, {
  endedAt: 10, status: 'pending',
  factoryRun: { id: 'sample', revision: 'v1', name: 'Sample', stage: 'plan', waitingFor: 'Approve?', gateKind: 'approval' }
})

test('pins direct runs that need attention before other work, regardless of the visible history', () => {
  const review = run(2, { status: 'succeeded', deliveryStatus: 'reviewable' })
  const tasks = [run(5), run(6, { status: 'pending' }), gate, review, run(7, { parentTaskId: 'other' }),
    run(8, { status: 'cancelled' }), run(9, { status: 'succeeded', deliveryStatus: 'approved' }), { ...gate, settledAt: 12 }]
  expect(activeSessionRuns('session', tasks)).toEqual([gate, review, tasks[1], tasks[0]])
})

test('current runs keep finalizing work and leave out runs that finished', () => {
  const finalizing = run(3, { status: 'succeeded', deliveryStatus: 'finalizing' })
  const budget = run(4, { status: 'pending', error: 'Budget paused · Daily limit' })
  const tasks = [finalizing, run(5), budget, run(6, { status: 'succeeded', deliveryStatus: 'reviewable' }),
    run(7, { status: 'succeeded', deliveryStatus: 'no_changes' }), run(8, { status: 'failed' })]
  expect(currentSessionRuns('session', tasks)).toEqual([budget, tasks[1], finalizing])
})

test('lists what needs the user, questions first and oldest first, without snoozed or closed work', () => {
  const question = { ...gate, id: 'question', endedAt: 30, factoryRun: { ...gate.factoryRun!, gateKind: 'question' as const } }
  const failed = run(2, { status: 'failed', endedAt: 5, error: 'Tests failed' })
  const stalled = run(3, { status: 'pending', endedAt: 6, error: 'Agent exited', factoryRun: { ...gate.factoryRun!, waitingFor: undefined } })
  const budget = run(4, { status: 'pending', error: 'Budget paused · Daily limit' })
  const tasks = [budget, stalled, failed, gate, question, run(5), run(6, { status: 'pending' }), run(7, { status: 'succeeded', deliveryStatus: 'reviewable' }),
    { ...failed, id: 'other', parentTaskId: 'other' }, { ...failed, id: 'settled', settledAt: 9 }, { ...gate, id: 'cancelled', status: 'cancelled' as const },
    { ...failed, id: 'snoozed', triage: { snoozedUntil: 200 } }]
  const kinds = (now: number) => sessionRequests(run(0, { id: 'session', kind: 'session', parentTaskId: undefined }), tasks, now).map(({ task, kind }) => [task.id, kind])
  expect(kinds(100)).toEqual([['question', 'question'], ['1', 'approval'], ['2', 'failed'], ['3', 'failed'], ['4', 'held'], ['7', 'ship']])
  expect(kinds(300)).toContainEqual(['snoozed', 'failed'])
})

test('requires explicit decisions and binds each answer to the current gate', () => {
  expect(sessionRunState(gate).label).toBe('Approval required')
  expect(factoryGateReply(gate, 'Approve')).toBeUndefined()
  expect(factoryGateReply(gate, '', 'approve')).toEqual({ message: 'Approve', settings: { gateOpenedAt: 10, gateDecision: 'approve' } })
  expect(factoryGateReply(gate, '  ', 'revise')).toBeUndefined()
  expect(factoryGateReply(gate, ' Trim scope ', 'revise')).toEqual({ message: 'Trim scope', settings: { gateOpenedAt: 10, gateDecision: 'revise' } })
  expect(factoryGateReply(gate, '', 'stop')).toEqual({ message: 'Stop', settings: { gateOpenedAt: 10, gateDecision: 'stop' } })
  expect(factoryGateReply({ ...gate, status: 'cancelled' }, '', 'approve')).toBeUndefined()
  expect(factoryGateReply({ ...gate, endedAt: undefined }, '', 'approve')).toBeUndefined()
  const question = { ...gate, factoryRun: { ...gate.factoryRun!, gateKind: 'question' as const } }
  expect(factoryGateReply(question, 'Sure', 'approve')).toBeUndefined()
  expect(factoryGateReply(question, '  ')).toBeUndefined()
  expect(factoryGateReply(question, ' First option ')).toEqual({ message: 'First option', settings: { gateOpenedAt: 10 } })
})

test('steering targets only the current live factory worker', () => {
  const factoryRun = { id: 'factory', revision: 'v1', name: 'Factory', stage: 'implement' }
  const worker = run(1, { sessionId: 'worker', factoryRun })
  expect(liveRunTarget(worker)).toEqual({ parentTaskId: 'session', stage: 'implement', sessionId: 'worker' })
  expect(liveRunTarget({ ...worker, sessionId: undefined })).toBeUndefined()
  expect(liveRunTarget({ ...worker, factoryRun: undefined })).toBeUndefined()
  expect(liveRunTarget({ ...worker, parentTaskId: undefined })).toBeUndefined()
  expect(liveRunTarget({ ...worker, status: 'succeeded' })).toBeUndefined()
  expect(liveRunTarget({ ...worker, factoryRun: { ...factoryRun, stage: 'end' } })).toBeUndefined()
  expect(liveRunTarget({ ...worker, factoryRun: { ...factoryRun, waitingFor: 'Confirm?' } })).toBeUndefined()
})

test('a steering draft cannot follow a replacement worker even if the stage name is unchanged', () => {
  const target = { parentTaskId: 'session', stage: 'implement', sessionId: 'current' }
  expect(sameRunTarget(target, { ...target })).toBe(true)
  expect(sameRunTarget(target, undefined)).toBe(false)
  expect(sameRunTarget(target, { ...target, stage: 'verify' })).toBe(false)
  expect(sameRunTarget(target, { ...target, sessionId: 'replacement' })).toBe(false)
  expect(sameRunTarget(target, { ...target, parentTaskId: 'other' })).toBe(false)
})

test('worker status measures silence from observed activity and ignores noise', () => {
  const task = run(0, { sessionId: 'active' })
  const initial = { observedAt: 60_000 }
  expect(workerProgress(run(0), initial, 60_000).progress).toBe('Starting worker')
  expect(workerProgress(task, initial, 60_000).progress).toBe('Waiting for output')
  const thinking = workerActivity(initial, message(60_100, 'thinking'), 60_100)
  expect(workerProgress(task, thinking, 60_200).progress).toBe('Thinking')
  expect(workerActivity(thinking, message(90_100, 'system'), 90_100)).toBe(thinking)
  expect(workerProgress(task, thinking, 90_100).progress).toBe('No new output for 30s')
  const tool = workerActivity(thinking, message(100_000, 'tool_use'), 100_000)
  expect(workerProgress(task, tool, 100_000).progress).toBe('Using a tool')
  expect(workerProgress({ ...task, deliveryStatus: 'finalizing' }, tool, 200_000).progress).toBe('Finishing up')
})

test('a delivered correction is distinct from worker activity and subsequent text never proves acceptance', () => {
  const task = run(0, { sessionId: 'active' })
  const previous = workerActivity({ observedAt: 0 }, message(10), 10)
  const sent = workerActivity(previous, { ...message(20), kind: 'delivery', text: 'You (steered):\nCheck this.' }, 20)
  const tool = workerActivity(sent, message(30, 'tool_result'), 30)
  expect(workerProgress(task, tool, 40).receipt).toBe('Correction sent · awaiting worker response')
  const reply = workerActivity(tool, message(50), 50)
  expect(workerProgress(task, reply, 60).receipt).toBe('Correction sent · new worker output available')
  const failed = workerActivity(sent, { ...message(70, 'error'), stream: 'system', text: 'Steering message failed: connection closed' }, 70)
  expect(workerProgress(task, failed, 80).receipt).toContain('Correction failed')
})

test('run cards identify the factory and distinguish auto, manual, default and historical selections', () => {
  const factory = { id: 'build', name: 'Build', stage: 'plan', revision: '1' }
  expect(factorySelectionLabel(factory)).toBe('Build')
  expect(factorySelectionLabel({ ...factory, routingSource: 'auto' })).toBe('Auto chose Build')
  expect(factorySelectionLabel({ ...factory, routingSource: 'manual' })).toBe('You chose Build')
  expect(factorySelectionLabel({ ...factory, routingSource: 'default' })).toBe('Workspace default · Build')
})

test('task output displays the request, agent suggestion, routing and live worker details', () => {
  const prompt = delegationPrompt('Build the app', 'Start with a plan.\nCheck the tests.')
  const task = run(1, {
    prompt, model: 'small-model',
    factoryRun: { id: 'feature', name: 'Features', stage: 'plan', worker: 'designer', revision: 'v1', routingSource: 'auto', routingReason: 'This needs a plan.' }
  })
  const html = renderToStaticMarkup(createElement(RunSummary, { task, event: { ...message(2), category: 'thinking' } }))
  for (const text of ['Build the app', 'Session brief', 'Start with a plan.\nCheck the tests.', 'Auto chose Features', 'This needs a plan.', 'plan', 'designer', 'Thinking']) {
    expect(html).toContain(text)
  }
  expect(html).not.toContain('following JSON')
  expect(html).not.toContain('{&quot;suggestion')
})

test('subtask output preserves direct, duplicated, nested, and malformed requests verbatim', () => {
  const prompt = delegationPrompt('Build this', 'Session suggestion')
  for (const text of ['Direct request', delegationPrompt('Same', 'Same'), prompt + ' more', prompt.slice(0, -1)]) {
    expect(parseDelegationPrompt(text)).toEqual({ message: text })
  }
  expect(parseDelegationPrompt(delegationPrompt(prompt, 'Next suggestion'))).toEqual({ message: prompt, brief: 'Next suggestion' })
})

test('marks each reply with the tasks it reported on and the questions it asked', () => {
  const session = run(0, { id: 'session', kind: 'session', parentTaskId: undefined, sessionQuestions: [{ id: 'q', title: 'Which?', askedAt: 45 }] })
  const delivery = (ts: number, text: string): TaskEvent => ({ id: String(ts), taskId: 'session', ts, stream: 'system', kind: 'delivery', category: 'system', text })
  const update = 'Anvil (task update):\nTask "Build" (task 1) ended. Its report:\nDone\n\nTask "Other" (task 99) ended. Its report:\nDone'
  const events = [message(10), delivery(20, update), message(30), message(35), delivery(40, 'You:\nNext'), message(50)]
  const all = { hasOlder: false, hasNewer: false }
  expect([...sessionReplyMarks(events, session, [run(1)], all)]).toEqual([
    ['35', { questionIds: [], taskIds: ['1'] }], ['50', { questionIds: ['q'], taskIds: [] }]
  ])
  expect([...sessionReplyMarks(events.slice(0, 2), session, [run(1)], { hasOlder: false, hasNewer: true })]).toEqual([])
})
