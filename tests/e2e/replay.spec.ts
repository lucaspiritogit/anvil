import { expect, test } from '@playwright/test'

test('replays a local capture and rejects malformed events', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?replay=captured', { waitUntil: 'commit' })
  const upload = page.locator('input[type=file]')
  await upload.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('[{}]') })
  await expect(page.getByRole('alert')).toContainText('Expected a JSON array')
  const event = { ts: 100, taskId: 'task', id: 'first', text: 'Captured output received', category: 'message', kind: 'output', stream: 'stdout' }
  await upload.setInputFiles({ name: 'trace.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([event])) })
  await expect(page.getByText('Captured output received').first()).toBeVisible()
})

for (const [scenario, expected] of [
  ['approval', 'Approve plan'],
  ['factory-revision', 'Changes from original'],
  ['long-task', 'All 200 modules resolved successfully.'],
  ['context-compaction', 'The stale selection comes from the cached project identifier.'],
  ['tool-failure', 'Build exited with code 1']
]) {
  test('replays ' + scenario, async ({ page }) => {
    await page.goto('/tests/e2e/fixture/?replay=' + scenario + '&paused')
    const controls = page.getByRole('banner', { name: 'Replay controls' })
    await controls.getByRole('button', { name: 'Step' }).click()
    await expect(controls.getByText(/^1 \//)).toBeVisible()
    await controls.getByLabel('Speed').selectOption('16')
    await controls.getByRole('button', { name: 'Play' }).click()
    await expect(controls.getByText('Complete')).toBeVisible()
    await expect(page.getByText(expected, { exact: false }).first()).toBeVisible()
    await controls.getByRole('button', { name: 'Restart' }).click()
    await expect(controls.getByText(/^0 \//)).toBeVisible()
  })
}
