import { expect, test } from '@playwright/test'

const fixture = '/tests/e2e/fixture/'

test('analytics handles inverted and empty date ranges', async ({ page }) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Analytics', exact: true }).click()
  const tomorrow = await page.evaluate(() => {
    const date = new Date()
    date.setDate(date.getDate() + 1)
    const year = String(date.getFullYear()).padStart(4, '0')
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  })
  await page.getByLabel('Start date').fill(tomorrow)
  await expect(page.getByRole('alert')).toContainText('Start date must not be after end date')
  await expect(page.getByRole('button', { name: 'Previous period' })).toBeDisabled()
  await page.getByRole('button', { name: '7d', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)

  await page.goto(`${fixture}?analyticsEmpty`)
  await page.getByRole('button', { name: 'Analytics', exact: true }).click()
  await expect(page.getByRole('region', { name: 'No activity' })).toContainText('No tasks started during this period')
})
