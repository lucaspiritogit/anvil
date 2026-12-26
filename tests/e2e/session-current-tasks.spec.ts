import { expect, test, type Page } from '@playwright/test'
import type { Task } from '@anvil/protocol/types'

const url = '/tests/e2e/fixture/?scenario=output&sessions&task=session-roadmap'
const run = { id: 'feature', name: 'Feature', revision: '1', stage: 'build' }
const running: Partial<Task> = { status: 'running', deliveryStatus: 'working', endedAt: undefined, factoryRun: run }
const waiting: Partial<Task> = {
  status: 'pending', deliveryStatus: 'unavailable', endedAt: 101,
  factoryRun: { ...run, stage: 'plan', waitingFor: 'Update the sidebar', gateKind: 'approval' }
}
const finished: Partial<Task> = { status: 'succeeded', deliveryStatus: 'approved', endedAt: 102, factoryRun: { ...run, stage: 'end' } }

async function openQuietSession(page: Page): Promise<void> {
  await page.goto(url)
  await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const state = useStore.getState()
    for (const id of ['running', 'review', 'approved']) state.applyTaskDeleted(id)
    const session = state.tasks.find((task) => task.id === 'session-roadmap')!
    state.applyTaskUpdate({ ...session, lastMessage: 'I started the task.' })
  })
}

async function applyChild(page: Page, patch: Partial<Task>): Promise<void> {
  await page.evaluate(async (patch) => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const { applyTaskUpdate, tasks } = useStore.getState()
    const session = tasks.find((task) => task.id === 'session-roadmap')!
    applyTaskUpdate({
      ...session, id: 'live', kind: undefined, parentTaskId: session.id, checkoutMode: 'worktree', branchName: 'anvil/live',
      title: 'Show current tasks', prompt: 'Show current tasks', lastMessage: undefined, startedAt: Date.now(), ...patch
    })
  }, patch)
}

const sessionRow = (page: Page) => page.locator('li[data-task-id="session-roadmap"]')
const overview = (page: Page) => page.getByRole('complementary', { name: 'Session overview' })

test('a collapsed session names a new task and follows it live beside the chat', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('anvil.sidebar.collapsedSessions', '["session-roadmap"]'))
  await page.setViewportSize({ width: 1280, height: 800 })
  await openQuietSession(page)
  const current = sessionRow(page).locator('[data-current-task]')
  const active = overview(page).getByRole('region', { name: 'Active runs' })
  const header = page.getByLabel('Task status', { exact: true })
  await expect(overview(page)).toBeVisible()
  await expect(active).toHaveCount(0)
  await expect(current).toHaveCount(0)

  await applyChild(page, running)
  await expect(sessionRow(page).getByRole('img', { name: 'Session · 1 running' })).toBeVisible()
  await expect(current).toContainText('Show current tasksImplementing')
  await expect(active).toContainText('Feature · build')
  await expect(header).toHaveText('1 running')

  await applyChild(page, waiting)
  await expect(sessionRow(page).getByRole('img', { name: 'Session · 1 waiting for you' })).toBeVisible()
  await expect(current).toContainText('Show current tasksApproval required')
  await expect(active).toContainText('Feature · plan')
  await expect(active).toContainText('Approval required')
  await expect(header).toHaveText('1 waiting')
  await expect(sessionRow(page).getByRole('button', { name: 'Open task: Show current tasks' })).toHaveCount(0)

  await applyChild(page, finished)
  await expect(current).toHaveCount(0)
  await expect(active).toHaveCount(0)
  await expect(header).not.toHaveText(/running|waiting/)
  await expect(sessionRow(page).getByRole('img', { name: /running|waiting/ })).toHaveCount(0)
})

test('a closed overview stays closed when a task starts and after a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openQuietSession(page)
  await overview(page).getByRole('button', { name: 'Close session overview' }).click()
  await applyChild(page, running)
  const toggle = page.getByRole('button', { name: 'Session overview · 1 active' })
  await expect(toggle).toHaveText('1 active')
  await expect(overview(page)).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Current tasks' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: /^Session overview · / })).toBeVisible()
  await expect(overview(page)).toHaveCount(0)
  await page.getByRole('button', { name: /^Session overview · / }).click()
  await expect(overview(page)).toBeVisible()
})

test('a narrow window lists current tasks above the chat and opens them', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await openQuietSession(page)
  const strip = page.getByRole('region', { name: 'Current tasks' })
  await expect(strip).toHaveCount(0)
  await applyChild(page, running)
  await expect(strip).toContainText('Feature · build')
  await expect(strip).toContainText('Implementing')
  await applyChild(page, waiting)
  await expect(strip).toContainText('Feature · plan')
  await expect(strip).toContainText('Approval required')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await applyChild(page, finished)
  await expect(strip).toHaveCount(0)
  await applyChild(page, waiting)
  await strip.getByRole('button', { name: /Show current tasks/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Show current tasks' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeVisible()
})
