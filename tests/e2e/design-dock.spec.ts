import { expect, test, type Page } from '@playwright/test'

async function openDesign(page: Page) {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  const dock = page.getByRole('complementary', { name: 'Design agent' })
  await dock.getByRole('button', { name: /^(Choose a model|Model:)/ }).click()
  await page.getByRole('dialog', { name: 'Choose model', exact: true }).getByRole('group', { name: 'Models', exact: true }).getByRole('button').first().click()
  await expect(dock.getByRole('button', { name: /^Model:/ })).toBeVisible()
  return dock
}

const lastPrompt = (page: Page) => page.evaluate(() => window.composerTest.starts.at(-1)?.prompt)

test('the bar under a selected frame starts a chat that targets that frame', async ({ page }) => {
  await openDesign(page)
  await expect(page.getByRole('form', { name: 'Ask for a change to Home' })).toHaveCount(0)
  await page.locator('main button[aria-pressed]', { hasText: 'Home' }).click()
  const bar = page.getByRole('form', { name: 'Ask for a change to Home' })
  await bar.getByRole('textbox').fill('Tighten the heading')
  await bar.getByRole('textbox').press('Enter')
  await expect.poll(() => lastPrompt(page)).toBe('Target frame on the canvas:\n- Frame Home (home)\n\nTighten the heading')
  await expect(bar.getByRole('textbox')).toHaveValue('')
})

test('the dock composer sends the chosen deliverable with the prompt', async ({ page }) => {
  const dock = await openDesign(page)
  await dock.getByRole('group', { name: 'What to make' }).getByRole('button', { name: 'Logo', exact: true }).click()
  const input = dock.getByRole('textbox', { name: 'Message the design agent' })
  await expect(input).toHaveAttribute('placeholder', /mark/)
  await input.fill('A wave that reads as a T')
  await input.press('Enter')
  await expect.poll(() => lastPrompt(page)).toMatch(/^Deliverable: a logo\..*\n\nA wave that reads as a T$/)
  await expect(input).toHaveValue('')
})
