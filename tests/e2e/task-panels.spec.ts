import { expect, test } from '@playwright/test'

for (const viewport of [{ width: 1280, height: 900 }, { width: 900, height: 500 }]) {
  for (const scenario of ['output', 'review']) {
    test(`task opens Output with Changes available at ${viewport.width}px, ${scenario}`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport)
      await page.goto(`/tests/e2e/fixture/?scenario=${scenario}`)
      const outputTab = page.getByRole('tab', { name: 'Output', exact: true })
      const changesTab = page.getByRole('tab', { name: /^Changes/ })
      await expect(outputTab).toBeVisible()
      await expect(outputTab).toHaveAttribute('aria-selected', 'true')
      await expect(changesTab).toBeVisible()
      await expect(changesTab).toBeEnabled()
      if (scenario === 'output') await expect(changesTab).toHaveText('Changes 0')
      await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()
      await expect(page.getByRole('region', { name: 'Code changes' })).toBeHidden()
      await expect(page.locator('[data-diff-file]')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('default-output.png') })
      await changesTab.click()
      await expect(changesTab).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByRole('region', { name: 'Code changes' })).toBeVisible()
      if (scenario === 'review') {
        await expect(page.getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
      } else {
        await expect(page.getByText(/No code changes to ship\.|There is no diff available to ship\./)).toBeVisible()
      }
      await outputTab.click()
      await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()
      if (scenario === 'review') await expect(page.locator('[data-diff-file]')).not.toHaveCount(0)
    })
  }
}

test('switching to another task resets the active tab to Output', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=review')
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await page.getByRole('button', { name: /Build streaming support/ }).click()
  await expect(page.getByRole('tab', { name: 'Output', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Changes/ })).toBeEnabled()
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await expect(page.getByText('The task diff will appear here when the agent finishes.')).toBeVisible()
})

test('completed local tasks ship and push their scoped changes', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=review')
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    useStore.setState((state) => ({
      tasks: state.tasks.map((task) => task.id === 'review'
        ? { ...task, checkoutMode: 'local', reviewPaths: ['src/sidebar.ts', 'README.md'] }
        : task)
    }))
    window.addEventListener('fixture:ship', (event) => {
      Object.assign(window, { lastShip: (event as CustomEvent).detail })
    })
  })

  await expect(page.getByRole('button', { name: /^Ship( to |$)/ })).toBeVisible()
  await page.getByRole('button', { name: /^Ship( to |$)/ }).click({ delay: 1000 })
  await expect(page.getByRole('button', { name: /^Ship( to |$)/ })).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { lastShip: unknown }).lastShip)).toEqual({ taskId: 'review', push: true })
  await expect(page.getByRole('button', { name: 'Push', exact: true })).toHaveCount(0)
  await expect(page.getByText('Shipped & pushed', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await expect(page.getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
})

test('ship message drafts fail without losing the typed message', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=review&commitDraftFailure=1')
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    useStore.setState((state) => ({
      tasks: state.tasks.map((task) => task.id === 'review'
        ? { ...task, checkoutMode: 'local', reviewPaths: ['src/sidebar.ts'] }
        : task)
    }))
  })
  await page.getByRole('button', { name: 'More ship actions' }).click()
  await page.getByRole('menuitem', { name: 'Ship with message…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Ship & push', exact: true })
  const message = dialog.getByRole('textbox', { name: 'Commit message', exact: true })
  await message.fill('Keep my message')
  await dialog.getByRole('button', { name: 'Generate commit message with Codex' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('The agent could not draft a commit message.')
  await expect(message).toHaveValue('Keep my message')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('button', { name: /^Ship( to |$)/ })).toBeEnabled()
})

test('stale child selection renders its owner with continuous output', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=review')
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const read = window.anvil.tasks.eventsPage
    window.anvil.tasks.eventsPage = async (input) => {
      const page = await read(input)
      const events = [...page.events, ...['working', 'blocked'].map((issueId) => ({
        id: issueId, issueId, taskId: input.taskId, sequence: issueId === 'working' ? 3 : 4, ts: 1, stream: 'stdout' as const, kind: 'output' as const,
        category: 'message' as const, text: `Saved ${issueId} result`
      }))]
      return { ...page, events, newestCursor: { taskId: input.taskId, sequence: 4 } }
    }
    useStore.getState().showHome()
    useStore.setState({ view: { kind: 'task', taskId: 'review', issueId: 'removed-child' }, eventsByTask: {} })
  })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Review sidebar changes')
  await expect(page.getByRole('log')).toContainText('Saved working result')
  await expect(page.getByRole('log')).toContainText('Saved blocked result')
  await expect(page.getByRole('button', { name: 'Open task: Review sidebar changes', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('tab', { name: 'Issues', exact: true })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: 'live', taskId: 'review', issueId: 'blocked', sequence: 5, ts: 2, stream: 'stdout', kind: 'output',
    category: 'message', text: 'Live blocked'
  } })))
  await expect(page.getByRole('log')).toContainText('Live blocked')
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await expect(page.getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
})
