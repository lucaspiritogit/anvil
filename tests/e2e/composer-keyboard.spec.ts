import { expect, test, type Page } from '@playwright/test'
import { browseProvider, chooseProvider, restoreComposerSelection } from './composer-setup'

const composer = (page: Page) => page.getByRole('form', { name: 'Start a task' })
const prompt = (page: Page) => composer(page).getByRole('textbox', { name: 'Task prompt' })
const send = (page: Page) => composer(page).getByRole('button', { name: 'Send', exact: true })

test.describe(() => {
  test.beforeEach(async ({ page }) => {
    await restoreComposerSelection(page)
    await page.goto('/tests/e2e/fixture/')
    await expect(prompt(page)).toBeVisible()
  })

  test('empty and whitespace drafts do not send or gain an Enter newline', async ({ page }) => {
    for (const draft of ['', '  \n  ']) {
      await prompt(page).fill(draft)
      await expect(send(page)).toBeDisabled()
      await prompt(page).press('Enter')
      await expect(prompt(page)).toHaveValue(draft)
    }
    expect(await page.evaluate(() => window.composerTest.starts)).toEqual([])
  })

  test('IME confirmation and held Enter do not submit', async ({ page }) => {
    await prompt(page).fill('日本語の下書き')
    await expect(send(page)).toBeEnabled()
    await prompt(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await prompt(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229 })
    await prompt(page).dispatchEvent('compositionstart', { data: '語' })
    // Some IMEs omit isComposing on the confirmation keydown.
    await prompt(page).dispatchEvent('keydown', { key: 'Enter' })
    await prompt(page).dispatchEvent('compositionend', { data: '語' })
    await prompt(page).dispatchEvent('keydown', { key: 'Enter', repeat: true })
    await expect(prompt(page)).toHaveValue('日本語の下書き')
    expect(await page.evaluate(() => window.composerTest.starts)).toEqual([])
    await prompt(page).press('Enter')
    await expect.poll(() => page.evaluate(() => window.composerTest.starts.length)).toBe(1)
  })

  for (const shortcut of ['Control+Enter', 'Meta+Enter']) {
    test(`${shortcut} remains a send shortcut`, async ({ page }) => {
      await prompt(page).fill('Compatibility shortcut')
      await expect(send(page)).toBeEnabled()
      await prompt(page).press(shortcut)
      await expect.poll(() => page.evaluate(() => window.composerTest.starts.length)).toBe(1)
    })
  }

  test('Enter stays guarded until a valid provider and model are selected', async ({ page }) => {
    await page.evaluate(() => window.anvil.workspaces.setPreferences('default', {
      composer: { agentId: 'removed-provider', modelsByAgent: { codex: '   ' }, reasoningByAgentModel: {} }
    }))
    await page.reload()
    await prompt(page).fill('Choose my provider first')
    await prompt(page).press('Enter')
    await expect(send(page)).toBeDisabled()
    await browseProvider(composer(page).getByRole('button', { name: /^(Choose a model|Model:)/ }), 'codex')
    await page.keyboard.press('Escape')
    const options = page.getByRole('group', { name: 'Task options', exact: true })
    if (await options.isVisible()) await page.keyboard.press('Escape')
    await prompt(page).press('Enter')
    await expect(send(page)).toBeDisabled()
    await expect(prompt(page)).toHaveValue('Choose my provider first')
    expect(await page.evaluate(() => window.composerTest.starts)).toEqual([])
  })

  test('Enter waits for the selected provider model catalogue', async ({ page }) => {
    await page.evaluate(() => {
      const models = window.anvil.agents.models
      window.anvil.agents.models = async (agentId) => {
        await new Promise<void>((resolve) => window.addEventListener('fixture:models-ready', () => resolve(), { once: true }))
        return models(agentId)
      }
    })
    await prompt(page).fill('Wait for models')
    await chooseProvider(composer(page).getByRole('button', { name: /^(Choose a model|Model:)/ }), 'opencode')
    const options = page.getByRole('group', { name: 'Task options', exact: true })
    if (await options.isVisible()) await page.keyboard.press('Escape')
    await expect(send(page)).toBeDisabled()
    await prompt(page).press('Enter')
    await expect(prompt(page)).toHaveValue('Wait for models')
    expect(await page.evaluate(() => window.composerTest.starts)).toEqual([])
    await page.evaluate(() => window.dispatchEvent(new Event('fixture:models-ready')))
    await expect(send(page)).toBeEnabled()
    await prompt(page).press('Enter')
    await expect.poll(() => page.evaluate(() => window.composerTest.starts.length)).toBe(1)
  })
})
