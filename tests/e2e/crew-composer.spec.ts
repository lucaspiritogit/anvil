import { expect, test, type Locator, type Page } from '@playwright/test'
import type { CrewDefaults } from '@anvil/protocol/crews'
import { chooseProject, restoreComposerSelection } from './composer-setup'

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

const roles = {
  builder: [{ agentId: 'claude', model: 'crew-model', reasoningEffort: 'high' }],
  reviewer: [{ agentId: 'claude', model: 'crew-model', lens: 'security' }]
}
const workflow = { roles, maxRounds: 2, maxParallelSessions: 4 }
const savedDefaults: Record<string, CrewDefaults> = {
  pattern: { workflow, presets: [], defaultWorkflow: 'council' },
  preset: { workflow, presets: [{ name: 'Compare', pattern: 'best-of-n', workflow }], defaultWorkflow: 'preset:Compare' },
  auto: { workflow, presets: [], defaultWorkflow: 'auto' },
  'single with a reviewer': { workflow, presets: [] }
}

async function openComposer(page: Page, crewDefaults: CrewDefaults) {
  await restoreComposerSelection(page)
  await page.addInitScript(() => localStorage.setItem('anvil.composerCheckoutMode', 'worktree'))
  await page.goto(`/tests/e2e/fixture/?${new URLSearchParams({ composerModel: 'gpt-5', crewDefaults: JSON.stringify(crewDefaults) })}`)
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  const composer = page.getByTestId('project-overview').getByRole('form', { name: 'Start a task' })
  await expect(composer.getByRole('button', { name: /^Model:/ })).toBeVisible()
  expect(await page.evaluate(async () => (await window.anvil.settings.get('default')).crewDefaults)).toEqual(crewDefaults)
  return composer
}

async function send(page: Page, composer: Locator, prompt: string) {
  const count = await page.evaluate(() => window.composerTest.starts.length)
  await composer.getByRole('textbox', { name: 'Task prompt' }).fill(prompt)
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.length)).toBe(count + 1)
  return (await page.evaluate(() => window.composerTest.starts.at(-1)))!
}

for (const [name, defaults] of Object.entries(savedDefaults)) {
  test(`composer never starts a crew with a saved ${name} default`, async ({ page }) => {
    const composer = await openComposer(page, defaults)
    const selected = { agentId: 'codex', model: 'gpt-5', reasoningEffort: 'low', checkoutMode: 'worktree' }

    const plain = await send(page, composer, 'Add a dark mode toggle')
    expect(plain).toMatchObject({ ...selected, prompt: 'Add a dark mode toggle' })
    expect(plain.crew).toBeUndefined()
    expect(plain.factoryId).toBeUndefined()

    await expect(composer.getByRole('textbox', { name: 'Task prompt' })).toHaveValue('')
    await composer.getByRole('combobox', { name: 'Task workflow' }).click()
    await page.getByRole('option', { name: /^Builder/ }).click()
    const factory = await send(page, composer, 'Build an export page')
    expect(factory).toMatchObject({ ...selected, prompt: 'Build an export page', factoryId: 'builder' })
    expect(factory.crew).toBeUndefined()
  })
}

test('composer sends former crew prefixes as ordinary prompt text', async ({ page }) => {
  const composer = await openComposer(page, savedDefaults.pattern)
  for (const prefix of ['/single', '/verify', '/lanes', '/best-of', '/council', '/superteam']) {
    const prompt = `${prefix} Pick a caching strategy`
    const input = await send(page, composer, prompt)
    expect(input).toMatchObject({ prompt, agentId: 'codex', model: 'gpt-5' })
    expect(input.crew).toBeUndefined()
    await expect(composer.getByRole('textbox', { name: 'Task prompt' })).toHaveValue('')
  }
})

test('composer starts sessions as before with a saved crew default', async ({ page }) => {
  const composer = await openComposer(page, savedDefaults.pattern)
  await composer.getByRole('radio', { name: 'Session' }).click()
  const input = await send(page, composer, 'Plan the release')
  expect(input).toMatchObject({ kind: 'session', sessionMode: 'auto', agentId: 'codex', model: 'gpt-5', checkoutMode: 'local', prompt: 'Plan the release' })
  expect(input.crew).toBeUndefined()
})

test('Settings has no Crews section and leaves saved crew defaults alone', async ({ page }) => {
  await openComposer(page, savedDefaults.preset)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const sections = page.getByRole('navigation', { name: 'Settings sections' })
  await expect(sections.getByRole('button', { name: 'Source control', exact: true })).toBeVisible()
  await expect(sections.getByRole('button', { name: 'Crews' })).toHaveCount(0)
  await sections.getByRole('button', { name: 'Display', exact: true }).click()
  await page.getByRole('combobox', { name: 'Font size' }).selectOption('16')
  await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible()
  expect(await page.evaluate(async () => (await window.anvil.settings.get('default')).crewDefaults)).toEqual(savedDefaults.preset)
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
