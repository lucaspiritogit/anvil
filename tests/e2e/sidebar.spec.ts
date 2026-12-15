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

test('the sidebar has an icon-only + button, quiet search and / focuses search without stealing typing', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const search = sidebar.getByRole('searchbox', { name: 'Search tasks' })
  const sessionsNav = sidebar.getByRole('navigation', { name: 'Sessions and tasks' })
  const newTask = sidebar.getByRole('button', { name: 'New task', exact: true })
  await expect(newTask).toHaveText('')
  await expect(newTask).toHaveAttribute('title', 'New task')
  await expect(sessionsNav.getByRole('button', { name: 'New session' })).toBeVisible()
  await expect(sessionsNav.getByText('Long-lived chats that start tasks for you.')).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Open terminal', exact: true })).toHaveCount(0)
  await expect(sidebar.getByText(/navigate/)).toHaveCount(0)

  await expect(search).not.toHaveAttribute('placeholder')
  await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(search).toHaveCSS('border-top-width', '0px')

  await page.locator('body').click({ position: { x: 600, y: 20 } })
  await page.keyboard.press('/')
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await page.keyboard.type('a/b')
  await expect(search).toHaveValue('a/b')
  await expect(sidebar.getByRole('button', { name: 'Clear search' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(search).not.toBeFocused()

  await newTask.click()
  await expect(page.getByRole('form', { name: 'Start a task' })).toBeVisible()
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

test('sessions nest their tasks, collapse with a needs-you badge, and scope the board', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('anvil-task-seen-at', JSON.stringify({ 'session-notes': Date.now(), approved: Date.now() }))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${fixture}?sessions`)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const nav = sidebar.getByRole('navigation', { name: 'Sessions and tasks' })
  const sessions = nav.getByRole('region', { name: 'Sessions' })
  const standalone = nav.getByRole('region', { name: 'Standalone tasks' })
  const boardTask = (title: string) => page.getByRole('main').getByRole('button', { name: `Open task: ${title}`, exact: true })

  await expect(sessions.getByRole('heading', { name: /Sessions/ })).toBeVisible()
  await expect.poll(() => sessions.locator(':scope > ul > li[data-task-id]').evaluateAll((items) => items.map((item) => item.getAttribute('data-task-id'))))
    .toEqual(['session-roadmap', 'session-notes'])

  const roadmap = sessions.locator('li[data-task-id="session-roadmap"]')
  await expect(roadmap.getByRole('button', { name: 'Open session: Roadmap and triage', exact: true })).toBeVisible()
  await expect(roadmap.locator('[data-session-line]')).toHaveText('Collapse the Done group by default?')
  await expect(sessions.locator('li[data-task-id="session-notes"]')).toContainText('no tasks')
  const children = roadmap.getByRole('list', { name: 'Tasks in Roadmap and triage' })
  for (const title of ['Polish task cards', 'Review sidebar changes', 'Build streaming support']) {
    await expect(children.getByRole('button', { name: `Open task: ${title}`, exact: true })).toBeVisible()
  }
  await expect(standalone.getByRole('button', { name: 'Open task: Layout test task', exact: true })).toBeVisible()
  await expect(standalone.getByRole('img', { name: /^Standalone task · / }).first()).toBeVisible()
  await expect(roadmap.getByRole('img', { name: /^Session · / })).toBeVisible()

  await roadmap.hover()
  await expect(roadmap.getByRole('button', { name: 'Archive session: Roadmap and triage' })).toHaveAttribute('title', 'Archive session')

  await roadmap.getByRole('button', { name: 'Collapse tasks in Roadmap and triage' }).click()
  await expect(children).toHaveCount(0)
  await expect(roadmap.locator('[data-attention-badge]')).toHaveText('1')
  await roadmap.getByRole('button', { name: 'Expand tasks in Roadmap and triage' }).click()
  await expect(children).toBeVisible()
  await expect(roadmap.locator('[data-attention-badge]')).toHaveCount(0)

  const scope = roadmap.getByRole('button', { name: 'Show tasks started by Roadmap and triage on the board' })
  await expect(scope).toHaveAttribute('aria-pressed', 'false')
  await scope.click()
  const chip = page.getByRole('button', { name: 'Showing tasks started by Roadmap and triage. Show all tasks.' })
  await expect(chip).toHaveText('from Roadmap and triage')
  for (const title of ['Polish task cards', 'Review sidebar changes', 'Build streaming support']) await expect(boardTask(title)).toBeVisible()
  await expect(boardTask('Layout test task')).toHaveCount(0)
  await expect(roadmap.getByRole('button', { name: 'Show all tasks on the board' })).toHaveAttribute('aria-pressed', 'true')
  await chip.click()
  await expect(chip).toHaveCount(0)

  await sidebar.getByRole('tab', { name: /Needs you/ }).click()
  await expect(standalone.getByRole('button', { name: 'Open task: Retry provider setup', exact: true })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Open task: Polish task cards', exact: true })).toHaveCount(0)
  await sidebar.getByRole('tab', { name: /All/ }).click()

  await sidebar.getByRole('searchbox', { name: 'Search tasks' }).fill('release notes')
  await expect(sessions.locator(':scope > ul > li[data-task-id]')).toHaveCount(1)
  await expect(standalone.getByText('No standalone tasks match.')).toBeVisible()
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
