import { expect, test } from '@playwright/test'
import { chooseProject, restoreComposerSelection } from './composer-setup'

test.beforeEach(async ({ page }) => {
  await restoreComposerSelection(page)
  await page.addInitScript(() => {
    if (!localStorage.getItem('anvil.composerCheckoutMode')) localStorage.setItem('anvil.composerCheckoutMode', 'local')
  })
})

test('new tasks start in an isolated worktree until the location is changed, and the choice is remembered', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('anvil.composerCheckoutMode'))
  await page.goto('/tests/e2e/fixture/')
  const surface = page.getByTestId('project-overview')
  await chooseProject(surface.getByRole('button', { name: 'Project', exact: true }), 'anvil', 'Anvil')
  const location = surface.getByRole('button', { name: 'Execution location', exact: true })
  await expect(location).toHaveAccessibleDescription('Isolated worktree')
  await expect(surface.getByRole('combobox', { name: 'Task style' })).toHaveCount(0)
  await location.click()
  await page.getByRole('dialog', { name: 'Choose execution location' }).getByRole('button', { name: 'Local checkout', exact: true }).click()
  await expect(location).toHaveAccessibleDescription('Local checkout')
  expect(await page.evaluate(() => localStorage.getItem('anvil.composerCheckoutMode'))).toBe('local')
})

test('project trash action confirms removal and leaves the checkout on disk', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/')
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  const trash = page.getByRole('dialog', { name: 'Choose project' }).getByRole('button', { name: 'Delete Workbench', exact: true })
  await expect(trash.locator('svg')).toBeVisible()
  await trash.click()
  const dialog = page.getByRole('dialog', { name: 'Delete project?' })
  await expect(dialog).toContainText('The project checkout on disk will not be deleted.')
  await dialog.getByRole('button', { name: 'Delete project', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.projects.list()).map((project) => project.name))).not.toContain('Workbench')
})

test('new worktrees use the selected base without switching the local checkout', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/')
  const project = page.getByRole('button', { name: 'Project', exact: true })
  await chooseProject(project, 'workbench', 'Workbench')
  const composer = page.getByRole('form', { name: 'Start a task' })
  const location = page.getByRole('button', { name: 'Execution location', exact: true })
  await location.click()
  await page.getByRole('dialog', { name: 'Choose execution location' }).getByRole('button', { name: 'Isolated worktree', exact: true }).click()
  await expect(location).toHaveAccessibleDescription('Isolated worktree')

  const branch = page.getByRole('button', { name: 'Project branch', exact: true })
  await expect(branch).toHaveAccessibleDescription('starting from origin/main')
  const prompt = composer.getByRole('textbox', { name: 'Task prompt' })
  await prompt.fill('Use an isolated checkout')
  await page.evaluate(() => { window.composerTest.failNextStart = true })
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts[0])).toEqual({
    workspaceId: 'default', projectId: 'project-1', checkoutMode: 'worktree',
    startBase: 'refs/remotes/origin/main', agentId: 'codex', model: 'gpt-5',
    prompt: 'Use an isolated checkout', reasoningEffort: 'high'
  })
  await expect(composer.getByRole('alert')).toHaveText('Task could not be started')
  await expect(prompt).toHaveValue('Use an isolated checkout')
  await branch.click()
  await page.getByRole('dialog', { name: 'Choose worktree base' })
    .getByRole('button', { name: 'main', exact: true }).click()
  await expect(branch).toHaveAccessibleDescription('starting from main')
  expect((await page.evaluate(() => window.anvil.projects.branches('project-1'))).currentBranch).toBe('main')

  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts[1])).toEqual({
    workspaceId: 'default', projectId: 'project-1', checkoutMode: 'worktree',
    startBase: 'refs/heads/main', agentId: 'codex', model: 'gpt-5',
    prompt: 'Use an isolated checkout', reasoningEffort: 'high'
  })
  await expect.poll(async () => (await page.evaluate(() => window.anvil.tasks.list())).find((task) => task.id.startsWith('started-')))
    .toMatchObject({ checkoutMode: 'worktree', startBase: 'refs/heads/main', branchName: expect.stringMatching(/^anvil\//), baseBranch: 'main', cwd: expect.stringMatching(/^\/tmp\/anvil-worktrees\//) })
  expect((await page.evaluate(() => window.anvil.projects.branches('project-1'))).currentBranch).toBe('main')
})

test('checkout choices stay compact and open below their controls', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'workbench', 'Workbench')
  const openBelow = async (name: string, label: string) => {
    const trigger = page.getByRole('button', { name, exact: true })
    await trigger.click()
    const picker = page.getByRole('dialog', { name: label })
    await expect(picker).toBeVisible()
    const bounds = (await picker.boundingBox())!
    const anchor = (await trigger.boundingBox())!
    expect(bounds.y).toBeGreaterThanOrEqual(anchor.y + anchor.height)
    expect(bounds.width).toBeLessThanOrEqual(320)
    expect(bounds.height).toBeLessThan(200)
    await expect(picker.getByRole('searchbox')).toHaveCount(0)
    return picker
  }
  const first = await openBelow('Execution location', 'Choose execution location')
  await page.getByRole('button', { name: 'Execution location' }).click()
  await expect(first).toBeHidden()
  await openBelow('Execution location', 'Choose execution location')
  const local = await openBelow('Project branch', 'Choose local branch')
  await expect(local.getByRole('button', { name: 'task-running' })).toBeDisabled()
  await local.getByRole('button', { name: 'Create branch' }).click()
  await local.getByRole('textbox', { name: 'New branch name' }).fill('new-feature')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Project branch' })).toContainText('new-feature')
  const location = await openBelow('Execution location', 'Choose execution location')
  await location.getByRole('button', { name: 'Isolated worktree' }).click()
  await openBelow('Project branch', 'Choose worktree base')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Project branch' })).toBeFocused()
})
