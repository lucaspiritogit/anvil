import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { factoryMessage, type FactoryExecution, type FactoryFiles } from '@anvil/protocol/factories'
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

test('stops at 64 stages and names the unfinished slices', () => {
  const run = build(approved(['Schema', 'API']))
  run.steps = 63
  expect(() => advanceFactory(run, 'Checked.\nANVIL_ROUTE 1')).toThrow(/stopped after 64 stages.*Unfinished slices: API\./)
  const last = build(approved(['Schema']))
  last.steps = 63
  expect(advanceFactory(last, 'Checked.\nANVIL_ROUTE 1').run.stage).toBe('end')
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
