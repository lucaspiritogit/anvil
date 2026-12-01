import { expect, test, type Page } from '@playwright/test'

const fixture = '/tests/e2e/fixture/'
const toggle = (page: Page) => page.getByRole('checkbox', { name: 'Caffeine mode', exact: true })

test('caffeine mode is off by default and saves through the status bar', async ({ page }) => {
  await page.goto(fixture)
  const caffeine = toggle(page)
  await expect(caffeine).not.toBeChecked()
  await caffeine.check()
  await expect(caffeine).toBeChecked()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.settings.get()).caffeineMode)).toBe(true)
  await caffeine.uncheck()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.settings.get()).caffeineMode)).toBe(false)
})

test('failed caffeine write restores confirmed value and retries', async ({ page }) => {
  await page.goto(`${fixture}?settingsControlled`)
  const caffeine = toggle(page)
  await caffeine.check()
  await page.evaluate(() => window.settingsTest.release(true))
  await expect(caffeine).not.toBeChecked()
  await expect(page.getByRole('alert')).toContainText('Could not save Caffeine mode')
  expect(await page.evaluate(async () => (await window.anvil.settings.get()).caffeineMode)).toBe(false)
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(caffeine).toBeChecked()
  await page.evaluate(() => window.settingsTest.release())
  await expect(page.getByRole('alert')).toBeHidden()
  expect(await page.evaluate(async () => (await window.anvil.settings.get()).caffeineMode)).toBe(true)

  // A failed disable must restore true, and retry must send false.
  await caffeine.uncheck()
  await page.evaluate(() => window.settingsTest.release(true))
  await expect(caffeine).toBeChecked()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.evaluate(() => window.settingsTest.release())
  await expect(caffeine).not.toBeChecked()
  expect(await page.evaluate(async () => (await window.anvil.settings.get()).caffeineMode)).toBe(false)
})
