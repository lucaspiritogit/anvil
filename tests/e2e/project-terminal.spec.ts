import { expect, test, type Page } from '@playwright/test'
import { chooseProject, restoreComposerSelection } from './composer-setup'

async function selectProject(page: Page): Promise<void> {
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'anvil', 'Anvil')
}

test('terminal selection survives a rejected follow-up', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&emptyOutput=1&steering=1&steerFailure=1&platform=linux')
  const input = page.getByRole('textbox', { name: 'Message to agent' })
  await input.fill('Check this')
  await page.keyboard.press('Control+t')
  await page.locator('[data-terminal] canvas:visible').dblclick({ position: { x: 20, y: 7 } })
  await page.getByRole('button', { name: 'Add to composer' }).click()
  await expect(input).toBeFocused()
  await input.press('Enter')
  await expect(page.getByText('The agent rejected steering')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Terminal context' })).toContainText('Project')
  await expect(input).toHaveValue('Check this')
})

test('terminal selection attaches to the draft and can be removed before sending', async ({ page }) => {
  await restoreComposerSelection(page)
  await page.goto('/tests/e2e/fixture/?platform=linux')
  await selectProject(page)
  const prompt = page.getByRole('textbox', { name: 'Task prompt' })
  await prompt.fill('Explain this')
  await page.keyboard.press('Control+t')
  const canvas = page.getByRole('region', { name: 'Project terminal', exact: true }).locator('canvas')
  await expect(canvas).toBeVisible()
  const attach = async () => {
    await canvas.dblclick({ position: { x: 20, y: 7 } })
    await page.getByRole('button', { name: 'Add to composer' }).click()
    await expect(prompt).toBeFocused()
    await expect(prompt).toHaveValue('Explain this')
    await expect(page.getByRole('list', { name: 'Terminal context' })).toContainText('Project')
  }
  await attach()
  await page.getByRole('button', { name: 'Remove terminal selection 1' }).click()
  await expect(page.getByRole('list', { name: 'Terminal context' })).toHaveCount(0)
  await attach()
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts[0]?.prompt)).toBe('Explain this\n\nSelected terminal output:\n~~~text\nProject\n~~~')
})

for (const [platform, modifier] of [['darwin', 'Meta'], ['linux', 'Control']] as const) {
  test(`${modifier}+T and close hide the project terminal without replacing its session`, async ({ page }) => {
    await page.goto(`/tests/e2e/fixture/?platform=${platform}`)
    await expect(page.getByRole('textbox', { name: 'Task prompt' })).toBeVisible()
    await selectProject(page)
    await page.keyboard.press(`${modifier}+t`)
    const panel = page.getByRole('region', { name: 'Project terminal', exact: true })
    await expect(panel).toBeVisible()
    await expect(panel.locator('canvas')).toBeVisible()
    const sessionId = await panel.locator('[data-terminal-session]').getAttribute('data-terminal-session')
    if (!sessionId) throw new Error('Project terminal session was not rendered')
    await page.keyboard.press(`${modifier}+t`)
    await expect(panel).toBeHidden()
    await page.keyboard.press(`${modifier}+t`)
    await expect(panel).toBeVisible()
    await expect(panel.locator(`[data-terminal-session="${sessionId}"]`)).toHaveCount(1)
    expect(await page.evaluate(() => window.terminalTest.creates.map((call) => call.sessionId))).toEqual([sessionId])
    expect(await page.evaluate(() => window.terminalTest.attaches)).toEqual([sessionId])
    await page.getByRole('button', { name: 'Close project terminal' }).click()
    await expect(panel).toBeHidden()
    await page.keyboard.press(`${modifier}+t`)
    await expect(panel).toBeVisible()
    await expect(panel.locator(`[data-terminal-session="${sessionId}"]`)).toHaveCount(1)
    expect(await page.evaluate(() => window.terminalTest.creates.map((call) => call.sessionId))).toEqual([sessionId])
    expect(await page.evaluate(() => window.terminalTest.attaches)).toEqual([sessionId])
    expect(await page.evaluate(() => window.terminalTest.disposes)).toEqual([])
  })
}

test('opening Settings preserves the project terminal session', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/')
  await expect(page.getByRole('textbox', { name: 'Task prompt' })).toBeVisible()
  await selectProject(page)
  await page.keyboard.press('Control+t')
  const panel = page.getByRole('region', { name: 'Project terminal', exact: true })
  await expect(panel.locator('canvas')).toBeVisible()
  const firstSessionId = await panel.locator('[data-terminal-session]').getAttribute('data-terminal-session')
  if (!firstSessionId) throw new Error('First project terminal session was not rendered')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible()
  await expect(page.locator(`[data-terminal-session="${firstSessionId}"]`)).toHaveCount(1)
  await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await expect(panel.locator('canvas')).toBeVisible()
  expect(await page.evaluate(() => window.terminalTest.disposes)).toEqual([])
  expect(await page.evaluate(() => window.terminalTest.creates.map((call) => call.sessionId))).toEqual([firstSessionId])
})

test('terminal launch failure is visible', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/')
  await page.evaluate(() => { window.anvil.terminals.create = async () => { throw new Error('Shell unavailable') } })
  await expect(page.getByRole('textbox', { name: 'Task prompt' })).toBeVisible()
  await selectProject(page)
  await page.keyboard.press('Control+t')
  await expect(page.getByRole('alert')).toContainText('Could not open the project terminal')
})

test('terminal opens as a full-width bottom dock that keeps the composer visible', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/tests/e2e/fixture/')
  await expect(page.getByRole('textbox', { name: 'Task prompt' })).toBeVisible()
  await selectProject(page)
  await page.keyboard.press('Control+t')
  const panel = page.getByRole('region', { name: 'Project terminal', exact: true })
  await expect(panel.locator('canvas')).toBeVisible()
  const box = (await panel.boundingBox())!
  const main = (await page.locator('main').first().boundingBox())!
  const tools = (await page.getByRole('toolbar', { name: 'Workspace tools' }).boundingBox())!
  expect(tools.y + tools.height).toBeLessThanOrEqual(main.y)
  expect(box.y).toBeGreaterThanOrEqual(main.y + main.height)
  expect(Math.round(box.y + box.height)).toBe(712)
  expect(box.width).toBeGreaterThanOrEqual(main.width)
  expect(box.height).toBeGreaterThanOrEqual(120)
  expect(box.height).toBeLessThanOrEqual(720 * 0.7)
  await expect(panel.getByRole('tab', { name: /Workbench|Anvil|project/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('textbox', { name: 'Task prompt' })).toBeInViewport()
  await page.getByRole('button', { name: 'Close project terminal' }).click()
  await expect(page.getByRole('button', { name: 'Open project terminal' })).toHaveAttribute('title', /1 session/)
  await expect(page.getByRole('toolbar', { name: 'Workspace tools' }).getByTestId('terminal-session-badge')).toHaveText('1')
  await expect(page.getByRole('toolbar', { name: 'Workspace tools' })).not.toContainText(/terminal|session|awake/)
  await page.getByRole('button', { name: 'Open project terminal' }).click()
  await expect(panel).toBeVisible()
  await page.getByRole('button', { name: 'Hide project terminal' }).click()
  await expect(panel).toBeHidden()
  await page.keyboard.press('Control+Backquote')
  await expect(panel).toBeVisible()
})

test('the workspace tools stay visible with icon-only controls on the overview and a selected session', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 })
  await page.goto('/tests/e2e/fixture/?sessions')
  const tools = page.getByRole('toolbar', { name: 'Workspace tools' })
  const expectIconOnly = async () => {
    await expect(tools).toBeInViewport()
    await expect(tools).toHaveText('')
    for (const control of await tools.locator('button, label').all()) {
      await expect(control).toHaveAttribute('title', /\S/)
    }
    await expect(tools.getByRole('button', { name: 'Open project terminal' })).toBeVisible()
    await expect(tools.getByRole('checkbox', { name: 'Caffeine mode' })).toBeAttached()
  }
  await expectIconOnly()
  await page.getByRole('button', { name: 'Open session: Roadmap and triage', exact: true }).click()
  await expect(page.getByRole('main')).toContainText('Roadmap and triage')
  await expectIconOnly()
  await tools.getByRole('button', { name: 'Open project terminal' }).click()
  await expect(page.getByRole('region', { name: 'Project terminal', exact: true })).toBeVisible()
  await expect(tools.getByRole('button', { name: 'Hide project terminal' })).toHaveAttribute('aria-pressed', 'true')
})
