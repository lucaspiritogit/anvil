import { expect, test, type Page } from '@playwright/test'

const openChanges = async (page: Page, scenario: string, extra = ''): Promise<ReturnType<Page['getByRole']>> => {
  await page.goto(`/tests/e2e/fixture/?scenario=output&task=${scenario}&changesStates${extra}`)
  await page.getByRole('tab', { name: /^Changes/ }).click()
  const panel = page.getByRole('region', { name: 'Code changes' })
  await expect(panel).toBeVisible()
  return panel
}

test('a session lists child tasks with changes and opens their Changes', async ({ page }) => {
  const panel = await openChanges(page, 'session-roadmap', '&sessions')
  const children = panel.getByRole('list', { name: 'Child tasks with changes' })
  await expect(children.getByRole('listitem')).toHaveCount(3)
  const review = children.getByRole('button', { name: 'Open changes: Review sidebar changes' })
  await expect(review).toContainText('2 files')
  await expect(review).toContainText('+3')
  await expect(review).toContainText('Ready to ship')
  await review.click()
  await expect(page.getByRole('tab', { name: /^Changes/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('region', { name: 'Code changes' }).getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
})

test('a running task without a diff shows its latest step', async ({ page }) => {
  const panel = await openChanges(page, 'running')
  await expect(panel.getByRole('status')).toContainText('Working')
  await expect(panel.locator('canvas')).toHaveCount(1)
})

test('a finished task without changes says so', async ({ page }) => {
  const panel = await openChanges(page, 'output')
  await expect(panel.getByText('No code changes.')).toBeVisible()
  await expect(panel.getByText('Checked the layout; nothing needed to change.')).toBeVisible()
})

test('a failed task shows its error', async ({ page }) => {
  const panel = await openChanges(page, 'failed')
  await expect(panel.getByRole('alert')).toContainText('Failed')
  await expect(panel.getByRole('alert')).toContainText('provider token expired')
  await expect(panel.getByText('No partial changes.')).toBeVisible()
})

test('a failed task shows its error above the partial diff', async ({ page }) => {
  const panel = await openChanges(page, 'failed-partial')
  await expect(panel.getByRole('alert')).toContainText('tests failed: rounding.spec.ts')
  await expect(panel.getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
  await expect(panel.getByText('No partial changes.')).toHaveCount(0)
  const alertBox = await panel.getByRole('alert').boundingBox()
  const fileBox = await panel.getByRole('region', { name: 'src/sidebar.ts' }).boundingBox()
  expect(alertBox!.y).toBeLessThan(fileBox!.y)
})

test('a paused task with an error shows the failure', async ({ page }) => {
  const panel = await openChanges(page, 'paused')
  await expect(panel.getByRole('alert')).toContainText('Paused')
  await expect(panel.getByRole('alert')).toContainText('Interrupted by app restart')
})

test('a pending task is queued', async ({ page }) => {
  const panel = await openChanges(page, 'queued')
  await expect(panel.getByText('Queued', { exact: true })).toBeVisible()
})
