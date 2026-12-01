import { expect, test } from '@playwright/test'

const fixture = '/tests/e2e/fixture/'

test('mobile navigation overlays a full-width workspace and supports every dismissal path', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  const workspace = page.locator('main')

  await expect(sidebar).not.toBeInViewport()
  await expect(sidebar).toHaveAttribute('aria-hidden', 'true')
  await expect(openNavigation).toBeVisible()
  await expect(workspace).toHaveCSS('width', '390px')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  await openNavigation.click()
  const closeNavigation = sidebar.getByRole('button', { name: 'Close navigation' })
  await expect(sidebar).toBeVisible()
  await expect(closeNavigation).toBeFocused()
  await expect(page.getByRole('button', { name: 'Dismiss navigation' })).toBeVisible()

  await page.getByRole('button', { name: 'Dismiss navigation' }).click({ position: { x: 380, y: 350 } })
  await expect(sidebar).not.toBeInViewport()
  await expect(openNavigation).toBeFocused()

  await page.keyboard.press('Control+b')
  await expect(sidebar).toBeVisible()
  await expect(closeNavigation).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sidebar).not.toBeInViewport()
  await expect(openNavigation).toBeFocused()

  await page.keyboard.press('Control+b')
  await sidebar.getByRole('button', { name: 'Open task: Polish task cards', exact: true }).click()
  await expect(sidebar).not.toBeInViewport()
  await expect(workspace.getByRole('heading', { name: 'Polish task cards' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('mobile navigation has no project controls and preserves desktop sidebar persistence', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 })
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 700 })
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  await openNavigation.click()
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  await expect(sidebar.getByRole('button', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('button', { name: 'Open task: Layout test task', exact: true })).toBeVisible()
  await sidebar.getByRole('button', { name: 'Close navigation', exact: true }).click()
  await expect(sidebar).not.toBeInViewport()

  await page.setViewportSize({ width: 900, height: 700 })
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
})

test('task updates replace the sidebar status without leaving stale success indicators', async ({ page }) => {
  await page.goto(fixture)
  const task = page.getByRole('button', { name: 'Open task: Build streaming support', exact: true })
  const scenarios = [
    { status: 'succeeded', deliveryStatus: 'reviewable', hasPullRequest: false, label: 'Ready to ship' },
    { status: 'succeeded', deliveryStatus: 'reviewable', hasPullRequest: true, label: 'Open PR' },
    { status: 'succeeded', deliveryStatus: 'approved', hasPullRequest: true, label: 'Shipped' },
    { status: 'running', deliveryStatus: 'approved', hasPullRequest: true, label: 'Working' },
    { status: 'failed', deliveryStatus: 'reviewable', hasPullRequest: true, label: 'Failed' },
    { status: 'succeeded', deliveryStatus: 'failed', hasPullRequest: false, label: 'Failed' },
    { status: 'cancelled', deliveryStatus: 'approved', hasPullRequest: false, label: null },
    { status: 'succeeded', deliveryStatus: 'no_changes', hasPullRequest: false, label: 'Ready to ship' }
  ] as const
  await expect(task.getByRole('img', { name: 'Working', exact: true })).toBeVisible()
  for (const scenario of scenarios) {
    await page.evaluate(async ({ status, deliveryStatus, hasPullRequest }) => {
      const current = (await window.anvil.tasks.list()).find((task) => task.id === 'running')!
      window.dispatchEvent(new CustomEvent('fixture:task-updated', { detail: {
        ...current, status, deliveryStatus,
        pullRequest: hasPullRequest ? { number: 42, url: 'https://github.com/developer/anvil/pull/42' } : undefined
      } }))
    }, scenario)
    if (scenario.label) {
      await expect(task.getByRole('img', { name: scenario.label, exact: true })).toBeVisible()
      await expect(task.getByRole('img')).toHaveCount(1)
    } else {
      await expect(task.getByRole('img')).toHaveCount(0)
    }
    if (scenario.label === 'Open PR') {
      await expect(task.getByRole('img', { name: 'Open PR', exact: true }).locator('path')).toHaveAttribute('d', /M15 6C12\.6131/)
    }
  }
  await task.click()
  await expect(task.getByRole('img', { name: 'Done', exact: true })).toBeVisible()
})

test('search filters active and settled tasks by title, project, or branch', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.getByRole('complementary')
  await sidebar.getByRole('searchbox', { name: 'Search tasks' }).fill('polish')
  await expect(sidebar.getByRole('button', { name: 'Open task: Polish task cards', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Open task: Build streaming support', exact: true })).toHaveCount(0)
  await sidebar.getByRole('searchbox').fill('Workbench')
  await expect(sidebar.getByRole('button', { name: 'Open task: Layout test task', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Open task: Polish task cards', exact: true })).toHaveCount(0)
  await sidebar.getByRole('searchbox').fill('anvil/polish-task-cards')
  await expect(sidebar.getByRole('button', { name: 'Open task: Polish task cards', exact: true })).toBeVisible()
  await sidebar.getByRole('searchbox').fill('old logs')
  await expect(sidebar.getByRole('button', { name: 'Open task: Clean up old logs', exact: true })).toBeVisible()
  await sidebar.getByRole('searchbox').fill('nothing matches')
  await expect(sidebar.getByText('No matching tasks.')).toBeVisible()
  await sidebar.getByRole('button', { name: 'Clear search' }).click()
  await expect(sidebar.getByRole('button', { name: 'Open task: Build streaming support', exact: true })).toBeVisible()
})

test('settlement failure preserves the task and reports an error', async ({ page }) => {
  await page.goto(`${fixture}?settleFailure=1`)
  const task = page.getByRole('button', { name: 'Open task: Polish task cards', exact: true })
  await task.hover()
  await page.getByRole('button', { name: 'Archive task: Polish task cards', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Settlement failed for testing')
  await expect(task).toBeVisible()
})

test('large project collections do not add controls or overflow to the sidebar', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 600, height: 700 })
  await page.goto(fixture + '?manyProjects')
  await page.getByRole('button', { name: 'Open navigation' }).click()
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  await expect(sidebar.getByRole('button', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('button', { name: 'Open task: Layout test task', exact: true })).toBeVisible()
  expect(await sidebar.evaluate((element) => element.scrollWidth === element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('sidebar-workspace-wide.png') })
})

test('New Task shows its shortcut and / focuses search without stealing typing', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const search = sidebar.getByRole('searchbox', { name: 'Search tasks' })
  await expect(sidebar.getByRole('button', { name: 'New task' }).locator('kbd')).toHaveText(/N$/)
  await expect(sidebar.getByRole('button', { name: 'Open terminal', exact: true })).toHaveCount(0)

  await page.locator('body').click({ position: { x: 600, y: 20 } })
  await page.keyboard.press('/')
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await page.keyboard.type('a/b')
  await expect(search).toHaveValue('a/b')
  await expect(sidebar.getByRole('button', { name: 'Clear search' })).toBeVisible()
})
