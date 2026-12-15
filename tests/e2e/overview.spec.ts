import { expect, test } from '@playwright/test'
import { chooseProject, chooseProvider, restoreComposerSelection } from './composer-setup'

test.beforeEach(async ({ page }) => restoreComposerSelection(page))

const fixture = '/tests/e2e/fixture/'

for (const modifier of ['Meta', 'Control']) {
  test(`${modifier}+Enter dispatches once, while Shift+Enter adds a newline`, async ({ page }) => {
    await page.goto(fixture)
    await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
    const composer = page.getByRole('form', { name: 'Start a task' })
    const prompt = composer.getByRole('textbox')
    await chooseProvider(composer.getByRole('button', { name: /^(Choose a model|Model:)/ }), 'claude')
    await prompt.fill('Build search')
    await prompt.press('Shift+Enter')
    await expect(prompt).toHaveValue('Build search\n')
    await expect(composer).toBeVisible()
    await prompt.press(`${modifier}+Enter`)
    await page.keyboard.press(`${modifier}+Enter`)
    await expect(page.getByTestId('project-overview')).toBeVisible()
    await expect(composer).toBeVisible()
    await page.getByRole('button', { name: 'Board', exact: true }).click()
    await expect(page.getByRole('main').getByRole('button', { name: 'Open task: Build search', exact: true })).toHaveCount(1)
    const startedTasks = await page.evaluate(async () => (await window.anvil.tasks.list()).filter((task) => task.id.startsWith('started-')))
    expect(startedTasks).toHaveLength(1)
    expect(startedTasks[0]).toMatchObject({ projectId: 'project-1', agentId: 'claude', model: 'provider/model' })
  })
}

test('a dispatch failure keeps the draft and lets the user retry', async ({ page }) => {
  await page.goto(`${fixture}?startFailure=1`)
  const composer = page.getByRole('form', { name: 'Start a task' })
  await composer.getByRole('textbox').fill('Keep this draft')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(composer.getByRole('alert')).toHaveText('Task could not be started')
  await expect(composer.getByRole('textbox')).toHaveValue('Keep this draft')
  await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
})

test('the composer shortcut does not steal focus from a deletion confirmation', async ({ page }) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await page.getByRole('main').getByRole('button', { name: 'Open task: Polish task cards', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete task?' })
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await page.keyboard.press('Control+n')
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
})

test('switching projects clears the previous project draft', async ({ page }) => {
  await page.goto(fixture)
  await page.getByRole('textbox', { name: 'Task prompt' }).fill('Only for Anvil')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  await expect(page.getByRole('textbox', { name: 'Task prompt' })).toHaveValue('')
})
