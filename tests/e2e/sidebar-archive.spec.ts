import { expect, test } from '@playwright/test'

const fixture = '/tests/e2e/fixture/'

test('the Archived list opens a task and unarchives it', async ({ page }) => {
  await page.goto(fixture + '?multiArchived')
  const archived = page.getByRole('region', { name: 'Archived', exact: true })
  const toggle = archived.getByRole('button', { name: 'Archived 2' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(archived.getByRole('listitem')).toHaveCount(0)
  await toggle.click()
  await expect(archived.getByRole('button', { name: /^Open task:/ })).toHaveText([/Trim workbench cache/, /Clean up old logs/])

  await archived.getByRole('button', { name: 'Open task: Clean up old logs' }).click()
  await expect(page.getByText('This task is archived')).toBeVisible()
  await archived.getByRole('button', { name: 'Open task: Clean up old logs' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Unarchive' }).click()
  await expect(archived.getByRole('button', { name: 'Archived 1' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Tasks', exact: true }).getByRole('button', { name: 'Open task: Clean up old logs' })).toBeVisible()
})

test('a long Archived list stays compact', async ({ page }) => {
  await page.goto(fixture + '?manyArchived')
  const archived = page.getByRole('region', { name: 'Archived', exact: true })
  await archived.getByRole('button', { name: 'Archived 61' }).click()
  await expect(archived.getByRole('listitem')).toHaveCount(50)
  await archived.getByRole('button', { name: 'Show more' }).click()
  await expect(archived.getByRole('listitem')).toHaveCount(61)
  const navigation = (await page.getByRole('navigation', { name: 'Sessions and tasks' }).boundingBox())!
  expect((await archived.boundingBox())!.height).toBeLessThan(navigation.height / 2)
})

test('the archive delay defaults to 15 minutes and saves a change', async ({ page }) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const delay = page.getByRole('combobox', { name: 'Archive shipped tasks after' })
  await expect(delay).toHaveValue('15')
  await delay.selectOption('60')
  await expect.poll(() => page.evaluate(async () => (await window.anvil.settings.get()).shippedArchiveMinutes)).toBe(60)
})
