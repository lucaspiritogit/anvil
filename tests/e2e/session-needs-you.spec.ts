import { expect, test, type Page } from '@playwright/test'
import type { Task } from '@anvil/protocol/types'

const url = '/tests/e2e/fixture/?scenario=output&sessions&steering=1&task=session-roadmap'
const run = { id: 'feature', name: 'Feature', revision: '1', stage: 'plan' }
const question: Partial<Task> = { status: 'pending', deliveryStatus: 'unavailable', endedAt: 101, factoryRun: { ...run, waitingFor: 'Keep the old cookie name?', gateKind: 'question' } }
const approval: Partial<Task> = {
  status: 'pending', deliveryStatus: 'unavailable', endedAt: 102,
  factoryRun: { ...run, waitingFor: '**Plan: move the sidebar**\n\n' + Array.from({ length: 40 }, (_, index) => `- Step ${index}`).join('\n'), gateKind: 'approval' }
}
const failed: Partial<Task> = { status: 'failed', deliveryStatus: 'agent_failed', endedAt: 103, error: 'npm test exited with code 1', factoryRun: { ...run, stage: 'verify' } }

async function patch(page: Page, id: string, change: Partial<Task>): Promise<void> {
  await page.evaluate(async ({ id, change }) => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const { applyTaskUpdate, tasks } = useStore.getState()
    applyTaskUpdate({ ...tasks.find((task) => task.id === id)!, ...change })
  }, { id, change })
}

async function publish(page: Page, id: string, change: Partial<Task>): Promise<void> {
  await page.evaluate(async ({ id, change }) => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const task = useStore.getState().tasks.find((entry) => entry.id === id)!
    window.dispatchEvent(new CustomEvent('fixture:task-updated', { detail: { ...task, ...change } }))
  }, { id, change })
}

async function openWithReady(page: Page, query = ''): Promise<void> {
  await page.goto(url + query)
  await expect(page.getByRole('form', { name: 'Steer task' })).toBeVisible()
  await page.evaluate(() => {
    const requests: unknown[] = []
    Object.assign(window, { steeringRequests: requests })
    window.addEventListener('fixture:steering', (event) => requests.push((event as CustomEvent).detail))
  })
}

async function open(page: Page, query = ''): Promise<void> {
  await openWithReady(page, query)
  await patch(page, 'review', { deliveryStatus: 'approved' })
  await expect(card(page)).toHaveCount(0)
}

const sent = (page: Page) => page.evaluate(() => (window as unknown as { steeringRequests: unknown[] }).steeringRequests)
const card = (page: Page) => page.getByRole('region', { name: 'Needs you' })
const reply = (page: Page) => page.getByRole('form', { name: 'Reply to task' })
const sessionInput = (page: Page) => page.getByRole('form', { name: 'Steer task' }).getByRole('textbox', { name: 'Message to agent' })

test('answers a question, approves a plan and retries a failure without leaving the session', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  await expect(card(page)).toHaveCount(0)
  await patch(page, 'running', question)
  await patch(page, 'review', approval)
  await patch(page, 'approved', failed)

  await expect(card(page)).toContainText('Needs you 1 of 3')
  await expect(card(page)).toContainText('Keep the old cookie name?')
  await expect(reply(page)).toContainText('Build streaming support')
  await page.screenshot({ path: info.outputPath('question.png') })
  const input = reply(page).getByRole('textbox', { name: 'Message to agent' })
  await input.fill('Yes, keep it')
  await input.press('Enter')
  await expect.poll(() => sent(page)).toEqual([{ taskId: 'running', message: 'Yes, keep it' }])

  await expect(card(page)).toContainText('Needs you 1 of 2')
  await expect(card(page)).toContainText('Plan: move the sidebar')
  await expect(input).toHaveValue('')
  await expect(card(page).getByRole('button', { name: 'Approve plan' })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('approval.png') })
  await card(page).getByRole('button', { name: 'Approve plan' }).click()
  await expect.poll(async () => (await sent(page)).at(-1)).toEqual({ taskId: 'review', message: 'Approve', gateOpenedAt: 102, gateDecision: 'approve' })

  await expect(card(page)).toContainText('npm test exited with code 1')
  await expect(card(page)).not.toContainText(' of ')
  await page.screenshot({ path: info.outputPath('failed.png') })
  await card(page).getByRole('button', { name: 'Retry stage' }).click()
  await expect.poll(async () => (await sent(page)).at(-1)).toMatchObject({ taskId: 'approved', retryStage: { stage: 'verify', endedAt: 103 } })
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap and triage' })).toBeVisible()
  await expect(sessionInput(page)).toBeVisible()
})

test('a request never takes over a message being written to the session', async ({ page }) => {
  await open(page)
  await sessionInput(page).fill('Start the next')
  await patch(page, 'running', question)
  const pill = page.getByRole('button', { name: /1 needs you/ })
  await expect(pill).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await sessionInput(page).pressSequentially(' task')
  await expect(sessionInput(page)).toHaveValue('Start the next task')

  await pill.click()
  const input = reply(page).getByRole('textbox', { name: 'Message to agent' })
  await expect(input).toHaveValue('')
  await input.fill('Half an answer')
  await reply(page).getByRole('button', { name: 'Message session instead' }).click()
  await expect(sessionInput(page)).toHaveValue('Start the next task')
  await pill.click()
  await expect(input).toHaveValue('Half an answer')
  expect(await sent(page)).toEqual([])
})

test('a new request does not replace the one that is open', async ({ page }) => {
  await open(page)
  await patch(page, 'approved', failed)
  await expect(card(page)).toContainText('npm test exited with code 1')
  await patch(page, 'running', question)
  await expect(card(page)).toContainText('Needs you 2 of 2')
  await expect(card(page)).toContainText('npm test exited with code 1')
  await card(page).getByRole('button', { name: 'Next request' }).click()
  await expect(card(page)).toContainText('Keep the old cookie name?')
  await card(page).getByRole('button', { name: 'Snooze until tomorrow' }).click()
  await expect(card(page)).toContainText('npm test exited with code 1')
  await expect(card(page)).not.toContainText(' of ')
})

test('a rejected answer keeps the text and shows the error', async ({ page }) => {
  await open(page, '&steerFailure')
  await patch(page, 'running', question)
  const input = reply(page).getByRole('textbox', { name: 'Message to agent' })
  await input.fill('Yes')
  await input.press('Enter')
  await expect(reply(page).getByRole('alert')).toContainText('The agent rejected steering')
  await expect(input).toHaveValue('Yes')
  await expect(card(page)).toContainText('Keep the old cookie name?')
})

test('the card fits a narrow window', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await open(page)
  await patch(page, 'review', approval)
  await expect(card(page).getByRole('button', { name: 'Approve plan' })).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.screenshot({ path: info.outputPath('narrow.png') })
})

const changes = (page: Page) => page.getByRole('complementary', { name: 'Changes in Review sidebar changes' })
const ship = (page: Page) => card(page).getByRole('button', { name: /^Ship( to |$)/ })

test('reviews a finished task beside the chat, then ships it', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openWithReady(page)
  await expect(card(page)).toContainText('Ready to ship')
  await expect(card(page)).toContainText('2 files +3 −1')
  await expect(sessionInput(page)).toBeVisible()
  await expect(ship(page)).toBeDisabled()
  await expect(ship(page)).toHaveAttribute('title', 'Review the changes first')
  await page.screenshot({ path: info.outputPath('ready.png') })
  await card(page).getByRole('button', { name: 'Review changes' }).click()
  await expect(changes(page).getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
  await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()
  await expect(ship(page)).toBeEnabled()
  await page.screenshot({ path: info.outputPath('review.png') })
  await card(page).getByRole('button', { name: 'More ship actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Ship with message…' })).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await ship(page).click({ delay: 1500 })
  await expect(card(page)).toHaveCount(0)
  await expect(changes(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Roadmap and triage' })).toBeVisible()
})

test('passing checks allow shipping without opening the changes, and failed checks do not', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openWithReady(page, '&checks=1&checksDelay=100')
  await expect(ship(page)).toBeDisabled()
  await card(page).getByRole('button', { name: 'Run checks' }).click()
  await expect(ship(page)).toBeEnabled()
  const failure = { status: 'failed' as const, command: 'npm test', startedAt: 1, finishedAt: 2, exitCode: 1, output: 'sidebar.test.ts failed' }
  await patch(page, 'review', { checks: failure })
  await expect(ship(page)).toBeDisabled()
  await card(page).getByRole('button', { name: 'Checks failed' }).click()
  const results = page.getByRole('dialog', { name: 'Check results' })
  await expect(results.getByRole('button', { name: 'Send failure to agent' })).toBeInViewport({ ratio: 1 })
  await results.getByRole('button', { name: 'Send failure to agent' }).click()
  await expect.poll(async () => (await sent(page)).at(-1)).toMatchObject({ taskId: 'review' })
})

test('risky changes need a review even when checks pass', async ({ page }) => {
  await openWithReady(page, '&checks=1&checksDelay=100&risky=1')
  await card(page).getByRole('button', { name: 'Run checks' }).click()
  await expect(card(page).getByRole('button', { name: 'Checks passed' })).toBeVisible()
  await expect(card(page)).toContainText('Secrets or env file')
  await expect(ship(page)).toBeDisabled()
})

test('requesting changes writes to the task and then returns to the session', async ({ page }) => {
  await openWithReady(page)
  await sessionInput(page).fill('Later')
  await card(page).getByRole('button', { name: 'Request changes' }).click()
  const input = reply(page).getByRole('textbox', { name: 'Message to agent' })
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('placeholder', 'Say what should change…')
  await reply(page).getByRole('button', { name: 'Message session instead' }).click()
  await expect(sessionInput(page)).toHaveValue('Later')
  await expect(card(page)).toBeVisible()
  await card(page).getByRole('button', { name: 'Request changes' }).click()
  await input.fill('Keep the old spacing')
  await input.press('Enter')
  await expect.poll(() => sent(page)).toEqual([{ taskId: 'review', message: 'Keep the old spacing' }])
  await expect(card(page)).toHaveCount(0)
  await patch(page, 'review', { status: 'succeeded', deliveryStatus: 'reviewable', endedAt: 500 })
  await expect(page.getByRole('button', { name: /1 needs you/ })).toBeVisible()
  await expect(sessionInput(page)).toHaveValue('Later')
})

test('a note on the diff is sent to the task', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openWithReady(page)
  await card(page).getByRole('button', { name: 'Review changes' }).click()
  await expect(changes(page).getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    await useStore.getState().addComment({ taskId: 'review', file: 'src/sidebar.ts', side: 'additions', lineNumber: 1, body: 'Rename this' })
  })
  await expect(reply(page).getByRole('list', { name: 'Notes for the agent' })).toContainText('Rename this')
  await reply(page).getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => sent(page)).toEqual([{ taskId: 'review', message: 'Address the notes on the diff.' }])
})

test('a narrow window shows the changes above the card', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await openWithReady(page)
  await card(page).getByRole('button', { name: 'Review changes' }).click()
  await expect(changes(page).getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
  await expect(ship(page)).toBeInViewport({ ratio: 1 })
  await expect(ship(page)).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.screenshot({ path: info.outputPath('narrow-review.png') })
  await page.keyboard.press('Escape')
  await expect(changes(page)).toHaveCount(0)
  await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()
})

test('a question moves ahead of a ready task unless it is being reviewed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openWithReady(page)
  await expect(card(page)).toContainText('Ready to ship')
  await patch(page, 'running', question)
  await expect(card(page)).toContainText('Keep the old cookie name?')
  await card(page).getByRole('button', { name: 'Next request' }).click()
  await expect(card(page)).toContainText('Ready to ship')
  await card(page).getByRole('button', { name: 'Review changes' }).click()
  await patch(page, 'running', { ...question, status: 'running', factoryRun: undefined })
  await patch(page, 'approved', failed)
  await expect(card(page)).toContainText('Needs you 2 of 2')
  await expect(card(page)).toContainText('Ready to ship')
  await expect(changes(page)).toBeVisible()
})

const decision = {
  id: 'db', title: 'Which database should the cache use?', context: 'Both pass the **same** tests.', askedAt: 1, recommended: 0, taskId: 'running',
  options: [{ label: 'SQLite', description: 'No server to run' }, { label: 'Postgres' }]
}
const answerForm = (page: Page) => page.getByRole('form', { name: 'Answer question' })
const pills = (page: Page) => page.getByRole('list', { name: 'Status of this update' })

test('answers a session question by option or in words, and dismisses one', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  await publish(page, 'session-roadmap', { sessionQuestions: [decision, { id: 'name', title: 'What should it be called?', askedAt: 2 }, { id: 'old', title: 'Keep the old cache?', askedAt: 3 }] })
  await expect(card(page)).toContainText('Needs you 1 of 3')
  await expect(card(page).getByRole('listitem').first()).toContainText('Recommended')
  await expect(answerForm(page).getByRole('textbox')).toHaveAttribute('placeholder', 'Or type your own answer…')
  await page.screenshot({ path: info.outputPath('decision.png') })
  await card(page).getByRole('button', { name: /SQLite/ }).click()
  await expect.poll(() => sent(page)).toEqual([{ taskId: 'session-roadmap', message: 'SQLite', questionId: 'db' }])
  await expect(card(page)).toContainText('What should it be called?')
  await answerForm(page).getByRole('textbox').fill('Fern')
  await answerForm(page).getByRole('textbox').press('Enter')
  await expect.poll(async () => (await sent(page)).at(-1)).toMatchObject({ taskId: 'session-roadmap', message: 'Fern', questionId: 'name' })
  await expect(card(page)).toContainText('Keep the old cache?')
  await card(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(card(page)).toHaveCount(0)
  await expect(sessionInput(page)).toBeVisible()
})

test('a failed answer keeps the question open', async ({ page }) => {
  await open(page, '&steerFailure')
  await patch(page, 'session-roadmap', { sessionQuestions: [decision] })
  await card(page).getByRole('button', { name: /Postgres/ }).click()
  await expect(card(page).getByRole('alert')).toContainText('The agent rejected steering')
  await expect(card(page)).toContainText('Which database')
})

test('old messages show what happened to their tasks and questions', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openWithReady(page)
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const ts = Date.now()
    const base = { taskId: 'session-roadmap', ts }
    useStore.getState().applyEvents([
      { ...base, id: 'notice', sequence: 9001, stream: 'system', kind: 'delivery', category: 'system', text: 'Anvil (task update):\nTask "Review sidebar changes" (task review) ended. Its report:\nDone' },
      { ...base, id: 'report', sequence: 9002, ts: ts + 10, stream: 'stdout', kind: 'output', category: 'message', text: 'The sidebar is ready. One choice is open.' }
    ])
  })
  await patch(page, 'session-roadmap', { sessionQuestions: [{ ...decision, askedAt: Date.now() }] })
  await expect(pills(page)).toContainText('Ready for review')
  await expect(pills(page)).toContainText('Needs your answer')
  await card(page).getByRole('button', { name: 'Close requests' }).click()
  await pills(page).getByRole('button', { name: /Review sidebar changes/ }).click()
  await expect(card(page)).toContainText('Ready to ship')
  await page.screenshot({ path: info.outputPath('pills.png') })
  await patch(page, 'review', { deliveryStatus: 'approved' })
  await patch(page, 'session-roadmap', { sessionQuestions: [{ ...decision, askedAt: Date.now(), closedAt: Date.now(), answer: 'SQLite' }] })
  await expect(pills(page)).toContainText('Shipped')
  await expect(pills(page)).toContainText('SQLite')
  await expect(pills(page).getByRole('button')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('settled.png') })
})
