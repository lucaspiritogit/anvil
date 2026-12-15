import { expect, test, type Locator } from '@playwright/test'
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
    if (scenario.label === 'Ready to ship' || scenario.label === 'Failed') {
      await expect(task.getByText(scenario.label, { exact: true })).toHaveCount(0)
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

test('each container has its own create button and / focuses search without stealing typing', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const search = sidebar.getByRole('searchbox', { name: 'Search tasks' })
  const tasksNav = sidebar.getByRole('navigation', { name: 'Tasks' })
  const sessionsNav = sidebar.getByRole('navigation', { name: 'Sessions' })
  await expect(sidebar.getByRole('button', { name: 'New task' })).toHaveCount(1)
  await expect(tasksNav.getByRole('button', { name: 'New task' }).locator('kbd')).toHaveText(/N$/)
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

const taskOrder = (nav: Locator) => () => nav.locator('ul').first().locator(':scope > li[data-index]').evaluateAll((items) =>
  items
    .map((item) => ({
      id: item.getAttribute('data-task-id') ?? `[${item.getAttribute('data-task-group')}]`,
      index: Number(item.getAttribute('data-index'))
    }))
    .sort((a, b) => a.index - b.index)
    .map((item) => item.id)
)

test('tasks are grouped by what they need across projects without per-project headers or collapse arrows', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const nav = sidebar.getByRole('navigation', { name: 'Tasks' })

  await expect(nav.locator('ul').first().locator(':scope > li[data-task-id]')).toHaveCount(5)
  await expect.poll(taskOrder(nav)).toEqual(['[needs-you]', 'review', 'approved', 'output', 'failed', '[working]', 'running'])
  await expect.poll(() => nav.locator('ul').first().locator(':scope > li[data-index]').evaluateAll((items) => {
    const rows = items
      .sort((a, b) => Number(a.getAttribute('data-index')) - Number(b.getAttribute('data-index')))
      .map((item) => item.getBoundingClientRect())
    return rows.every((row, index) => index === 0 || Math.abs(row.top - rows[index - 1].bottom) < 1)
  })).toBe(true)
  await expect(nav.getByRole('heading')).toHaveText(['Tasks', /^Needs you\s*4$/, /^Working\s*1$/])
  await expect(nav.getByRole('button', { name: 'Open task: Review sidebar changes', exact: true })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Open task: Layout test task', exact: true })).toBeVisible()
  await expect(nav.getByRole('button', { name: /^(Anvil|Workbench)$/i })).toHaveCount(0)
  await expect(nav.getByRole('button', { name: /collapse|expand/i })).toHaveCount(0)

  const expandables = nav.locator('button[aria-expanded]')
  await expect(expandables).toHaveCount(1)
  await expect(expandables.first()).toContainText('Archived')
})

test('ready-to-ship and failed tasks stay in Needs you after opening while finished tasks move to a compact Done group', async ({ page }) => {
  await page.addInitScript(() => {
    const seenAt = Date.now() - 5 * 60 * 1000
    window.localStorage.setItem('anvil-task-seen-at', JSON.stringify({
      approved: seenAt,
      output: seenAt,
      failed: seenAt
    }))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(fixture)
  const nav = page.locator('aside[aria-label="Task sidebar"]').getByRole('navigation', { name: 'Tasks' })
  const order = taskOrder(nav)

  await expect.poll(order).toEqual(['[needs-you]', 'review', 'failed', '[working]', 'running', '[done]', 'approved', 'output'])
  const reviewHeight = (await nav.locator('li[data-task-id="review"]').boundingBox())!.height
  const doneHeight = (await nav.locator('li[data-task-id="approved"]').boundingBox())!.height
  expect(doneHeight).toBeLessThan(reviewHeight)

  await nav.getByRole('button', { name: 'Open task: Review sidebar changes', exact: true }).click()
  await expect(nav.locator('li[data-task-id="review"] button[aria-current="page"]')).toBeVisible()
  await expect.poll(order).toEqual(['[needs-you]', 'review', 'failed', '[working]', 'running', '[done]', 'approved', 'output'])

  await page.evaluate(async () => {
    const current = (await window.anvil.tasks.list()).find((task) => task.id === 'output')!
    window.dispatchEvent(new CustomEvent('fixture:task-updated', {
      detail: { ...current, status: 'succeeded', deliveryStatus: 'reviewable', endedAt: Date.now() - 1000 }
    }))
  })
  await expect.poll(order).toEqual(['[needs-you]', 'output', 'review', 'failed', '[working]', 'running', '[done]', 'approved'])

  await page.evaluate(async () => {
    const current = (await window.anvil.tasks.list()).find((task) => task.id === 'running')!
    window.dispatchEvent(new CustomEvent('fixture:task-updated', {
      detail: { ...current, status: 'succeeded', deliveryStatus: 'approved', endedAt: Date.now() - 500 }
    }))
  })
  await expect.poll(order).toEqual(['[needs-you]', 'running', 'output', 'review', 'failed', '[done]', 'approved'])

  await nav.getByRole('button', { name: 'Open task: Build streaming support', exact: true }).click()
  await expect.poll(order).toEqual(['[needs-you]', 'output', 'review', 'failed', '[done]', 'running', 'approved'])
})

test('sessions are pinned above tasks, show what they last said and scope the task list to what they started', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('anvil-task-seen-at', JSON.stringify({ 'session-notes': Date.now(), approved: Date.now() }))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${fixture}?sessions`)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const sessions = sidebar.getByRole('navigation', { name: 'Sessions' })
  const nav = sidebar.getByRole('navigation', { name: 'Tasks' })
  const taskIds = () => nav.locator('ul').first().locator(':scope > li[data-task-id]').evaluateAll((items) =>
    items.map((item) => item.getAttribute('data-task-id')!).sort())

  await expect(sessions.getByRole('heading', { name: 'Sessions' })).toBeVisible()
  await expect(sessions.locator('li[data-task-id]')).toHaveCount(2)
  await expect.poll(() => sessions.locator('li[data-task-id]').evaluateAll((items) => items.map((item) => item.getAttribute('data-task-id'))))
    .toEqual(['session-roadmap', 'session-notes'])
  expect((await sessions.boundingBox())!.y).toBeLessThan((await nav.boundingBox())!.y)
  await expect(nav.locator('li[data-task-id^="session-"]')).toHaveCount(0)

  const roadmap = sessions.locator('li[data-task-id="session-roadmap"]')
  await expect(roadmap.getByRole('button', { name: 'Open session: Roadmap and triage', exact: true })).toBeVisible()
  await expect(roadmap.locator('[data-session-line]')).toHaveText('Collapse the Done group by default?')
  await expect(sessions.locator('li[data-task-id="session-notes"] [data-session-line]')).toHaveText('Drafted notes for 0.9.2. Nothing pending.')
  await roadmap.hover()
  await expect(roadmap.getByRole('button', { name: 'Archive session: Roadmap and triage' })).toHaveAttribute('title', 'Archive session')

  await expect(nav.locator('li[data-task-id="review"] [data-task-origin]')).toHaveText('↳ Roadmap and triage')
  await expect(nav.locator('li[data-task-id="running"] [data-task-origin]')).toHaveText('↳ Roadmap and triage')
  await expect(nav.locator('li[data-task-id="output"] [data-task-origin]')).toHaveCount(0)
  await expect.poll(taskIds).toEqual(['approved', 'failed', 'output', 'review', 'running'])

  const counts = roadmap.getByRole('button', { name: 'Show only tasks started by Roadmap and triage: 1 working, 1 need you' })
  await expect(counts).toHaveAttribute('aria-pressed', 'false')
  await counts.click()
  const chip = nav.getByRole('button', { name: 'Showing tasks started by Roadmap and triage. Show all tasks.' })
  await expect(chip).toHaveText('from Roadmap and triage')
  await expect.poll(taskIds).toEqual(['approved', 'review', 'running'])
  await expect(roadmap.getByRole('button', { name: /^Show all tasks: 1 working, 1 need you$/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(sessions.locator('li[data-task-id]')).toHaveCount(2)

  await chip.click()
  await expect(chip).toHaveCount(0)
  await expect.poll(taskIds).toEqual(['approved', 'failed', 'output', 'review', 'running'])

  await sidebar.getByRole('searchbox', { name: 'Search tasks' }).fill('release notes')
  await expect(sessions.locator('li[data-task-id]')).toHaveCount(1)
  await expect(nav.getByText('No matching tasks.')).toBeVisible()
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
  await expect(sidebar.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Plan the release/ })).toHaveCount(0)

  await sidebar.getByRole('button', { name: 'New task' }).click()
  await expect(page.getByRole('form', { name: 'Start a task' })).toBeVisible()
})

test('sticky Archived section stays anchored at the bottom, holds cross-project archived tasks, toggles, and auto-expands on search', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 })
  await page.goto(`${fixture}?multiArchived`)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const nav = sidebar.getByRole('navigation', { name: 'Tasks' })
  const archivedSection = nav.locator('section[aria-label="Archived tasks"]')
  const archivedToggle = archivedSection.getByRole('button', { name: /Archived/ })

  await expect(archivedSection).toBeVisible()
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(archivedToggle).toContainText('2')
  await expect(nav.locator('#sidebar-archived-tasks')).toHaveCount(0)

  const navBox = (await nav.boundingBox())!
  const collapsedBox = (await archivedSection.boundingBox())!
  expect(Math.abs((collapsedBox.y + collapsedBox.height) - (navBox.y + navBox.height))).toBeLessThanOrEqual(1)

  await archivedToggle.click()
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'true')
  const archivedOrder = () => nav.locator('#sidebar-archived-tasks li[data-task-id]').evaluateAll((items) =>
    items
      .map((item) => ({ id: item.getAttribute('data-task-id')!, index: Number(item.getAttribute('data-index')) }))
      .sort((a, b) => a.index - b.index)
      .map((item) => item.id)
  )
  await expect.poll(archivedOrder).toEqual(['settled-workbench', 'settled'])
  await expect(archivedSection.getByRole('button', { name: 'Open task: Trim workbench cache', exact: true })).toBeVisible()
  await expect(archivedSection.getByRole('button', { name: 'Open task: Clean up old logs', exact: true })).toBeVisible()

  const expandedBox = (await archivedSection.boundingBox())!
  expect(Math.abs((expandedBox.y + expandedBox.height) - (navBox.y + navBox.height))).toBeLessThanOrEqual(1)

  await archivedToggle.click()
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(nav.locator('#sidebar-archived-tasks')).toHaveCount(0)

  const search = sidebar.getByRole('searchbox', { name: 'Search tasks' })
  await search.fill('workbench cache')
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(archivedToggle).toContainText('1')
  await expect(archivedSection.getByRole('button', { name: 'Open task: Trim workbench cache', exact: true })).toBeVisible()
  await expect(archivedSection.getByRole('button', { name: 'Open task: Clean up old logs', exact: true })).toHaveCount(0)

  await sidebar.getByRole('button', { name: 'Clear search' }).click()
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(archivedToggle).toContainText('2')
})

test('task cards render GitHub repo avatars with monogram fallback and show the dither background only on the selected card', async ({ page }) => {
  const avatarPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
    'base64'
  )
  await page.route('https://avatars.githubusercontent.com/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: avatarPng })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${fixture}?githubAvatars&multiArchived`)

  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const nav = sidebar.getByRole('navigation', { name: 'Tasks' })
  const reviewRow = nav.locator('li[data-task-id="review"]')
  const outputRow = nav.locator('li[data-task-id="output"]')
  const approvedRow = nav.locator('li[data-task-id="approved"]')

  const anvilAvatar = reviewRow.locator('img[data-project-avatar="project-0"]')
  await expect(anvilAvatar).toBeVisible()
  await expect(anvilAvatar).toHaveAttribute('src', 'https://avatars.githubusercontent.com/anvil-org?s=36')
  await expect(anvilAvatar).toHaveAttribute('alt', '')
  await expect(anvilAvatar).toHaveAttribute('aria-hidden', 'true')
  await expect.poll(() => anvilAvatar.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  await expect(reviewRow.getByRole('button', { name: 'Open task: Review sidebar changes', exact: true }).getByRole('img')).toHaveCount(1)

  await expect(outputRow.locator('img[data-project-avatar="project-1"]')).toHaveCount(0)
  const workbenchAvatar = outputRow.locator('span[data-project-avatar="project-1"]')
  await expect(workbenchAvatar).toBeVisible()
  await expect(workbenchAvatar).toHaveText('W')
  await expect(workbenchAvatar).toHaveAttribute('aria-hidden', 'true')

  const archivedSection = nav.locator('section[aria-label="Archived tasks"]')
  await archivedSection.getByRole('button', { name: /Archived/ }).click()
  const archivedAnvilAvatar = archivedSection.locator('li[data-task-id="settled"] img[data-project-avatar="project-0"]')
  await expect(archivedAnvilAvatar).toBeVisible()
  await expect(archivedAnvilAvatar).toHaveAttribute('src', 'https://avatars.githubusercontent.com/anvil-org?s=32')
  const archivedWorkbenchAvatar = archivedSection.locator('li[data-task-id="settled-workbench"] span[data-project-avatar="project-1"]')
  await expect(archivedWorkbenchAvatar).toBeVisible()
  await expect(archivedWorkbenchAvatar).toHaveText('W')

  await expect(sidebar.locator('canvas[data-dither-bg="true"]')).toHaveCount(0)

  await approvedRow.getByRole('button', { name: 'Open task: Polish task cards', exact: true }).click()
  const approvedDither = approvedRow.locator('canvas[data-dither-bg="true"]')
  await expect(approvedDither).toBeVisible()
  await expect(sidebar.locator('canvas[data-dither-bg="true"]')).toHaveCount(1)
  await expect(reviewRow.locator('canvas[data-dither-bg="true"]')).toHaveCount(0)
  await expect(outputRow.locator('canvas[data-dither-bg="true"]')).toHaveCount(0)
  await expect.poll(() => approvedDither.evaluate((canvas: HTMLCanvasElement) => {
    if (canvas.width <= 0 || canvas.height <= 0) return false
    const ctx = canvas.getContext('2d')
    if (!ctx) return false
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 0) return true
    }
    return false
  })).toBe(true)

  await outputRow.getByRole('button', { name: 'Open task: Layout test task', exact: true }).click()
  await expect(outputRow.locator('canvas[data-dither-bg="true"]')).toBeVisible()
  await expect(approvedRow.locator('canvas[data-dither-bg="true"]')).toHaveCount(0)
  await expect(sidebar.locator('canvas[data-dither-bg="true"]')).toHaveCount(1)

  await archivedSection.getByRole('button', { name: 'Open task: Clean up old logs', exact: true }).click()
  await expect(archivedSection.locator('li[data-task-id="settled"] canvas[data-dither-bg="true"]')).toBeVisible()
  await expect(outputRow.locator('canvas[data-dither-bg="true"]')).toHaveCount(0)
  await expect(sidebar.locator('canvas[data-dither-bg="true"]')).toHaveCount(1)
})

test('unarchiving an open session returns it to the active sidebar', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.getByRole('complementary', { name: 'Task sidebar' })
  await sidebar.getByRole('button', { name: /Archived/ }).click()
  const session = sidebar.getByRole('button', { name: 'Open task: Clean up old logs' })
  await session.click()
  await page.getByRole('button', { name: 'Unarchive', exact: true }).click()
  await expect(sidebar.locator('#sidebar-archived-tasks [data-task-id="settled"]')).toHaveCount(0)
  await expect(session).toHaveAttribute('aria-current', 'page')
  await expect(sidebar.getByRole('button', { name: 'Archive task: Clean up old logs' })).toBeAttached()
})

test('archived sidebar rows offer Unarchive on hover and keyboard focus', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.getByRole('complementary', { name: 'Task sidebar' })
  await sidebar.getByRole('button', { name: /Archived/ }).click()
  const session = sidebar.getByRole('button', { name: 'Open task: Clean up old logs' })
  const restore = sidebar.getByRole('button', { name: 'Unarchive task: Clean up old logs' })
  await expect(restore).toHaveCSS('opacity', '0')
  await page.mouse.move(600, 300)
  await session.focus()
  await page.keyboard.press('Tab')
  await expect(restore).toBeFocused()
  await expect(restore).toHaveCSS('opacity', '1')
  await restore.blur()
  await expect(restore).toHaveCSS('opacity', '0')
  await session.hover()
  await expect(restore).toHaveCSS('opacity', '1')
  await restore.click()
  await expect(sidebar.getByRole('button', { name: 'Archive task: Clean up old logs' })).toBeAttached()
  await expect(session).not.toHaveAttribute('aria-current', 'page')
})
