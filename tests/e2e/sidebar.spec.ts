import { expect, test } from '@playwright/test'
import { chooseProject, restoreComposerSelection } from './composer-setup'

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
  await sidebar.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(sidebar).not.toBeInViewport()
  await expect(workspace.getByRole('heading', { name: 'Board', exact: true })).toBeVisible()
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
  await expect(sidebar.getByRole('button', { name: 'Board', exact: true })).toBeVisible()
  await sidebar.getByRole('button', { name: 'Close navigation', exact: true }).click()
  await expect(sidebar).not.toBeInViewport()

  await page.setViewportSize({ width: 900, height: 700 })
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
})

test('large project collections do not add controls or overflow to the sidebar', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 600, height: 700 })
  await page.goto(fixture + '?manyProjects')
  await page.getByRole('button', { name: 'Open navigation' }).click()
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  await expect(sidebar.getByRole('button', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('button', { name: 'Board', exact: true })).toBeVisible()
  expect(await sidebar.evaluate((element) => element.scrollWidth === element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('sidebar-workspace-wide.png') })
})

test('the Sessions create button is shown and / focuses search without stealing typing', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const search = sidebar.getByRole('searchbox', { name: 'Search tasks' })
  const sessionsNav = sidebar.getByRole('navigation', { name: 'Sessions' })
  await expect(sessionsNav.getByRole('button', { name: 'New session' })).toBeVisible()
  await expect(sessionsNav.getByText('Long-lived chats that start tasks for you.')).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Open terminal', exact: true })).toHaveCount(0)

  await page.locator('body').click({ position: { x: 600, y: 20 } })
  await page.keyboard.press('/')
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await page.keyboard.type('a/b')
  await expect(search).toHaveValue('a/b')
  await expect(sidebar.getByRole('button', { name: 'Clear search' })).toBeVisible()
})

test('the footer shows Board, Analytics and Settings as icon-only buttons', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  for (const name of ['Board', 'Analytics', 'Settings']) {
    await expect(sidebar.getByRole('button', { name, exact: true })).toHaveText('')
    await expect(sidebar.getByRole('button', { name, exact: true }).locator('svg')).toBeVisible()
  }
  await sidebar.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(sidebar.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'Board', exact: true })).toBeVisible()
})

test('sessions show what they last said and open the board scoped to the tasks they started', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('anvil-task-seen-at', JSON.stringify({ 'session-notes': Date.now(), approved: Date.now() }))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${fixture}?sessions`)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const sessions = sidebar.getByRole('navigation', { name: 'Sessions' })
  const boardTask = (title: string) => page.getByRole('button', { name: `Open task: ${title}`, exact: true })

  await expect(sessions.getByRole('heading', { name: 'Sessions' })).toBeVisible()
  await expect(sessions.locator('li[data-task-id]')).toHaveCount(2)
  await expect.poll(() => sessions.locator('li[data-task-id]').evaluateAll((items) => items.map((item) => item.getAttribute('data-task-id'))))
    .toEqual(['session-roadmap', 'session-notes'])

  const roadmap = sessions.locator('li[data-task-id="session-roadmap"]')
  await expect(roadmap.getByRole('button', { name: 'Open session: Roadmap and triage', exact: true })).toBeVisible()
  await expect(roadmap.locator('[data-session-line]')).toHaveText('Collapse the Done group by default?')
  await expect(sessions.locator('li[data-task-id="session-notes"] [data-session-line]')).toHaveText('Drafted notes for 0.9.2. Nothing pending.')
  await roadmap.hover()
  await expect(roadmap.getByRole('button', { name: 'Archive session: Roadmap and triage' })).toHaveAttribute('title', 'Archive session')

  const counts = roadmap.getByRole('button', { name: 'Show only tasks started by Roadmap and triage: 1 working, 1 need you' })
  await expect(counts).toHaveAttribute('aria-pressed', 'false')
  await counts.click()
  const chip = page.getByRole('button', { name: 'Showing tasks started by Roadmap and triage. Show all tasks.' })
  await expect(chip).toHaveText('from Roadmap and triage')
  for (const title of ['Polish task cards', 'Review sidebar changes', 'Build streaming support']) await expect(boardTask(title)).toBeVisible()
  await expect(boardTask('Layout test task')).toHaveCount(0)
  await expect(boardTask('Retry provider setup')).toHaveCount(0)
  await expect(roadmap.getByRole('button', { name: /^Show all tasks: 1 working, 1 need you$/ })).toHaveAttribute('aria-pressed', 'true')

  await chip.click()
  await expect(chip).toHaveCount(0)
  await expect(boardTask('Layout test task')).toBeVisible()
  await expect(counts).toHaveAttribute('aria-pressed', 'false')

  await sidebar.getByRole('searchbox', { name: 'Search tasks' }).fill('release notes')
  await expect(sessions.locator('li[data-task-id]')).toHaveCount(1)
})

test('the Sessions create button starts a session in the current checkout and opens it', async ({ page }) => {
  await restoreComposerSelection(page)
  await page.addInitScript(() => localStorage.setItem('anvil.composerCheckoutMode', 'worktree'))
  await page.goto(fixture)
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const sessions = sidebar.getByRole('navigation', { name: 'Sessions' })
  await expect(page.getByRole('button', { name: 'Execution location' })).toHaveAttribute('aria-description', 'Isolated worktree')

  await sessions.getByRole('button', { name: 'New session' }).click()
  const composer = page.getByRole('form', { name: 'Start a session' })
  await expect(page.getByRole('heading', { name: 'Start a session' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Execution location' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Execution location' })).toHaveAttribute('aria-description', 'Local checkout')

  await composer.getByRole('button', { name: 'Start a task instead' }).click()
  await expect(page.getByRole('form', { name: 'Start a task' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Let’s start building' })).toBeVisible()

  await sessions.getByRole('button', { name: 'New session' }).click()
  await composer.getByRole('textbox', { name: 'Task prompt' }).fill('Plan the release')
  await composer.getByRole('textbox', { name: 'Task prompt' }).press('Enter')
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.map((start) => ({ kind: start.kind, checkoutMode: start.checkoutMode, crew: start.crew }))))
    .toEqual([{ kind: 'session', checkoutMode: 'local', crew: undefined }])
  const started = sessions.getByRole('button', { name: 'Open session: Plan the release', exact: true })
  await expect(started).toHaveAttribute('aria-current', 'page')

  await page.keyboard.press('Control+n')
  await expect(page.getByRole('form', { name: 'Start a task' })).toBeVisible()
})
