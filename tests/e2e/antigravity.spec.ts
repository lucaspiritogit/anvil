import { expect, test } from '@playwright/test'

test('Antigravity account row signs in through the terminal with a pasted code', async ({ page }, testInfo) => {
  await page.goto('/tests/e2e/fixture/?workspaces&antigravity')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Providers', exact: true }).click()
  const row = page.getByRole('region', { name: 'Antigravity account for Default', exact: true })
  await expect(row.getByRole('status')).toHaveText('Signed out')
  await row.getByRole('button', { name: 'Connect Antigravity for Default', exact: true }).click()
  await expect(row.locator('[data-terminal-session] canvas')).toBeVisible()
  await expect(row.getByText('paste the code below', { exact: false })).toBeVisible()
  await row.getByLabel('Antigravity sign-in code').fill('4/fixture-code')
  await page.screenshot({ path: testInfo.outputPath('antigravity-account.png') })
  await row.getByRole('button', { name: 'Send code', exact: true }).click()
  await expect(row.getByText('Code sent to Antigravity.')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:account-complete', {
    detail: { workspaceId: 'default', agentId: 'antigravity', success: true }
  })))
  await expect(row.getByRole('status')).toHaveText('Google account')
  await expect(row.getByRole('button', { name: 'Disconnect Antigravity for Default', exact: true })).toBeVisible()
})

test('Antigravity models are listed with their creators and thinking levels', async ({ page }, testInfo) => {
  await page.goto('/tests/e2e/fixture/?antigravity')
  await page.getByRole('main').getByRole('button', { name: /^(Choose a model|Model:)/ }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Choose model', exact: true })
  await dialog.getByRole('navigation', { name: 'Providers' }).getByRole('button', { name: 'Antigravity', exact: true }).click()
  const models = dialog.getByRole('group', { name: 'Models', exact: true })
  await expect(models.getByRole('button')).toHaveText(['Gemini 3.0 Pro', 'Gemini 3.0 Flash', 'Sonnet 5.0'])
  await expect(models.getByRole('group')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('antigravity-models.png') })
  await models.getByRole('button', { name: 'Gemini 3.0 Pro', exact: true }).click()
  await expect(page.getByRole('main').getByRole('button', { name: 'Model: Gemini 3.0 Pro', exact: true })).toBeVisible()
  await expect(page.getByRole('main').getByRole('button', { name: 'Model: Gemini 3.0 Pro', exact: true }).locator('[data-effort]')).toHaveText('· high')
})

test('a signed-out Antigravity workspace offers to connect instead of an empty model list', async ({ page }, testInfo) => {
  await page.goto('/tests/e2e/fixture/?antigravity=signed-out')
  await page.getByRole('main').getByRole('button', { name: /^(Choose a model|Model:)/ }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Choose model', exact: true })
  await dialog.getByRole('navigation', { name: 'Providers' }).getByRole('button', { name: 'Antigravity', exact: true }).click()
  await expect(dialog.getByText('Antigravity is signed out in this workspace.', { exact: false })).toBeVisible()
  await expect(dialog.getByText('Custom model')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('antigravity-signed-out.png') })
  await dialog.getByRole('button', { name: 'Connect Antigravity', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Antigravity account for Default', exact: true })).toBeVisible()
})
