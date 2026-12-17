import { expect, test } from '@playwright/test'
import { chooseProject, restoreComposerSelection } from './composer-setup'

const fixture = '/tests/e2e/fixture/'

test.beforeEach(async ({ page }) => { await restoreComposerSelection(page) })

test('Sessions opens a named session and Tasks returns to the standalone composer', async ({ page }) => {
  await page.goto(fixture)
  const sidebar = page.locator('aside[aria-label="Task sidebar"]')
  await sidebar.getByRole('button', { name: 'New session' }).click()
  const dialog = page.getByRole('dialog', { name: 'New session' })
  const name = dialog.getByRole('textbox', { name: 'Session name' })
  await expect(name).toBeFocused()
  await name.fill('  Release planning  ')
  await chooseProject(dialog.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  await expect(dialog.getByText('Machine', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /^Model:/ })).toBeVisible()
  await name.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(sidebar.getByRole('button', { name: 'Open session: Release planning', exact: true })).toHaveAttribute('aria-current', 'page')
  await sidebar.getByRole('button', { name: 'New task', exact: true }).click()
  const prompt = page.getByRole('textbox', { name: 'Task prompt' })
  await expect(prompt).toBeFocused()
  await prompt.fill('Start from the default base')
  await prompt.press('Enter')
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.length)).toBe(2)
  const starts = await page.evaluate(() => window.composerTest.starts)
  expect(starts[0]).toMatchObject({ kind: 'session', prompt: '', runTitle: 'Release planning', agentId: 'codex', model: 'gpt-5' })
  expect(starts[1]).toMatchObject({ prompt: 'Start from the default base', projectId: 'project-1' })
  expect(starts[1]).not.toHaveProperty('parentTaskId')
})

test('cancel leaves the task draft intact', async ({ page }) => {
  await page.goto(fixture)
  const prompt = page.getByRole('textbox', { name: 'Task prompt' })
  await prompt.fill('Unsent task')
  await page.getByRole('button', { name: 'New session', exact: true }).click()
  await page.getByLabel('Session name').fill('Draft session')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(prompt).toHaveValue('Unsent task')
  expect(await page.evaluate(() => window.composerTest.starts)).toHaveLength(0)
})

test('the session modal fits a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 })
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('button', { name: 'New session', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New session' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Create session' })).toBeInViewport()
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
})
