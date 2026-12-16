import { expect, test } from '@playwright/test'
import { chooseProvider, chooseProject, restoreComposerSelection } from './composer-setup'

for (const checkoutMode of ['local', 'worktree']) {
  test(`composer ignores old workflow selections in a ${checkoutMode} checkout`, async ({ page }) => {
    await restoreComposerSelection(page)
    await page.addInitScript((mode) => {
      localStorage.setItem('anvil.composerCheckoutMode', mode)
      localStorage.setItem('anvil.composerCrewChoice', JSON.stringify({ key: 'builder-verifier' }))
    }, checkoutMode)
    await page.goto('/tests/e2e/fixture/')
    await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
    const composer = page.getByTestId('project-overview').getByRole('form', { name: 'Start a task' })
    await expect(composer.getByRole('button', { name: /^Model:/ })).toBeVisible()
    await expect(composer.getByRole('button', { name: /^(Workflow:|Customize workflow)/ })).toHaveCount(0)
    await composer.getByRole('textbox', { name: 'Task prompt' }).fill('Add a dark mode toggle')
    await composer.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => page.evaluate(() => window.composerTest.starts.at(-1))).toMatchObject({
      checkoutMode, agentId: 'codex', model: 'gpt-5'
    })
    expect(await page.evaluate(() => window.composerTest.starts.at(-1)?.crew)).toBeUndefined()
  })
}

test('Settings → Crews saves default verifiers and limits', async ({ page }, testInfo) => {
  await restoreComposerSelection(page)
  await page.goto('/tests/e2e/fixture/')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Crews', exact: true }).click()
  await page.getByText('Role defaults', { exact: true }).click()
  await page.getByRole('button', { name: 'Add verifier' }).click()
  await chooseProvider(page.getByRole('group', { name: 'Verifier', exact: true }).getByRole('button').first(), 'claude')
  await page.getByText('Execution limits', { exact: false }).first().click()
  await page.getByRole('spinbutton', { name: 'Fix rounds' }).fill('2')
  await page.getByRole('checkbox', { name: 'Ask me before starting the pattern triage picks' }).check()
  await page.getByText('Agent skills', { exact: true }).click()
  await page.getByText('triage', { exact: true }).click()
  await expect(page.getByText('# Role: triage')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('settings-crews.png'), fullPage: true })
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
})

test('composer: a /council prefix picks the pattern for one task and is removed from the prompt', async ({ page }) => {
  await restoreComposerSelection(page)
  await page.addInitScript(() => localStorage.setItem('anvil.composerCheckoutMode', 'worktree'))
  await page.goto('/tests/e2e/fixture/')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  const composer = page.getByTestId('project-overview').getByRole('form', { name: 'Start a task' })
  await composer.getByRole('textbox', { name: 'Task prompt' }).fill('/council Pick a caching strategy')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.at(-1))).toMatchObject({
    prompt: 'Pick a caching strategy',
    crew: { pattern: 'council', workflow: { roles: { seat: [{ agentId: 'codex' }, { agentId: 'codex' }], juror: [{ agentId: 'codex' }] } } }
  })
})

test('Source control settings save the dependency setup for new worktrees', async ({ page }) => {
  await restoreComposerSelection(page)
  await page.goto('/tests/e2e/fixture/')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Source control', exact: true }).click()
  const setup = page.getByRole('textbox', { name: 'Setup command' })
  await expect(setup).toHaveAttribute('placeholder', 'Detected from the lockfile')
  await setup.fill('pnpm install')
  await setup.press('Enter')
  await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible()
  await page.getByText('Install dependencies in new worktrees', { exact: true }).click()
  await expect(setup).toBeDisabled()
})

test('Settings creates, duplicates and removes a default workflow', async ({ page }) => {
  await restoreComposerSelection(page)
  await page.goto('/tests/e2e/fixture/')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Crews', exact: true }).click()
  await page.getByRole('button', { name: /^Best of N/ }).click()
  await page.getByRole('textbox', { name: 'Workflow name' }).fill('Compare')
  await page.getByRole('button', { name: 'Save workflow' }).click()
  const selector = page.getByRole('combobox', { name: 'Default workflow' })
  await selector.click()
  await page.getByRole('option', { name: 'Compare', exact: true }).click()
  await expect(selector).toContainText('Compare')
  await page.getByRole('button', { name: /^Compare Best of N/ }).click()
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click()
  await page.getByRole('button', { name: 'Save workflow' }).click()
  await expect(page.getByRole('button', { name: /^Compare copy/ })).toBeVisible()
  await page.getByRole('button', { name: /^Compare Best of N/ }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(selector).toContainText('Single')
})
