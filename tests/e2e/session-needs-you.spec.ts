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

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(url + query)
  await expect(page.getByRole('form', { name: 'Steer task' })).toBeVisible()
  await page.evaluate(() => {
    const requests: unknown[] = []
    Object.assign(window, { steeringRequests: requests })
    window.addEventListener('fixture:steering', (event) => requests.push((event as CustomEvent).detail))
  })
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
