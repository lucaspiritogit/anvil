import { expect, test } from '@playwright/test'
import { chooseProject, restoreComposerSelection } from './composer-setup'

const fixture = '/tests/e2e/fixture/'

test('opened work stays in tabs across reloads and closing a tab moves to its neighbour', async ({ page }) => {
  await page.goto(`${fixture}?sessions`)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  const tabs = page.getByRole('navigation', { name: 'Open tabs' })
  await sidebar.getByRole('button', { name: 'Open task: Review sidebar changes' }).click()
  await sidebar.getByRole('button', { name: 'Open session: Roadmap and triage' }).click()
  await expect(tabs.getByRole('button', { name: 'Switch to Roadmap and triage' })).toHaveAttribute('aria-current', 'true')

  await sidebar.getByRole('button', { name: 'Board', exact: true }).click()
  await tabs.getByRole('button', { name: 'Close tab: Board' }).click()
  await expect(page.getByRole('form', { name: 'Start a task' })).toBeVisible()

  await page.reload()
  await tabs.getByRole('button', { name: 'Switch to Roadmap and triage' }).click()
  await tabs.getByRole('button', { name: 'Close tab: Roadmap and triage' }).click()
  await expect(tabs.getByRole('button', { name: 'Switch to Review sidebar changes' })).toHaveAttribute('aria-current', 'true')
  await tabs.getByRole('button', { name: 'Close tab: Review sidebar changes' }).click()
  await expect(page.getByRole('form', { name: 'Start a task' })).toBeVisible()
})

test('the theme choice is kept after a reload', async ({ page }) => {
  const chooseTheme = async (name: string): Promise<void> => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Display', exact: true }).click()
    await page.getByRole('radio', { name }).click()
  }
  await page.goto(fixture)
  await chooseTheme('Light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await chooseTheme('Dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('the composer starts a session in the local checkout and opens it', async ({ page }) => {
  await restoreComposerSelection(page)
  await page.goto(fixture)
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  await page.getByRole('radio', { name: 'Session' }).click()
  await expect(page.getByRole('button', { name: 'Execution location' })).toHaveAttribute('aria-description', 'Local checkout')
  await page.getByRole('textbox', { name: 'Task prompt' }).fill('Plan the release\nStart with the changelog.')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts)).toMatchObject([
    { kind: 'session', checkoutMode: 'local', runTitle: 'Plan the release', prompt: 'Plan the release\nStart with the changelog.' }
  ])
  await expect(page.getByRole('navigation', { name: 'Open tabs' }).getByRole('button', { name: 'Switch to Plan the release' })).toHaveAttribute('aria-current', 'true')
})

test('a session shows its tasks and memory beside the chat', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${fixture}?sessions`)
  await page.getByRole('button', { name: 'Open session: Roadmap and triage' }).click()
  const overview = page.getByRole('complementary', { name: 'Session overview' })
  await expect(overview.getByRole('region', { name: 'Timeline' }).getByRole('button')).toHaveCount(3)
  await overview.getByRole('button', { name: 'Edit memory' }).click()
  await expect(page.getByRole('dialog', { name: 'Session memory' })).toBeVisible()
  await page.keyboard.press('Escape')
  await overview.getByRole('button', { name: 'Go to Review sidebar changes' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Review sidebar changes' })).toBeVisible()
})

test('the model picker stays open to set reasoning and closes on an outside click', async ({ page }) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Choose a model' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose model', exact: true })
  await dialog.getByRole('group', { name: 'Models', exact: true }).getByRole('button').first().click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('slider')).toBeVisible()
  await page.mouse.click(1200, 690)
  await expect(dialog).toHaveCount(0)
})
