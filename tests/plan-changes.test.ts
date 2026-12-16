import { expect, test } from 'vitest'
import { advanceFactory, prepareFactory, replyToFactory } from '../apps/server/src/tasks/factory-run'
import { planChanges } from '../apps/web/src/components/plan-changes'

test('preserves the exact original and previous plan across revisions until approval', () => {
  const factory = prepareFactory({
    id: 'example', revision: '1', files: { 'workers/lead/worker.md': 'Plan the work' }, errors: [],
    blueprint: {
      worker: 'lead', start: { to: 'plan' }, stages: {
        plan: { worker: 'lead', prompt: 'Make a plan', gates: { signoff: { prompt: 'Review', outputs: 'Decision' } }, to: 'end' }
      }
    }
  })
  const original = 'Preserve every line.\n'.repeat(600) + 'Initial scope.'
  const first = advanceFactory(factory, original + '\nANVIL_ROUTE 1')
  expect(first.run.planRevision).toBeUndefined()
  const second = advanceFactory(replyToFactory(first, 'Include tests', 'revise'), 'Include unit tests.')
  expect(second.run.planRevision).toEqual({ gate: 'signoff', original })
  const third = advanceFactory(replyToFactory(second, 'Include integration tests', 'revise'), 'Include both kinds of tests.')
  expect(third.run.planRevision).toEqual({ gate: 'signoff', original, previous: 'Include unit tests.' })
  expect(third.run.waitingFor).toBe('Include both kinds of tests.')
  expect(replyToFactory(third, 'Approved', 'approve').run.planRevision).toBeUndefined()
})

test.each([
  ['- Add one test.\n- Keep existing files.', '- Add two tests.\n- Keep existing files.'],
  ['One   two\nthree', 'One two\n\nthree'],
  ['Testing', 'Testing'],
  ['one '.repeat(1100), 'two '.repeat(1100)]
])('preserves both inputs exactly when highlighting changes', (before, after) => {
  const changes = planChanges(before, after)
  expect(changes.filter(part => !part.added).map(part => part.value).join('')).toEqual(before)
  expect(changes.filter(part => !part.removed).map(part => part.value).join('')).toEqual(after)
  if (before === after) expect(changes.every(part => !part.added && !part.removed)).toBe(true)
})

test('shows extensive rewrites as intact versions instead of interleaving unrelated phrases', () => {
  const before = 'One result in the previous proposal. Read the file and plan the check. Return a report.'
  const after = 'Run a test in each new project. Review the changes and verify the result. Submit a diff.'
  expect(planChanges(before, after).map(part => part.value)).toEqual([before, after])
})

test('keeps a rewritten sentence together when the rest of a long plan is identical', () => {
  const shared = 'Review the contract and both renderers.\n'.repeat(20)
  const previous = 'No files have been edited and the test has not been run.'
  const revision = 'Add an explicit API currency assertion in test.cjs, independent of the renderer.'
  expect(planChanges(shared + previous, shared + revision).map(part => part.value)).toEqual([shared, previous, revision])
})
