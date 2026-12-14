import { expect, test, type Page } from '@playwright/test'
import { chooseProject, chooseProvider, restoreComposerSelection } from './composer-setup'

async function openComposer(page: Page) {
  await restoreComposerSelection(page)
  await page.addInitScript(() => localStorage.setItem('anvil.composerCheckoutMode', 'worktree'))
  await page.goto('/tests/e2e/fixture/')
  await page.evaluate(() => {
    window.slashCommandTest.commands = {
      codex: [
        { name: 'review', description: 'Review the current diff for bugs and regressions in every changed file', source: 'project', kind: 'skill', insertText: '$review' },
        { name: 'deploy', description: 'Ship to staging', source: 'user', kind: 'command', insertText: '/prompts:deploy' }
      ],
      opencode: [{ name: 'explain', description: 'Explain code', source: 'agent', kind: 'command', insertText: '/explain' }]
    }
  })
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'work', 'Workbench')
  const composer = page.getByTestId('project-overview').getByRole('form', { name: 'Start a task' })
  return { composer, prompt: composer.getByRole('textbox', { name: 'Task prompt' }), list: composer.getByRole('listbox', { name: 'Slash commands' }) }
}

test('slash picker lists settings and agent skills, filters and inserts a skill', async ({ page }, testInfo) => {
  const { composer, prompt, list } = await openComposer(page)
  await prompt.pressSequentially('/')
  await expect(list.getByRole('group', { name: 'Settings' }).getByRole('option', { name: '/verify', exact: true })).toBeVisible()
  await expect(list.getByRole('group', { name: 'Skills & commands' }).getByRole('option', { name: '$review', exact: true })).toBeVisible()
  await expect(prompt).toHaveAttribute('aria-expanded', 'true')
  await page.screenshot({ path: testInfo.outputPath('slash-picker.png') })
  expect(await page.evaluate(() => window.slashCommandTest.calls.at(-1))).toEqual({ agentId: 'codex', workspaceId: 'default', projectId: 'project-1' })

  await prompt.pressSequentially('revi')
  await expect(list.getByRole('option')).toHaveCount(1)
  await expect(list.getByRole('option', { name: '$review' })).toHaveAttribute('aria-selected', 'true')
  await prompt.press('Tab')
  await expect(prompt).toHaveValue('$review ')
  await expect(list).toHaveCount(0)
  await prompt.pressSequentially('the auth module')
  await expect(prompt).toHaveValue('$review the auth module')

  await prompt.pressSequentially(' /nothing-here')
  await expect(composer.getByText('No matching skills or commands.')).toBeVisible()
  await prompt.press('Escape')
  await expect(list).toHaveCount(0)
  await prompt.fill('')

  await chooseProvider(composer.getByRole('button', { name: /^Model:/ }), 'opencode')
  await prompt.pressSequentially('/expl')
  await expect(list.getByRole('option', { name: '/explain', exact: true })).toBeVisible()
  await expect(list.getByRole('option', { name: '$review' })).toHaveCount(0)
  expect(await page.evaluate(() => window.slashCommandTest.calls.at(-1)?.agentId)).toBe('opencode')
})

test('slash picker settings change composer state and remove the typed token', async ({ page }) => {
  const { composer, prompt, list } = await openComposer(page)
  await prompt.fill('Fix the login form ')
  await prompt.pressSequentially('/veri')
  await list.getByRole('option', { name: '/verify', exact: true }).click()
  await expect(prompt).toHaveValue('Fix the login form ')
  await expect(composer.getByRole('button', { name: 'Workflow: Builder + verifier' })).toBeVisible()

  await prompt.pressSequentially('/local')
  await prompt.press('Enter')
  await expect(prompt).toHaveValue('Fix the login form ')
  await expect(page.getByRole('button', { name: 'Execution location' })).toContainText('Local checkout')
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.length)).toBe(0)

  await prompt.pressSequentially('/sing')
  await prompt.press('Enter')
  await expect(composer.getByRole('button', { name: 'Workflow: Single' })).toBeVisible()
  await prompt.pressSequentially('/model')
  await prompt.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Choose model', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(prompt).toHaveValue('Fix the login form ')
})

test('slash picker shows loading and error states and stays out of the way of file mentions', async ({ page }) => {
  const { composer, prompt, list } = await openComposer(page)
  await page.evaluate(() => { window.slashCommandTest.error = 'Agent is not installed'; window.slashCommandTest.delay = 400 })
  await prompt.pressSequentially('/')
  await expect(composer.getByText('Loading skills and commands…')).toBeVisible()
  await expect(composer.getByRole('alert').filter({ hasText: 'Agent is not installed' })).toBeVisible()
  await page.evaluate(() => { window.slashCommandTest.error = null; window.slashCommandTest.delay = 0 })
  await composer.getByRole('button', { name: 'Refresh' }).click()
  await expect(list.getByRole('option', { name: '$review' })).toBeVisible()
  await prompt.press('Escape')

  await prompt.fill('Inspect @Only')
  await expect(page.getByRole('option', { name: 'workbench/OnlyHere.ts', exact: true })).toBeVisible()
  await expect(list).toHaveCount(0)
  await prompt.press('Enter')
  await expect(prompt).toHaveValue('Inspect @"workbench/OnlyHere.ts" ')
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.length)).toBe(0)
})
