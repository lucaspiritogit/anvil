import { expect, test } from 'vitest'
import { MAX_CREW_BRIEF_LENGTH, type CrewRole } from '@anvil/protocol/crews'
import { parseLanePlan, parseRoute } from '../apps/server/src/orchestration/results'
import { crewFollowupPrompt, crewWorkerPrompt } from '../apps/server/src/orchestration/verbatim'
import { orchestratorBriefing } from '../apps/server/src/orchestration/orchestrator-context'
import { crewToolArguments } from '../apps/server/src/orchestration/tools'

const request = 'Add a dark mode toggle.\r\nKeep "Système" untranslated.'
const brief = '## Where the code is\n- `src/settings.ts`: `saveTheme`\n\n## How to verify\n- `npm test`'

test('accepts a brief on the three hand-off actions and rejects it on answer', () => {
  expect(parseRoute({ action: 'start_crew', reason: 'A change.', brief: `  ${brief}  ` })).toMatchObject({ action: 'start_crew', brief })
  expect(parseRoute({ action: 'start_builder', pipeline: true, reason: 'New work.', brief })).toMatchObject({ brief })
  expect(parseRoute({ action: 'deliver', recipients: ['agent-2'], pipeline: true, reason: 'Owns it.', brief })).toMatchObject({ brief })
  expect(parseRoute({ action: 'deliver', recipients: ['agent-2'], pipeline: true, reason: 'Owns it.' })).not.toHaveProperty('brief')
  expect(parseRoute({ action: 'start_crew', reason: 'A change.', brief: '   ' })).not.toHaveProperty('brief')
  expect(() => parseRoute({ action: 'answer', reply: 'Yes.', reason: 'A question.', brief })).toThrow(/leave it out with answer/)
  expect(() => parseRoute({ action: 'start_crew', reason: 'A change.', brief: 42 })).toThrow(/must be a string/)
  expect(() => crewToolArguments('orchestrator', 'anvil_route', { action: 'start_crew', reason: 'x', brief }, 'route')).not.toThrow()
})

test('rejects a brief over the cap with an error that says to shorten it', () => {
  const long = 'x'.repeat(MAX_CREW_BRIEF_LENGTH + 1)
  expect(() => parseRoute({ action: 'start_crew', reason: 'A change.', brief: long })).toThrow(/Shorten it/)
  expect(parseRoute({ action: 'start_crew', reason: 'A change.', brief: 'x'.repeat(MAX_CREW_BRIEF_LENGTH) }).brief).toHaveLength(MAX_CREW_BRIEF_LENGTH)
  const lanes = (laneBrief: string) => parseLanePlan({ lanes: [{ name: 'api', paths: ['server'], quotes: [], summary: '', brief: laneBrief }] }, [request])
  expect(lanes(brief).lanes[0].brief).toBe(brief)
  expect(() => lanes(long)).toThrow(/api's brief .*Shorten it/)
  expect(parseLanePlan({ lanes: [{ name: 'api', paths: ['server'], quotes: [], summary: '' }] }, [request]).lanes[0]).not.toHaveProperty('brief')
})

test('a brief follows the user words and the assignment facts, labelled as the orchestrator words', () => {
  const prompt = crewWorkerPrompt({
    userRequest: request, followups: [], role: 'builder', label: 'Builder',
    assignment: { quotes: ['dark mode toggle'], summary: 'Settings UI work', brief }, skill: '# Role: builder', anvilContext: ['Starting commit: abc']
  })
  expect(prompt).toContain(`\n${request}\n`)
  const label = prompt.indexOf("## Orchestrator brief (the orchestrator's words, NOT the user's; the user's words above win on any conflict")
  expect(label).toBeGreaterThan(prompt.indexOf(request))
  expect(label).toBeGreaterThan(prompt.indexOf('Starting commit: abc'))
  expect(label).toBeGreaterThan(prompt.indexOf('Settings UI work'))
  expect(prompt.indexOf(brief)).toBeGreaterThan(label)
  expect(prompt.indexOf('# Role: builder')).toBeGreaterThan(prompt.indexOf(brief))
})

test('judges never receive a brief, even when one reaches their prompt input', () => {
  for (const role of ['verifier', 'reviewer', 'juror'] as CrewRole[]) {
    const prompt = crewWorkerPrompt({ userRequest: request, followups: [], role, label: role, assignment: { quotes: [], brief }, skill: 'skill', messageBrief: brief })
    expect(prompt).not.toContain(brief)
    expect(prompt).not.toContain('Orchestrator brief')
  }
})

test('a deliver brief follows the verbatim message in the follow-up prompt', () => {
  const message = { text: 'Now  rename\r\nthe button', createdAt: 0 }
  const prompt = crewFollowupPrompt(message, brief)
  expect(prompt).toContain(`\n${message.text}\n`)
  const token = /<<<(USER_MESSAGE_[0-9a-f]+)\n/.exec(prompt)![1]
  expect(prompt.indexOf("## Orchestrator brief for this message (the orchestrator's words, NOT the user's")).toBeGreaterThan(prompt.indexOf(`${token}>>>`))
  expect(prompt.indexOf(brief)).toBeGreaterThan(prompt.indexOf(`${token}>>>`))
  expect(crewFollowupPrompt(message)).not.toContain('Orchestrator brief')
})

test('a fresh orchestrator briefing marks earlier briefs with one line and never repeats them', () => {
  const prompt = orchestratorBriefing({
    skill: '# Role: orchestrator (routing)', userRequest: request, notes: 'The user wants it small.',
    earlier: [{ text: 'Now rename the button', createdAt: 1, targets: [], route: { action: 'deliver', workerIds: ['b'], reason: 'The builder owns it.', brief } }],
    message: { text: 'And the footer', createdAt: 2 }, state: ['Pattern: Single.'], labels: { b: 'Builder (agent-2)' }
  })
  expect(prompt).toContain('You gave a brief with it; the agents keep it, so it is not repeated here.')
  expect(prompt).not.toContain(brief)
  expect(prompt).not.toContain('saveTheme')
})
