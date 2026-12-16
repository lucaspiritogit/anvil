import { expect, test } from '@playwright/test'
import { chooseProject, restoreComposerSelection } from './composer-setup'

const fixture = '/tests/e2e/fixture/'

test.beforeEach(async ({ page }) => { await restoreComposerSelection(page) })

test('the sidebar + opens a one-line New Task dialog that starts a real task with ⌘↵', async ({ page }) => {
  await page.goto(`${fixture}?sessions`)
  await page.locator('aside[aria-label="Task sidebar"]').getByRole('button', { name: 'New task', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New task' })
  await expect(dialog).toBeVisible()
  expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(860)

  const description = dialog.getByRole('textbox', { name: 'Task description' })
  await expect(description).toBeFocused()
  await expect(description).toHaveAttribute('placeholder', 'What should the agent do?')
  await expect(dialog.getByRole('button', { name: 'Session', exact: true })).toHaveText('Standalone')
  await expect(dialog.getByText('Save for later')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Branch and worktree', exact: true })).toHaveText('Checkout · workspace')
  await chooseProject(dialog.getByRole('button', { name: 'Project', exact: true }), 'anv', 'Anvil')
  await expect(dialog.getByRole('button', { name: 'Project', exact: true })).toHaveText('Anvil')
  await expect(description).toBeVisible()

  const start = dialog.getByRole('button', { name: 'Start task', exact: true })
  await expect(start).toBeDisabled()
  await expect(start).toHaveText('')
  await expect(start).toHaveCSS('border-top-left-radius', '10px')

  const controls = dialog.getByTestId('new-task-controls')
  const tops = await controls.locator(':scope > button:visible, :scope > div, :scope > span').evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2)))
  expect(new Set(tops).size).toBe(1)

  const checkout = dialog.getByRole('button', { name: 'Branch and worktree', exact: true })
  await expect(checkout).toHaveText('Worktree · main')
  await checkout.click()
  await page.getByRole('dialog', { name: 'Choose branch or worktree' }).getByRole('button', { name: 'Worktree · current branch', exact: true }).click()
  await expect(checkout).toHaveText('Worktree · current branch')

  await dialog.getByRole('button', { name: 'Session', exact: true }).click()
  await page.getByRole('dialog', { name: 'Choose session' }).getByRole('button', { name: 'Roadmap and triage', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Session', exact: true })).toHaveText('Roadmap and triage')

  await description.fill('Add a dialog test')
  await expect(start).toBeEnabled()
  await description.press('ControlOrMeta+Enter')
  await expect(dialog).toHaveCount(0)
  const starts = await page.evaluate(() => window.composerTest.starts)
  expect(starts.at(-1)).toMatchObject({ prompt: 'Add a dialog test', parentTaskId: 'session-roadmap', checkoutMode: 'worktree', agentId: 'codex', model: 'gpt-5' })
  expect(starts.at(-1)).not.toHaveProperty('startBase')
})

test('Esc closes the New Task dialog and the default worktree starts from the default base', async ({ page }) => {
  await page.goto(fixture)
  const newTask = page.locator('aside[aria-label="Task sidebar"]').getByRole('button', { name: 'New task', exact: true })
  await newTask.click()
  const dialog = page.getByRole('dialog', { name: 'New task' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await newTask.click()
  await chooseProject(dialog.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  await dialog.getByRole('textbox', { name: 'Task description' }).fill('Start from the default base')
  await dialog.getByRole('button', { name: 'Start task', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const starts = await page.evaluate(() => window.composerTest.starts)
  expect(starts.at(-1)).toMatchObject({ prompt: 'Start from the default base', checkoutMode: 'worktree', startBase: 'refs/remotes/origin/main', projectId: 'project-1' })
  expect(starts.at(-1)).not.toHaveProperty('parentTaskId')
})

test('the New Task controls stay on one line in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 600 })
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.locator('aside[aria-label="Task sidebar"]').getByRole('button', { name: 'New task', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New task' })
  await expect(dialog).toBeVisible()
  const controls = dialog.getByTestId('new-task-controls')
  const box = (await controls.boundingBox())!
  expect(box.height).toBeLessThanOrEqual(52)
  const start = (await dialog.getByRole('button', { name: 'Start task', exact: true }).boundingBox())!
  expect(start.x + start.width).toBeLessThanOrEqual(box.x + box.width)
})
