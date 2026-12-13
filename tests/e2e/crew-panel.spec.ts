import { expect, test, type Page } from '@playwright/test'
import type { CrewItem, CrewResult, CrewSnapshot, CrewWorker } from '@anvil/protocol/crews'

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
  await expect(issues.getByText('src/export/limiter.ts:42 · security + edge cases')).toBeVisible()
  await expect(issues.getByTitle('High severity')).toHaveText('Hi')
  await page.screenshot({ path: testInfo.outputPath('crew-issues.png') })

  await issues.getByRole('button', { name: 'Blocking 2' }).click()
  await expect(issues.getByRole('listitem')).toHaveCount(2)
  await issues.getByRole('button', { name: 'All 3' }).click()

  await panel.getByText('Activity log').click()
  const crewLog = panel.getByRole('region', { name: 'Log' })
  await expect(crewLog.getByText(/^add rate limiting to the export endpoint/)).toBeVisible()
  await expect(crewLog.getByText('where do the counters live?')).toBeVisible()
  await expect(crewLog.getByText('In an in-memory Map in src/export/limiter.ts.')).toBeVisible()
  await expect(crewLog.getByText('Why: A question that needs no change.')).toBeVisible()
  await expect(crewLog.getByText('The orchestrator sent this to')).toBeVisible()
  await expect(crewLog.getByRole('button', { name: 'Builder' })).toBeVisible()
  await expect(crewLog.getByText(/^Reviewed by Security/)).toHaveCount(0)
  await crewLog.getByRole('button', { name: '+ 1 earlier' }).click()
  await expect(crewLog.getByText(/^Reviewed by Security/)).toBeVisible()
  await crewLog.getByRole('button', { name: 'Show latest' }).click()
  await expect(crewLog.getByText(/^Reviewed by Security/)).toHaveCount(0)

  const timeline = panel.getByRole('region', { name: 'Agents' })
  await expect(timeline.getByRole('listitem')).toHaveCount(4)
  await expect(timeline.getByText(/^you · \d+:\d\d$/)).toBeVisible()
  await expect(timeline.getByRole('button', { name: /^Builder/ })).toContainText('wait')
  await expect(timeline.getByRole('button', { name: /^Security reviewer/ })).toContainText('2')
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
  const legacy = panel.getByRole('region', { name: 'Questions from Builder' })
  await expect(legacy.getByRole('radio')).toHaveCount(0)
  await expect(legacy.getByRole('button', { name: 'Send 1 answer' })).toBeDisabled()
  await legacy.getByRole('textbox', { name: 'Your own answer to question 1' }).fill('Yes, everyone')
  await legacy.getByRole('button', { name: 'Send 1 answer' }).click()
  await expect.poll(() => page.evaluate(() => window.crewTest.calls)).toStrictEqual([
    ['resolve', { taskId: TASK, keys: ['r2:1'], state: 'dismissed' }],
    ['fix', { taskId: TASK, keys: ['r1:0'] }],
    ['answer', { taskId: TASK, answers: [{ itemId: 'q', reply: 'Yes, everyone' }] }]
  ])
})

test('the crew tab groups a worker\'s questions and sends option and custom answers together', async ({ page }, testInfo) => {
  const items: CrewItem[] = [
    { id: 'a1', taskId: TASK, workerId: 'builder', groupId: 'g', kind: 'answer', title: 'Should the limit apply to admin users too?', options: ['Yes', 'No'], reply: 'No, admins are exempt.', custom: true, createdAt: at(8), resolvedAt: at(8.5) },
    { id: 'q2', taskId: TASK, workerId: 'builder', groupId: 'g', kind: 'question', title: 'Key the limit per API token or per user account?', options: ['Per API token', 'Per user account'], createdAt: at(8.1) },
    { id: 'q3', taskId: TASK, workerId: 'builder', groupId: 'g', kind: 'question', title: 'Is 60 exports a minute the right ceiling?', options: ['Keep 60 per minute', 'Make it configurable'], createdAt: at(8.2) }
  ]
  const crew = snapshot({
    crew: { status: 'running', stage: 'Build' },
    workers: [worker('builder', 'builder', 'Builder', { status: 'running', sessionId: 's', ...ran(0.5) })],
    items
  })
  await openCrew(page, crew)
  const ask = page.getByRole('region', { name: 'Questions from Builder' })
  await expect(ask.getByText('Builder asks')).toBeVisible()
  await expect(ask.getByText('3 questions · 1 answered')).toBeVisible()
  await expect(ask.getByText('No, admins are exempt.')).toBeVisible()
  await expect(ask.getByText('custom', { exact: true })).toBeVisible()
  await page.getByText('Activity log').click()
  const log = page.getByRole('region', { name: 'Log' })
  await expect(log.getByText('No, admins are exempt.')).toBeVisible()
  await expect(log.getByText('custom', { exact: true })).toBeVisible()
  await expect(ask.getByText('Builder is paused until all questions are answered')).toBeVisible()
  const send = ask.getByRole('button', { name: 'Send 2 answers' })
  await expect(send).toBeDisabled()

  const second = ask.getByRole('radiogroup', { name: 'Answer question 2' })
  await second.getByRole('radio', { name: 'Per API token' }).click()
  await expect(second.getByRole('radio', { name: 'Per API token' })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(second.getByRole('radio', { name: 'Per user account' })).toHaveAttribute('aria-checked', 'true')
  await expect(second.getByRole('radio', { name: 'Per user account' })).toBeFocused()
  await expect(second.getByRole('radio', { name: 'Per API token' })).toHaveAttribute('aria-checked', 'false')
  await expect(send).toBeDisabled()

  const third = ask.getByRole('radiogroup', { name: 'Answer question 3' })
  await third.getByRole('radio', { name: 'Keep 60 per minute' }).click()
  const custom = third.getByRole('textbox', { name: 'Your own answer to question 3' })
  await custom.fill('60 by default, overridable per workspace')
  await expect(third.getByRole('radio', { name: 'Keep 60 per minute' })).toHaveAttribute('aria-checked', 'false')
  await expect(send).toBeEnabled()

  await page.evaluate((next) => window.dispatchEvent(new CustomEvent('fixture:crew-updated', { detail: next })), { ...crew, crew: { ...crew.crew, updatedAt: 3 } })
  await expect(custom).toHaveValue('60 by default, overridable per workspace')
  await expect(second.getByRole('radio', { name: 'Per user account' })).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: testInfo.outputPath('crew-ask.png') })

  await page.evaluate(() => { window.crewTest.failAnswer = 'Crew is not running' })
  await send.click()
  await expect(ask.getByRole('alert')).toHaveText('Crew is not running')
  await expect(custom).toHaveValue('60 by default, overridable per workspace')

  await third.getByRole('radio', { name: 'Make it configurable' }).click()
  await expect(custom).toHaveValue('')
  await custom.fill('Configurable per workspace')
  await expect(third.getByRole('radio', { name: 'Make it configurable' })).toHaveAttribute('aria-checked', 'false')
  await send.click()
  const answers = [{ itemId: 'q2', option: 1 }, { itemId: 'q3', reply: 'Configurable per workspace' }]
  await expect.poll(() => page.evaluate(() => window.crewTest.calls)).toStrictEqual([
    ['answer', { taskId: TASK, answers: [{ itemId: 'q2', option: 1 }, { itemId: 'q3', reply: '60 by default, overridable per workspace' }] }],
    ['answer', { taskId: TASK, answers }]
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

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

test('the crew tab shows each worker\'s screenshots, collapses bursts and hides the section without media', async ({ page }, testInfo) => {
  await page.route('**/task-media/fixture/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
  await openCrew(page, snapshot({
    workers: [
      worker('builder', 'builder', 'Builder', ran(0.5, 6)),
      worker('security', 'reviewer', 'Security reviewer · round 1', { lens: 'security', ...ran(6.2, 8) }),
      worker('edge', 'reviewer', 'Edge cases reviewer · round 1', { lens: 'edge-cases', ...ran(6.2, 9) })
    ],
    results: [result('r1', 'finding', { lens: 'security', summary: 'One hole', findings: [{ severity: 'high', file: 'src/export/limiter.ts', line: 42, body: 'Counters reset on restart.' }] }, 'security')]
  }))
  const panel = page.getByRole('region', { name: 'Crew', exact: true })
  await expect(panel.getByRole('region', { name: 'Issues' })).toBeVisible()
  await expect(panel.getByRole('region', { name: 'Screenshots' })).toHaveCount(0)

  await page.evaluate((taskId) => {
    const now = Date.now()
    const shot = (id: string, workerId: string, ts: number, source: string): void => {
      window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
        id, taskId, ts, workerId, stream: 'stdout', kind: 'output', category: 'tool_result', text: 'Screenshot captured',
        media: [{ id: `${id}-image`, mimeType: 'image/png', bytes: 68, width: 1280, height: 800, source }]
      } }))
    }
    shot('builder-1', 'builder', now - 10 * 60_000, 'browser_screenshot')
    shot('builder-2', 'builder', now - 5 * 60_000, 'browser_screenshot')
    for (let frame = 0; frame < 10; frame++) shot(`frame-${frame}`, 'security', now - 3 * 60_000 + frame * 500, 'record_video')
  }, TASK)

  const check = async (): Promise<void> => {
    const shots = panel.getByRole('region', { name: 'Screenshots' })
    await expect(shots.getByRole('heading', { name: 'Screenshots' })).toBeVisible()
    await expect(shots.getByLabel('12 screenshots')).toBeVisible()
    await expect(shots.locator('[data-screenshot-row]')).toHaveCount(2)
    const builder = shots.getByRole('list', { name: 'Builder screenshots' })
    await expect(builder.getByRole('listitem')).toHaveCount(2)
    await expect(builder.getByText('browser_screenshot')).toHaveCount(2)
    await expect(builder.getByRole('listitem').first()).toContainText('5m ago')
    const security = shots.getByRole('list', { name: 'Security reviewer screenshots' })
    await expect(security.getByRole('listitem')).toHaveCount(1)
    await expect(security.locator('[data-media-burst]')).toHaveCount(1)
    await expect(security.getByText('10 frames', { exact: true })).toBeVisible()
    await expect(security.getByText('record_video')).toBeVisible()
  }
  await check()
  await panel.getByRole('region', { name: 'Screenshots' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('crew-screenshots.png') })

  await page.getByRole('tab', { name: 'Output', exact: true }).click()
  await page.getByRole('tab', { name: /^Crew/ }).click()
  await check()

  const shots = panel.getByRole('region', { name: 'Screenshots' })
  await shots.getByRole('button', { name: 'Open 10 frames from record_video' }).click()
  const viewer = page.getByRole('dialog', { name: 'Screenshot viewer' })
  await expect(viewer.getByText('frame 10 of 10')).toBeVisible()
  await expect(viewer.getByLabel('Image 12 of 12')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  await page.evaluate((taskId) => {
    const now = Date.now()
    for (let index = 0; index < 6; index++) window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
      id: `more-${index}`, taskId, ts: now - 60_000 + index * 9_000, workerId: 'builder', stream: 'stdout', kind: 'output', category: 'tool_result', text: 'Screenshot captured',
      media: [{ id: `more-${index}-image`, mimeType: 'image/png', bytes: 68, width: 1280, height: 800, source: index % 2 ? 'browser_screenshot' : 'page_snapshot' }]
    } }))
  }, TASK)
  const builder = shots.getByRole('list', { name: 'Builder screenshots' })
  await expect(builder.getByRole('listitem')).toHaveCount(6)
  await expect(shots.getByLabel('18 screenshots')).toBeVisible()
  await shots.getByRole('button', { name: 'Show all 8' }).click()
  await expect(builder.getByRole('listitem')).toHaveCount(8)
  await shots.getByRole('button', { name: 'Show latest 6' }).click()
  await expect(builder.getByRole('listitem')).toHaveCount(6)

  await panel.getByRole('region', { name: 'Agents' }).getByRole('button', { name: /Security reviewer/ }).click()
  const dialog = page.getByRole('dialog', { name: /Security reviewer · round 1/ })
  await dialog.getByRole('button', { name: 'Brief' }).click()
  await dialog.getByRole('button', { name: /^Show its 1 issue/ }).click()
  await expect(shots.locator('[data-screenshot-row]')).toHaveCount(1)
  await expect(shots.getByRole('list', { name: 'Security reviewer screenshots' })).toBeVisible()
  await expect(shots.getByLabel('10 screenshots')).toBeVisible()
  await panel.getByRole('button', { name: /^Only Security reviewer/ }).click()
  await expect(shots.locator('[data-screenshot-row]')).toHaveCount(2)

  const composer = page.getByRole('form', { name: 'Steer task' })
  const builderShots = shots.getByRole('list', { name: 'Builder screenshots' })
  await builderShots.getByRole('button', { name: 'Open Screenshot from browser_screenshot' }).first().hover()
  await builderShots.getByRole('toolbar').first().getByRole('button', { name: 'Ask about this' }).click()
  await expect(composer.getByRole('group', { name: 'Message target' })).toContainText('Builder')
  await expect(composer.getByRole('list', { name: 'Screenshots for the agent' }).getByRole('listitem')).toHaveCount(1)
  await expect(composer.getByRole('textbox', { name: 'Message to agent' })).toBeFocused()
  await page.evaluate(() => {
    const requests: unknown[] = []
    Object.assign(window, { steeringRequests: requests })
    window.addEventListener('fixture:steering', (event) => requests.push((event as CustomEvent).detail))
  })
  await composer.getByRole('textbox', { name: 'Message to agent' }).fill('The export button overlaps the table')
  await page.keyboard.press('Enter')
  await expect(composer.getByRole('group', { name: 'Message target' })).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { steeringRequests: unknown[] }).steeringRequests))
    .toEqual([{ taskId: 'review', message: 'The export button overlaps the table', media: ['more-5-image'], targets: ['builder'] }])
})
