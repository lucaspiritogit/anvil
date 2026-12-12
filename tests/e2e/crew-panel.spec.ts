import { expect, test, type Page } from '@playwright/test'
import type { CrewResult, CrewSnapshot, CrewWorker } from '@anvil/protocol/crews'

const TASK = 'review'
const START = Date.now() - 14 * 60_000
const at = (minutes: number): number => START + minutes * 60_000
const ran = (from: number, to?: number): Partial<CrewWorker> =>
  ({ startedAt: at(from), ...(to === undefined ? {} : { endedAt: at(to) }), turns: [{ startedAt: at(from), ...(to === undefined ? {} : { endedAt: at(to) }) }] })

function worker(id: string, role: CrewWorker['role'], label: string, extra: Partial<CrewWorker> = {}): CrewWorker {
  return {
    id, taskId: TASK, role, label, agentId: 'codex', status: 'succeeded', assignment: { quotes: [], round: 1 },
    inputTokens: 20_000, outputTokens: 4_000, cachedTokens: 0, totalTokens: 24_000, costUsd: 0.21, createdAt: 1, ...extra
  }
}

function result(id: string, kind: CrewResult['kind'], payload: unknown, workerId?: string): CrewResult {
  return { id, taskId: TASK, round: 1, kind, payload, createdAt: 1, ...(workerId ? { workerId } : {}) }
}

function snapshot(patch: Partial<CrewSnapshot> & { crew?: Partial<CrewSnapshot['crew']> }): CrewSnapshot {
  return {
    workers: [], messages: [], items: [], results: [], ...patch,
    crew: {
      taskId: TASK, pattern: 'single', workflow: { roles: { reviewer: [{ agentId: 'codex', lens: 'security' }] }, maxRounds: 1 }, stage: 'Done', round: 1,
      status: 'complete', userRequest: 'add rate limiting to the export endpoint, 60 requests a minute per user.\nreturn 429 with a retry-after header. dont touch the auth middleware',
      createdAt: 1, updatedAt: 2, ...patch.crew
    }
  }
}

async function openCrew(page: Page, crew: CrewSnapshot): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/tests/e2e/fixture/?scenario=review&crewEvents')
  await expect(page.getByRole('tab', { name: 'Output', exact: true })).toBeVisible()
  await page.evaluate(async ({ crew, taskId }) => {
    window.crewTest.snapshot = crew
    const { useStore } = await import('/apps/web/src/state/store.ts')
    useStore.setState((state) => ({ tasks: state.tasks.map((task) => task.id === taskId ? { ...task, crewPattern: crew.crew.pattern } : task) }))
  }, { crew, taskId: TASK })
  await page.getByRole('tab', { name: /^Crew/ }).click()
}

test('the crew tab leads with blocking issues the user can dismiss or send to the builder', async ({ page }, testInfo) => {
  await openCrew(page, snapshot({
    workers: [
      worker('builder', 'builder', 'Builder', { sessionId: 's', assignment: { quotes: ['dont touch the auth middleware'], round: 1 }, ...ran(0.5, 6) }),
      worker('security', 'reviewer', 'Security reviewer · round 1', { lens: 'security', ...ran(6.2, 8) }),
      worker('edge', 'reviewer', 'Edge cases reviewer · round 1', { lens: 'edge-cases', ...ran(6.2, 9) }),
      worker('router', 'orchestrator', 'Orchestrator', { assignment: { quotes: [], round: 1, duty: 'route' }, ...ran(9.5, 9.8) })
    ],
    messages: [
      { id: 'm1', taskId: TASK, text: 'also log every rejected request', targets: [], createdAt: at(9.4), route: { action: 'deliver', workerIds: ['builder'], reason: 'The builder wrote the limiter.' } },
      { id: 'm2', taskId: TASK, text: 'where do the counters live?', targets: [], createdAt: at(9.5), route: { action: 'answer', workerIds: [], reason: 'A question that needs no change.', reply: 'In an in-memory Map in src/export/limiter.ts.' } }
    ],
    items: [
      { id: 'q', taskId: TASK, workerId: 'builder', kind: 'question', title: 'Should the limit apply to admin users too?', createdAt: at(8) },
      { id: 'd', taskId: TASK, kind: 'done', title: 'Reviewed by Security, Edge cases: 1 high, 1 medium, 1 low', createdAt: 2 }
    ],
    results: [
      result('r1', 'finding', { lens: 'security', summary: 'Two holes', findings: [
        { severity: 'high', file: 'src/export/limiter.ts', line: 42, body: 'The limit resets every time the server restarts because counters live in an in-memory Map. A restart, or a second server instance, clears them, so anyone can get past the limit.' },
        { severity: 'medium', file: 'src/export/limiter.ts', line: 18, body: 'Signed-out requests share one bucket per IP.' }
      ] }, 'security'),
      result('r2', 'finding', { lens: 'edge-cases', summary: 'Same spot', findings: [
        { severity: 'medium', file: 'src/export/limiter.ts', line: 42, body: 'Counters are lost on restart.' },
        { severity: 'low', body: 'The number 60 is repeated in three places.' }
      ] }, 'edge')
    ]
  }))
  const panel = page.getByRole('region', { name: 'Crew', exact: true })
  await expect(panel.getByRole('heading', { name: '2 issues block this change' })).toBeVisible()
  await expect(panel.getByRole('tab', { name: /^Crew/ })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /^Crew/ })).toContainText('3')
  const issues = panel.getByRole('region', { name: 'Issues' })
  await expect(issues.getByRole('listitem')).toHaveCount(3)
  await expect(issues.getByText('found by Security + Edge cases')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('crew-issues.png') })

  await issues.getByRole('button', { name: 'Blocking 2' }).click()
  await expect(issues.getByRole('listitem')).toHaveCount(2)
  await issues.getByRole('button', { name: 'All 3' }).click()

  const sent = panel.getByRole('region', { name: 'Your messages' })
  await expect(sent.getByText('where do the counters live?')).toBeVisible()
  await expect(sent.getByText('In an in-memory Map in src/export/limiter.ts.')).toBeVisible()
  await expect(sent.getByText('Why: A question that needs no change.')).toBeVisible()
  await sent.getByRole('button', { name: 'Show 1 earlier' }).click()
  await expect(sent.getByText('The orchestrator sent this to')).toBeVisible()
  await expect(sent.getByRole('button', { name: 'Builder' })).toBeVisible()
  await sent.getByRole('button', { name: 'Show latest only' }).click()

  const timeline = panel.getByRole('region', { name: 'Timeline' })
  await expect(timeline.getByRole('listitem')).toHaveCount(4)
  await expect(timeline.getByText(/^Waiting on you ·/)).toBeVisible()
  await timeline.getByRole('button', { name: /Security reviewer/ }).click()
  const dialog = page.getByRole('dialog', { name: /Security reviewer · round 1/ })
  const log = dialog.getByRole('log', { name: 'Task output' })
  await expect(log.getByText('The counters live in memory, so a restart clears every limit.')).toBeVisible()
  await expect(log.getByText('Added the limiter and wired it into the export route.')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('crew-worker-output.png') })
  await dialog.getByRole('button', { name: 'Next agent' }).click()
  const next = page.getByRole('dialog', { name: /Edge cases reviewer · round 1/ })
  await next.getByRole('button', { name: 'Brief' }).click()
  await expect(next.getByText('Same spot')).toBeVisible()
  await next.getByRole('button', { name: 'Show its 2 issues' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(issues.getByRole('listitem')).toHaveCount(2)
  await panel.getByRole('button', { name: /^Only Edge cases reviewer/ }).click()

  await issues.getByRole('checkbox').nth(1).uncheck()
  await issues.getByRole('button', { name: 'Dismiss' }).last().click()
  await panel.getByRole('button', { name: 'Send 1 to builder' }).click()
  await panel.getByRole('textbox', { name: /^Reply to/ }).fill('Yes, everyone')
  await panel.getByRole('button', { name: 'Reply', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.crewTest.calls)).toStrictEqual([
    ['resolve', { taskId: TASK, keys: ['r2:1'], state: 'dismissed' }],
    ['fix', { taskId: TASK, keys: ['r1:0'] }],
    ['answer', { taskId: TASK, itemId: 'q', reply: 'Yes, everyone' }]
  ])
})

test('the crew tab compares best-of-N candidates and keeps another on request', async ({ page }, testInfo) => {
  const score = (workerId: string, extra: object) => result(`s-${workerId}`, 'score', { workerId, headCommit: workerId, changed: true, checkPassed: true, evalPassed: true, additions: 100, deletions: 10, filesChanged: 3, ...extra }, workerId)
  await openCrew(page, snapshot({
    crew: { pattern: 'best-of-n', workflow: { roles: {}, maxRounds: 1, evalCommand: 'npm run bench' } },
    workers: [worker('a', 'candidate', 'Candidate 1 · round 1', ran(0, 7)), worker('b', 'candidate', 'Candidate 2 · round 1', ran(0, 9.5)), worker('c', 'candidate', 'Candidate 3 · round 1', ran(0, 5))],
    results: [score('a', { additions: 148, deletions: 12, winner: true }), score('b', { additions: 304, deletions: 41, filesChanged: 5 }), score('c', { additions: 86, deletions: 9, checkPassed: false, evalPassed: false })]
  }))
  const candidates = page.getByRole('region', { name: 'Candidates' })
  await expect(page.getByRole('heading', { name: 'Nothing blocks this change' })).toBeVisible()
  await expect(candidates.getByRole('listitem')).toHaveCount(3)
  await page.screenshot({ path: testInfo.outputPath('crew-candidates.png') })
  await candidates.getByRole('button', { name: 'Keep this one' }).first().click()
  await expect.poll(() => page.evaluate(() => window.crewTest.calls)).toStrictEqual([['pick', { taskId: TASK, workerId: 'b' }]])
})

test('the crew tab asks the user to confirm or override the triage pattern', async ({ page }, testInfo) => {
  await openCrew(page, snapshot({
    crew: { stage: 'Confirm', status: 'running', workflow: { roles: {}, maxRounds: 1, auto: true, confirmTriage: true } },
    workers: [worker('t', 'orchestrator', 'Triage · round 1', ran(13.2, 13.9))],
    results: [result('t1', 'triage', {
      complexity: 'medium', pattern: 'builder-verifier', reviewers: true, reasons: ['Touches a public endpoint', 'One clear way to build it'], quotes: [],
      signals: { hasCheckCommand: true, parts: [], mentionedParts: [], requestWords: 20, fileReferences: 0, images: 0, designRequest: false }
    }, 't')]
  }))
  const panel = page.getByRole('region', { name: 'Crew', exact: true })
  await expect(panel.getByRole('heading', { name: 'Start with builder + verifier?' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('crew-confirm.png') })
  await panel.getByRole('button', { name: /^Council of models/ }).click()
  await panel.getByRole('button', { name: 'Start council of models' }).click()
  await expect.poll(() => page.evaluate(() => window.crewTest.calls)).toStrictEqual([['choose', { taskId: TASK, pattern: 'council' }]])
})
