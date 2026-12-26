import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { factoryMessage, leftOutOfPlan, type FactoryExecution, type FactoryFiles } from '@anvil/protocol/factories'
import type { Task } from '@anvil/protocol/types'
import { inspectFactory } from '../apps/server/src/factory-inspection'
import { advanceFactory, factoryReadOnly, prepareFactory, replyToFactory, stagePrompt } from '../apps/server/src/tasks/factory-run'
import { formatTaskReport } from '../apps/server/src/tasks/task-report'

const root = join(__dirname, '../apps/server/src/ofs/examples/factory')
const files: FactoryFiles = Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name))
  .map(path => [path.slice(root.length + 1).replaceAll('\\', '/'), readFileSync(path, 'utf8')]))
const inspect = (yaml = files['factory.yaml']) => inspectFactory({ ...files, 'factory.yaml': yaml })
const task = { baseCommit: 'abc1234' } as Task

function planning(blueprint = inspect().blueprint!): FactoryExecution {
  return advanceFactory(prepareFactory({ id: 'factory', revision: '1', files, errors: [], blueprint }), 'Shared change.\nANVIL_ROUTE 1')
}
const line = (included: string[], omitted: string[] = []) => '\nANVIL_SLICES ' + JSON.stringify({ included, omitted })
const approved = (included: string[], omitted?: string[]) =>
  replyToFactory(advanceFactory(planning(), 'The plan.' + line(included, omitted)), 'Approved', 'approve')
const build = (factory: FactoryExecution) => advanceFactory(factory, 'Built.')
const verify = (factory: FactoryExecution, route: number) => advanceFactory(build(factory), 'Checked.\nANVIL_ROUTE ' + route)
const statuses = (factory: FactoryExecution) => factory.run.slices?.map(slice => slice.title + ':' + slice.status)

test('continues with each approved slice and ends after the last one', () => {
  let run = approved(['Schema', 'API', 'Page'])
  expect(run.run.stage).toBe('implement')
  expect(stagePrompt(task, run, 'Build the app')).toContain('Work only on the current slice: "Schema"')
  expect(stagePrompt(task, build(run), 'Build the app')).toContain('concrete defect. → implement')
  run = verify(run, 1)
  expect(run.run.stage).toBe('implement')
  expect(statuses(run)).toEqual(['Schema:done', 'API:approved', 'Page:approved'])
  expect(stagePrompt(task, run, 'Build the app')).toContain('Work only on the current slice: "API"')
  run = verify(run, 1)
  expect(stagePrompt(task, build(run), 'Build the app')).toContain('concrete defect. → end')
  run = verify(run, 1)
  expect(run.run.stage).toBe('end')
  expect(statuses(run)).toEqual(['Schema:done', 'API:done', 'Page:done'])
})

test('never builds a slice the user did not approve', () => {
  const run = verify(approved(['Schema'], ['API', 'Page']), 1)
  expect(run.run.stage).toBe('end')
  expect(statuses(run)).toEqual(['Schema:done', 'API:omitted', 'Page:omitted'])
  const report = formatTaskReport({ ...task, id: '1', title: 'App', factoryRun: run.run } as Task, 'Checked.', [])
  expect(report).toContain('Slices: 1/3 built')
  expect(report).toContain('not built: API, Page')
})

test('returns defects to implement for the same slice, pauses after three fixes and continues on a user reply', () => {
  let run = approved(['Schema', 'API'])
  for (let fix = 1; fix <= 3; fix += 1) {
    run = verify(run, 2)
    expect(run.run).toMatchObject({ stage: 'implement', sliceFixes: fix })
    expect(statuses(run)).toEqual(['Schema:approved', 'API:approved'])
  }
  expect(() => verify(run, 2)).toThrow(/paused after 3 defect fixes.*Unfinished slices: Schema, API\./)
  expect(verify(run, 1).run.sliceFixes).toBeUndefined()
  const resumed = replyToFactory(build(run), 'Keep fixing')
  expect(advanceFactory(resumed, 'Still broken.\nANVIL_ROUTE 2').run).toMatchObject({ stage: 'implement', sliceFixes: 1 })
})

test('leaves read-only escalated verification when work returns to implement', () => {
  const run = build(approved(['Schema', 'API']))
  run.run.escalatedStage = 'verify'
  expect(factoryReadOnly(run)).toBe(true)
  for (const route of [1, 2, 3]) {
    expect(advanceFactory(run, 'Checked.\nANVIL_ROUTE ' + route).run.escalatedStage).toBeUndefined()
  }
})

test('pauses after 64 stages without a finished slice and continues on a reply', () => {
  const run = build(approved(['Schema', 'API']))
  run.steps = 63
  expect(() => advanceFactory(run, 'Checked.\nANVIL_ROUTE 2')).toThrow(/paused after 64 stages without finishing a slice.*reply to continue.*Unfinished slices: Schema, API\./)
  expect(advanceFactory(run, 'Checked.\nANVIL_ROUTE 1')).toMatchObject({ steps: 0, run: { stage: 'implement' } })
  const resumed = replyToFactory(run, 'Continue')
  expect(advanceFactory(resumed, 'Checked.\nANVIL_ROUTE 2').run).toMatchObject({ stage: 'implement', sliceFixes: 1 })
  const last = build(approved(['Schema']))
  last.steps = 63
  expect(advanceFactory(last, 'Checked.\nANVIL_ROUTE 1').run.stage).toBe('end')
})

test('finishes 30 slices that each need three fixes', () => {
  let run = approved(Array.from({ length: 30 }, (_, index) => 'Slice ' + index))
  for (let slice = 0; slice < 30; slice += 1) {
    for (let fix = 0; fix < 3; fix += 1) run = verify(run, 2)
    run = verify(run, 1)
  }
  expect(run.run.stage).toBe('end')
  expect(run.run.iterations).toBeGreaterThan(240)
  expect(run.run.slices?.every(slice => slice.status === 'done')).toBe(true)
})

test('keeps the stage limit for factories without slices, even after a reply', () => {
  const blueprint = structuredClone(inspect().blueprint!)
  delete blueprint.stages.plan['x-anvil-slices']
  const run = build(replyToFactory(advanceFactory(planning(blueprint), 'Plan.'), 'Approved', 'approve'))
  run.steps = 63
  const limit = 'Factory stopped after 64 stages. Check the blueprint for a loop.'
  expect(() => advanceFactory(run, 'Checked.\nANVIL_ROUTE 2')).toThrow(limit)
  expect(() => advanceFactory(replyToFactory(run, 'Continue'), 'Checked.\nANVIL_ROUTE 2')).toThrow(limit)
})

const replanning = () => verify(verify(approved(['Schema', 'API'], ['Page']), 1), 3)

test('shows slices that a new plan drops as left out and keeps them in the report', () => {
  const waiting = advanceFactory(replanning(), 'Plan.' + line(['Storage']))
  expect(leftOutOfPlan(waiting.run)).toEqual(['API', 'Page'])
  let run = replyToFactory(waiting, 'Approved', 'approve')
  expect(statuses(run)).toEqual(['Schema:done', 'Storage:approved', 'API:omitted', 'Page:omitted'])
  run = verify(run, 1)
  expect(run.run.stage).toBe('end')
  const report = formatTaskReport({ ...task, id: '1', title: 'App', factoryRun: run.run } as Task, 'Checked.', [])
  expect(report).toContain('Slices: 2/4 built')
  expect(report).toContain('not built: API, Page')
})

test('accepts renamed, split and merged slices that the new plan accounts for', () => {
  const ending = (replaced: unknown) => 'Plan.\nANVIL_SLICES ' + JSON.stringify({ included: ['Import API', 'Export API'], omitted: ['Site'], replaced })
  const waiting = advanceFactory(replanning(), ending({ api: ['Import API', 'export api'], Page: ['Site'] }))
  expect(leftOutOfPlan(waiting.run)).toEqual(['Site'])
  expect(waiting.run.slicePlan).toMatchObject({ replaced: [{ title: 'API', by: ['Import API', 'Export API'] }, { title: 'Page', by: ['Site'] }] })
  expect(statuses(replyToFactory(waiting, 'Approved', 'approve')))
    .toEqual(['Schema:done', 'Import API:approved', 'Export API:approved', 'Site:omitted'])
  for (const [replaced, reason] of [
    [{ Schema: ['Import API'] }, 'not an unfinished slice'],
    [{ API: ['Search'] }, 'must list the new slices'],
    [{ API: [] }, 'must list the new slices'],
    [['API'], 'must map']
  ] as const) expect(() => advanceFactory(replanning(), ending(replaced))).toThrow(reason)
})

test('rejects a new plan without a slice line while slices are unfinished', () => {
  expect(() => advanceFactory(replanning(), 'Plan.')).toThrow(/no ANVIL_SLICES line.*API, Page.*Retry the stage/)
  const saved = replanning()
  saved.gate = 'signoff'
  Object.assign(saved.run, { waitingFor: 'Plan.', gateKind: 'approval', slicePlan: 'unstated' })
  expect(leftOutOfPlan(saved.run)).toEqual(['API', 'Page'])
  expect(statuses(replyToFactory(saved, 'Approved', 'approve'))).toEqual(['Schema:done', 'API:omitted', 'Page:omitted'])
})

const names = Array.from({ length: 10 }, (_, index) => 'Part ' + (index + 1))
const describe = (title: string, length: number) => '### ' + title + '\nStart of ' + title + '. ' + 'x'.repeat(length) + ' End of ' + title + '.'
const longPlan = (length: number) => 'Overview.\n\n' + names.map(title => describe(title, length)).join('\n\n') + '\n\n### Shared constraints\nKeep the API stable.'
const longRun = (length: number) => replyToFactory(advanceFactory(planning(), longPlan(length) + line(names)), 'Approved', 'approve')

test('gives the builder and the verifier a plan over 10,000 characters in full', () => {
  const plan = longPlan(1000)
  expect(plan.length).toBeGreaterThan(10_000)
  let run = longRun(1000)
  for (let slice = 0; slice < names.length; slice += 1) {
    expect(stagePrompt(task, run, 'Build the app')).toContain(plan)
    run = build(run)
    expect(stagePrompt(task, run, 'Build the app')).toContain(plan)
    run = advanceFactory(run, 'Checked.\nANVIL_ROUTE 1')
  }
  expect(run.run.stage).toBe('end')
})

test('keeps the current slice and shared text when a very long plan is cut, and says so', () => {
  let run = longRun(5000)
  for (const title of names) {
    for (const prompt of [stagePrompt(task, run, 'Build the app'), stagePrompt(task, build(run), 'Build the app')]) {
      expect(prompt).toContain(describe(title, 5000))
      expect(prompt).toContain('Keep the API stable.')
      expect(prompt).toContain('Anvil left out the descriptions of other slices')
      for (const other of names) expect(prompt).toContain(JSON.stringify(other))
      expect(prompt.length).toBeLessThan(40_000)
    }
    run = verify(run, 1)
  }
})

test('finds slices under numbered headings and ignores headings inside code', () => {
  const text = '## Slice 1: `Schema`\n```sh\n# API\n' + 'a'.repeat(15_000) + '\n```\n#### API\nSchema detail\n## 2. API - import\nAPI detail ' + 'b'.repeat(15_000) + '\n## Risks\nShared risk'
  const run = replyToFactory(advanceFactory(planning(), text + line(['Schema', 'API'])), 'Approved', 'approve')
  const first = stagePrompt(task, run, 'Build the app')
  expect(first).toContain('Schema detail')
  expect(first).toContain('Shared risk')
  expect(first).not.toContain('API detail')
  const second = stagePrompt(task, verify(run, 1), 'Build the app')
  expect(second).toContain('API detail')
  expect(second).not.toContain('Schema detail')
})

test('rejects a very long plan when a slice could not be passed on in full', () => {
  expect(() => advanceFactory(planning(), 'x'.repeat(25_000) + line(['Schema']))).toThrow(/too long to pass on.*"Schema"/)
  expect(() => advanceFactory(planning(), describe('Schema', 25_000) + line(['Schema']))).toThrow('too long to pass on')
})

test('asks for a new approval when the scope changes and keeps finished slices', () => {
  let run = verify(verify(approved(['Schema', 'API']), 1), 3)
  expect(run.run.stage).toBe('plan')
  expect(factoryReadOnly(run)).toBe(true)
  const prompt = stagePrompt(task, run, 'Build the app')
  expect(prompt).toContain('Do not list them again: ["Schema"]')
  expect(prompt).toContain('Include each one or list it as omitted: ["API"]')
  expect(() => advanceFactory(run, 'Plan.' + line(['Schema']))).toThrow('already finished')
  run = advanceFactory(run, 'Plan.' + line(['Storage', 'API']))
  expect(run.run.waitingFor).toBe('Plan.')
  expect(() => replyToFactory(run, 'Yes, go ahead')).toThrow('explicit approval')
  run = replyToFactory(run, 'Approved', 'approve')
  expect(statuses(run)).toEqual(['Schema:done', 'Storage:approved', 'API:approved'])
})

test('only an explicit approval accepts proposed slices', () => {
  const waiting = advanceFactory(planning(), 'Plan.' + line(['Schema'], ['API']))
  expect(waiting.run).toMatchObject({ waitingFor: 'Plan.', slicePlan: { included: ['Schema'], omitted: ['API'] } })
  for (const decision of ['revise', 'message'] as const) {
    const next = replyToFactory(waiting, 'Looks good', decision)
    expect(next.run).toMatchObject({ stage: 'plan', slicePlan: undefined })
    expect(next.run.slices).toBeUndefined()
  }
})

test.each([
  ['\nANVIL_SLICES {"included":', 'final line'],
  ['\nANVIL_SLICES {included}', 'cannot be read'],
  ['\nANVIL_SLICES {"included":"Schema"}', 'must be lists'],
  ['\n`ANVIL_SLICES {"included":["Schema"]}`', 'final line'],
  [line(['Schema']) + '\nMore text', 'final line'],
  [line([]), 'no slice'],
  [line(['Schema', 'schema']), 'repeated'],
  [line([' ']), 'short title'],
  [line(Array.from({ length: 31 }, (_, index) => 'Slice ' + index)), 'more than 30']
])('pauses on an invalid slice list %j', (ending, reason) => {
  expect(() => advanceFactory(planning(), 'Plan.' + ending)).toThrow(reason)
})

test('marks coverage as unstated when the planner omits the list, then runs the plan once', () => {
  const waiting = advanceFactory(planning(), 'Plan.\nANVIL_ROUTE 1')
  expect(waiting.run).toMatchObject({ waitingFor: 'Plan.', slicePlan: 'unstated' })
  const run = replyToFactory(waiting, 'Approved', 'approve')
  expect(run.run.slices).toBeUndefined()
  expect(verify(run, 1).run.stage).toBe('end')
})

test('hides the slice list from messages', () => {
  expect(factoryMessage('Plan.' + line(['Schema']))).toBe('Plan.')
  expect(factoryMessage('Plan.' + line(['Schema']) + '\nANVIL_ROUTE 1')).toBe('Plan.')
})

test('factories without slices keep their prompts, routes and escalation state', () => {
  const blueprint = structuredClone(inspect().blueprint!)
  delete blueprint.stages.plan['x-anvil-slices']
  let run = planning(blueprint)
  const prompt = stagePrompt(task, run, 'Build the app')
  expect(prompt).toContain('Present a concise plan of up to four bullets, including the validation command.')
  expect(prompt).not.toContain('ANVIL_SLICES')
  run = advanceFactory(run, 'Plan.')
  expect(run.run.slicePlan).toBeUndefined()
  run = build(replyToFactory(run, 'Approved', 'approve'))
  run.run.escalatedStage = 'verify'
  expect(advanceFactory(run, 'Checked.\nANVIL_ROUTE 1').run).toMatchObject({ stage: 'end' })
  const defects = advanceFactory(run, 'Checked.\nANVIL_ROUTE 2')
  expect(defects.run).toMatchObject({ stage: 'implement', escalatedStage: 'verify' })
  expect(defects.run.sliceFixes).toBeUndefined()
  blueprint.stages.verify.to = 'end'
  expect(advanceFactory({ ...run, blueprint }, 'Checked.').run.stage).toBe('end')
})

test('checks that sliced factories have the routes they need', () => {
  const yaml = files['factory.yaml']
  expect(inspect().errors).toEqual([])
  expect(inspect(yaml.replace('x-anvil-slices: true', 'x-anvil-slices: yes please')).errors).toEqual(['plan · x-anvil-slices must be true or false'])
  expect(inspect(yaml.replace('x-anvil-label: Verified', 'x-anvil-label: Done')).errors).toContain('plan · Slices need a later stage with a route labelled Verified')
  expect(inspect(yaml.replace('x-anvil-label: Defects', 'x-anvil-label: Broken')).errors).toEqual(['verify · Add a route labelled Defects to implement'])
  expect(inspect(yaml.replace('x-anvil-label: Scope changed', 'x-anvil-label: More')).errors).toEqual(['verify · Add a route labelled Scope changed to plan'])
  expect(inspect(yaml.replace('to: verify', 'to: end')).errors).toContain('implement · Only a route labelled Verified can finish work planned in slices')
  expect(inspect(yaml.replace('x-anvil-label: Approved', 'x-anvil-label: Yes')).errors).toEqual(['plan · Slices need a route labelled Approved to a building stage'])
})
