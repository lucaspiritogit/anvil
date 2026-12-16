import { expect, test, type Page } from '@playwright/test'

const fixture = '/tests/e2e/fixture/?scenario=review'

async function openPullRequest(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'More ship actions' }).click()
  await page.getByRole('menuitem', { name: 'Open pull request…' }).click()
}

test('Open PR previews the remote, drafts editable fields, and shows created PR details', async ({ page }, testInfo) => {
  await page.goto(fixture)
  // Ship actions live in the task header, so they are reachable from any panel.
  const ship = page.getByRole('button', { name: /^Ship( to |$)/ })
  const more = page.getByRole('button', { name: 'More ship actions' })
  await expect(ship).toBeEnabled()
  await openPullRequest(page)
  const dialog = page.getByRole('dialog', { name: 'Open PR', exact: true })
  await expect(dialog).toContainText('developer/anvil via origin')
  await expect(dialog).toContainText('as developer')
  await expect(dialog).toContainText('3 commits will be proposed against the remote branch')
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('Handwritten title')
  await dialog.getByRole('textbox', { name: 'Description', exact: true }).fill('Handwritten description')
  await dialog.getByRole('button', { name: 'Generate PR title with Codex' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Codex is writing the title…')
  await expect(dialog.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Improve sidebar review')
  await expect(dialog.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Handwritten description')
  await dialog.getByRole('button', { name: 'Generate PR description with Codex' }).click()
  await expect(dialog.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue(/Improve sidebar spacing/)
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('My edited PR title')
  await page.screenshot({ path: testInfo.outputPath('open-pr.png') })
  await dialog.getByRole('button', { name: 'Open PR', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Opening PR…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  const created = page.getByRole('dialog', { name: 'Pull request created' })
  await expect(created).toContainText('#42 My edited PR title')
  await expect(created).toContainText('anvil/review into main, opened by developer')
  await expect(created.getByRole('link')).toHaveAttribute('href', 'https://github.com/developer/anvil/pull/42')
  await page.screenshot({ path: testInfo.outputPath('created-pr.png') })
  await created.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByLabel('Task status', { exact: true })).toContainText('Open PR')
  await expect(page.getByLabel('Task status', { exact: true })).not.toContainText('Ready to ship')
  await expect(page.getByLabel('Task status', { exact: true }).getByText('Open PR', { exact: true })).toHaveCSS('color', 'rgb(95, 211, 138)')
  await expect(page.getByLabel('Task status', { exact: true }).locator('path')).toHaveAttribute('d', /^M4\.5 5v6M11\.5 11V6\.5/)
  await expect(ship).toBeEnabled()
  await expect(more).toBeFocused()
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(page.getByRole('main').getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Open task: Review sidebar changes', exact: true }) })).toContainText('#42')
})

test('cancelling the PR dialog does not push or ship', async ({ page }) => {
  await page.goto(fixture)
  await page.evaluate(() => {
    window.addEventListener('fixture:open-pr', () => { throw new Error('Unexpected PR creation') })
  })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await openPullRequest(page)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('button', { name: /^Ship( to |$)/ })).toBeEnabled()
  expect(errors).toEqual([])
})

for (const [platform, modifier] of [['darwin', 'Meta'], ['linux', 'Control']] as const) {
  test(`${modifier}-click opens an existing PR without selecting its task on ${platform}`, async ({ page }) => {
    await page.goto(`${fixture}&openPr=1&platform=${platform}`)
    await page.evaluate(() => {
      const urls: string[] = []
      Object.assign(window, { openedPullRequestUrls: urls })
      window.anvil.github.openUrl = async (url) => { urls.push(url) }
    })
    const board = page.getByRole('button', { name: 'Board', exact: true })
    const reviewTask = page.getByRole('main').getByRole('button', { name: 'Open task: Review sidebar changes', exact: true })
    await board.click()
    await reviewTask.dispatchEvent('click', modifier === 'Meta' ? { metaKey: true } : { ctrlKey: true })
    await expect(page.getByRole('heading', { name: 'Board', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as unknown as { openedPullRequestUrls: string[] }).openedPullRequestUrls))
      .toEqual(['https://github.com/developer/anvil/pull/42'])
    await reviewTask.click()
    await page.getByRole('dialog').getByRole('button', { name: 'Open output' }).click()
    await expect(page.getByRole('heading', { name: 'Review sidebar changes', exact: true })).toBeVisible()
    await board.click()
    await reviewTask.click({ button: 'right' })
    await expect(page.getByRole('menu', { name: 'Task actions', exact: true })).toBeVisible()
  })
}

for (const [query, message] of [
  ['prPreviewFailure', 'Add your GitHub token in Settings.'],
  ['prEmpty', 'There are no commits to propose against this remote branch.']
]) {
  test(`PR confirmation blocks submission for ${query}`, async ({ page }) => {
    await page.goto(`${fixture}&${query}=1`)
    await page.getByRole('tab', { name: /^Changes/ }).click()
    await openPullRequest(page)
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(message)
    await expect(dialog.getByRole('button', { name: 'Open PR', exact: true })).toBeDisabled()
  })
}

test('PR and drafting failures preserve editable user text', async ({ page }) => {
  await page.goto(`${fixture}&prFailure=1&prDraftFailure=1`)
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await openPullRequest(page)
  const dialog = page.getByRole('dialog')
  const title = dialog.getByRole('textbox', { name: 'Title', exact: true })
  await title.fill('Keep my title')
  await dialog.getByRole('button', { name: 'Generate PR title with Codex' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('The agent could not draft PR text.')
  await expect(title).toHaveValue('Keep my title')
  await dialog.getByRole('button', { name: 'Open PR', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('branch was pushed')
  await expect(title).toHaveValue('Keep my title')
  await expect(title).toBeEditable()
})
