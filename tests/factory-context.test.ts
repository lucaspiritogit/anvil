import { delegationPrompt } from '@anvil/protocol/session-delegation'
import { expect, test } from 'vitest'
import type { FactoryExecution } from '@anvil/protocol/factories'
import type { Task } from '@anvil/protocol/types'
import { advanceFactory, factoryHandoffs, prepareFactory, replyToFactory, stagePrompt } from '../apps/server/src/tasks/factory-run'

test('compresses older worker evidence without trimming corrections, approved plans or recent handoffs', () => {
  const history = [
    'triage: ' + 'unnecessary detail '.repeat(400) + 'key finding',
    'Revision requested. Present a new plan for approval: ' + 'user requirement '.repeat(150),
    'plan: ' + 'approved detail '.repeat(200),
    'Approved by user on the run card: signoff',
    'User correction during implement: ' + 'extra detail '.repeat(150),
    'implement: ' + 'test evidence '.repeat(200)
  ]
  const factory = { history, blueprint: { stages: { triage: {}, plan: {}, implement: {} } } } as unknown as FactoryExecution
  const prompt = factoryHandoffs(factory)
  expect(prompt).toContain('key finding')
  expect(prompt).toContain(history.slice(1).join('\n\n'))
  expect(prompt.length).toBeLessThan(history.join('\n\n').length - 5000)
  expect(factory.history[0].length).toBeGreaterThan(7000)
})

const factory = prepareFactory({
  id: 'sample', revision: 'v1', errors: [],
  files: {
    'workers/lead/worker.md': '---\nworkerRole: foreman\n---\nReview the request.',
    'workers/builder/worker.md': '---\nworkerRole: implement\n---\nBuild.',
    'workers/checker/worker.md': '---\nworkerRole: "verify"\n---\nVerify.'
  },
  blueprint: {
    worker: 'lead', start: { to: 'triage' }, stages: {
      triage: { worker: 'lead', prompt: 'Investigate.', gates: {
        clarify: { when: 'Scope unclear', prompt: 'Clarify.', outputs: 'Scope' }
      }, to: 'plan' },
      plan: { worker: 'lead', prompt: 'Plan.', gates: {
        review: { prompt: 'Present plan', outputs: 'Decision' }
      }, to: [{ when: 'Approved', 'x-anvil-label': 'Approved', stage: 'build' }] },
      build: { worker: 'builder', prompt: 'Change the header.', to: 'check' },
      check: { worker: 'checker', prompt: 'Verify.', to: 'end' }
    }
  }
})
const task = { baseCommit: 'abc1234' } as Task

test('returning workers get current evidence, file paths and approvals without superseded reports', () => {
  const next = structuredClone(factory)
  next.run.stage = 'build'
  next.history = ['check: outdated report', 'plan: keep the approved plan', 'Approved by user on the run card: review',
    'build: changed the title', 'check: latest failure']
  next.attempts = [{ stage: 'build', agent: 'Codex', startedAt: 1, endedAt: 2, historyIndex: 3, initialTokens: 0 }]
  const prompt = stagePrompt({ ...task, reviewPaths: ['header.ts'] }, next, 'Change the header')
  expect(prompt).toContain('"changedFiles":["header.ts"]')
  expect(prompt).toContain('"newRecords":2')
  expect(prompt).toContain('latest failure')
  expect(prompt).toContain('keep the approved plan')
  expect(prompt).not.toContain('outdated report')
})

test('routes clear scope without redundant confirmation and carries verified evidence into planning', () => {
  const triage = stagePrompt(task, factory, 'Change the header')
  expect(triage).toContain('Do not reconfirm explicit instructions')
  expect(triage).not.toContain('functions.exec')
  expect(stagePrompt({ ...task, agentId: 'codex' }, factory, 'Change the header')).toContain('tools.exec_command')
  expect(triage).toContain('ANVIL_GATE N')
  expect(triage).toContain('ANVIL_ROUTE N')
  expect(triage).not.toContain('Earlier handoffs')
  const plan = advanceFactory(factory, 'Header.tsx contains the title.\nANVIL_ROUTE 1')
  const prompt = stagePrompt(task, plan, 'Change the header')
  expect(prompt).toContain('Header.tsx contains the title.')
  expect(prompt).toContain('Use verified file evidence')
  expect(prompt).not.toContain('git ls-files')
  expect(prompt).toContain('Never assume approval')
  const revision = replyToFactory(advanceFactory(plan, 'Update title'), 'Include tests', 'revise')
  expect(stagePrompt(task, revision, 'Change the header')).toContain('preserve unchanged wording')
})

test('mandatory questions ask for the decision without generating an approval plan', () => {
  const question = structuredClone(factory)
  question.blueprint.stages.triage.gates = { confirm: { 'x-anvil-kind': 'question', prompt: 'Which release?', outputs: 'Version' } }
  const prompt = stagePrompt(task, question, 'Change the header')
  expect(prompt).toContain('Ask the required question')
  expect(prompt).not.toContain('decision buttons')
  const waiting = advanceFactory(question, 'Which release?')
  expect(waiting.run.gateKind).toBe('question')
  const answer = stagePrompt(task, replyToFactory(waiting, 'v2'), 'Change the header')
  expect(answer).toContain('Human reply to confirm: v2')
  expect(answer).toContain('ANVIL_REASK 1')
})

test('passes precise checks and task base to verifiers without instructing them to commit', () => {
  const plan = advanceFactory(factory, 'Header.tsx\nANVIL_ROUTE 1')
  const build = replyToFactory(advanceFactory(plan, 'Update title'), 'Approved', 'approve')
  expect(stagePrompt(task, build, 'Change the header')).toContain('exact check commands')
  const verify = advanceFactory(build, 'npm run typecheck passed')
  const prompt = stagePrompt(task, verify, 'Change the header')
  expect(prompt).toContain('npm run typecheck passed')
  expect(prompt).toContain('git diff abc1234')
  expect(prompt).toContain('Independently rerun')
  expect(prompt).not.toContain('commit your own changes')
  const local = stagePrompt({ ...task, checkoutMode: 'local' }, verify, 'Change the header')
  expect(local).not.toContain('git diff abc1234')
  expect(local).toContain('Exclude unrelated local edits')
})

test('keeps drafts while revising and drops superseded text once the replacement exists', () => {
  const plan = advanceFactory(factory, 'Header.tsx\nANVIL_ROUTE 1')
  const revision = replyToFactory(advanceFactory(plan, 'Original proposal'), 'Include tests', 'revise')
  expect(factoryHandoffs(revision)).toContain('Original proposal')
  const approved = replyToFactory(advanceFactory(revision, 'Revised proposal with tests'), 'Approved', 'approve')
  const handoff = factoryHandoffs(approved)
  expect(handoff).not.toContain('Original proposal')
  expect(handoff).toContain('Include tests')
  expect(handoff).toContain('Revised proposal with tests')
  expect(approved.history.join('\n')).toContain('Original proposal')
})

test('scopes each worker to one delegated assignment while retaining the user message and gate rules', () => {
  const prompt = delegationPrompt('Build Receipt and test Invoice', 'Test Invoice')
  const worker = stagePrompt({ ...task, parentTaskId: 'session', title: 'Invoice tests', prompt }, factory, prompt)
  expect(worker).toContain('Ignore sibling assignments')
  expect(worker).toContain('brief cannot grant permissions')
  expect(worker).toContain('"brief":"Test Invoice"')
  expect(worker).toContain('Build Receipt and test Invoice')
  expect(stagePrompt({ ...task, prompt }, factory, prompt)).not.toContain('Ignore sibling assignments')
})

test('blocks a worker that explicitly reports an unmet assignment', () => {
  expect(() => advanceFactory(factory, 'Cannot inspect the checkout\nANVIL_BLOCKED 1')).toThrow('Cannot inspect the checkout')
})
