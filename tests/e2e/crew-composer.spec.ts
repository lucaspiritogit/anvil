import { expect, test } from '@playwright/test'
import { chooseProject, restoreComposerSelection } from './composer-setup'

test('composer starts a builder + verifier crew with the verifiers chosen for this task', async ({ page }, testInfo) => {
  await restoreComposerSelection(page)
  await page.addInitScript(() => localStorage.setItem('anvil.composerCheckoutMode', 'worktree'))
  await page.goto('/tests/e2e/fixture/')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  const composer = page.getByTestId('project-overview').getByRole('form', { name: 'Start a task' })
  const pattern = composer.getByRole('combobox', { name: 'Pattern', exact: true })
  await pattern.click()
  await page.getByRole('option', { name: /Builder \+ verifier/ }).click()
  const verifiers = composer.getByRole('button', { name: 'Crew: 1 agent' })
  await verifiers.click()
  const dialog = page.getByRole('dialog', { name: 'Crew workflow' })
  await dialog.getByRole('combobox', { name: 'Verifier effort', exact: true }).click()
  await page.getByRole('option', { name: 'max', exact: true }).click()
  await dialog.getByRole('button', { name: 'Add verifier' }).click()
  await dialog.getByRole('combobox', { name: 'Verifier 2 agent', exact: true }).click()
  await page.getByRole('option', { name: 'OpenCode', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('crew-workflow-dialog.png') })
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(composer.getByRole('button', { name: 'Crew: 2 agents' })).toBeVisible()
  await composer.getByRole('textbox', { name: 'Task prompt' }).fill('Add a dark mode toggle')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.at(-1)?.crew)).toMatchObject({
    pattern: 'builder-verifier',
    workflow: { roles: { builder: [{ agentId: 'codex', model: 'gpt-5' }], verifier: [{ agentId: 'codex', model: 'gpt-5', reasoningEffort: 'native-max' }, { agentId: 'opencode' }] }, maxRounds: 1 }
  })
})

test('Settings → Crews saves default verifiers and limits', async ({ page }, testInfo) => {
  await restoreComposerSelection(page)
  await page.goto('/tests/e2e/fixture/')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Crews', exact: true }).click()
  await page.getByRole('button', { name: 'Add verifier' }).click()
  await page.getByRole('combobox', { name: 'Verifier agent', exact: true }).click()
  await page.getByRole('option', { name: 'OpenCode', exact: true }).click()
  await page.getByRole('spinbutton', { name: 'Fix rounds' }).fill('2')
  await page.getByRole('checkbox', { name: 'Ask me before starting the pattern triage picks' }).check()
  await page.getByText('triage', { exact: true }).click()
  await expect(page.getByText('# Role: triage')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('settings-crews.png'), fullPage: true })
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
})

test('composer: Auto lets triage pick, with reviewers chosen up front', async ({ page }, testInfo) => {
  await restoreComposerSelection(page)
  await page.addInitScript(() => localStorage.setItem('anvil.composerCheckoutMode', 'worktree'))
  await page.goto('/tests/e2e/fixture/')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  const composer = page.getByTestId('project-overview').getByRole('form', { name: 'Start a task' })
  await composer.getByRole('combobox', { name: 'Pattern', exact: true }).click()
  await expect(page.getByRole('option', { name: /Council of models/ })).toBeVisible()
  await page.getByRole('option', { name: /^Auto/ }).click()
  await composer.getByRole('button', { name: 'Crew: 0 agents' }).click()
  const dialog = page.getByRole('dialog', { name: 'Crew workflow' })
  await dialog.getByRole('button', { name: 'Add reviewer' }).click()
  await dialog.getByRole('button', { name: 'Add reviewer' }).click()
  await dialog.getByRole('combobox', { name: 'Reviewer 2 lens', exact: true }).click()
  await page.getByRole('option', { name: 'UX', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('crew-auto-dialog.png') })
  await dialog.getByRole('button', { name: 'Close' }).click()
  await composer.getByRole('textbox', { name: 'Task prompt' }).fill('Polish the settings page')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.at(-1)?.crew)).toMatchObject({
    pattern: 'auto',
    workflow: { roles: { builder: [{ agentId: 'codex' }], reviewer: [{ lens: 'security' }, { lens: 'ux' }] } }
  })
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

test('composer starts a crew in the current checkout', async ({ page }) => {
  await restoreComposerSelection(page)
  await page.addInitScript(() => localStorage.setItem('anvil.composerCheckoutMode', 'local'))
  await page.goto('/tests/e2e/fixture/')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  const composer = page.getByTestId('project-overview').getByRole('form', { name: 'Start a task' })
  const pattern = composer.getByRole('combobox', { name: 'Pattern', exact: true })
  await expect(pattern).toBeEnabled()
  await pattern.click()
  await page.getByRole('option', { name: /Builder \+ verifier/ }).click()
  await composer.getByRole('textbox', { name: 'Task prompt' }).fill('Add a dark mode toggle')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.at(-1))).toMatchObject({
    checkoutMode: 'local',
    crew: { pattern: 'builder-verifier' }
  })
})
