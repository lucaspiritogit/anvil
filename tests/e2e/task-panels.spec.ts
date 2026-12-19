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
      await page.screenshot({ path: testInfo.outputPath('default-output.png') })
      await changesTab.click()
      await expect(changesTab).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByRole('region', { name: 'Code changes' })).toBeVisible()
      if (scenario === 'review') {
        await expect(page.getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
      } else {
        await expect(page.getByRole('region', { name: 'Code changes' }).getByText('No code changes.')).toBeVisible()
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
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await page.getByRole('main').getByRole('button', { name: 'Open task: Build streaming support', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Open output' }).click()
  await expect(page.getByRole('tab', { name: 'Output', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Changes/ })).toBeEnabled()
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await expect(page.getByRole('region', { name: 'Code changes' }).getByRole('status')).toContainText('Working')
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
  await page.getByRole('button', { name: /^Ship( to |$)/ }).click({ delay: 1500 })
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
  await expect(page.getByRole('tab', { name: 'Issues', exact: true })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: 'live', taskId: 'review', issueId: 'blocked', sequence: 5, ts: 2, stream: 'stdout', kind: 'output',
    category: 'message', text: 'Live blocked'
  } })))
  await expect(page.getByRole('log')).toContainText('Live blocked')
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await expect(page.getByRole('region', { name: 'src/sidebar.ts' })).toBeVisible()
})

for (const viewport of [{ width: 1440, height: 900, docked: true }, { width: 900, height: 600, docked: false }]) {
  test(`details panel toggles from the plan button at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await page.goto('/tests/e2e/fixture/?scenario=review')
    const issue = (id: string, title: string, status: string) => ({
      id, parentId: 'plan', title, description: '', checklist: [], validation: '', labels: [], priority: 'medium', dependencies: [], status
    })
    await page.evaluate((children) => {
      window.dispatchEvent(new CustomEvent('fixture:issues', { detail: { taskId: 'review', snapshot: {
        parent: { id: 'plan', anvilTaskId: 'review', title: 'Plan', description: '' }, children
      } } }))
      window.dispatchEvent(new Event('focus'))
    }, [issue('a', 'Map the sidebar', 'complete'), issue('b', 'Group tasks', 'working'), issue('c', 'Polish', 'queued')])

    const toggle = page.getByRole('button', { name: 'Plan 1/3', exact: true })
    await expect(toggle).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const details = page.getByRole('complementary', { name: 'Task details' })
    await expect(details).toHaveCount(0)

    await toggle.click()
    await expect(details).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(details.getByRole('region', { name: 'Plan' })).toContainText('Group tasks')
    await expect(details.getByRole('region', { name: 'Files touched' })).toContainText('src/sidebar.ts')
    await expect(details.getByRole('region', { name: 'Usage' })).toBeVisible()
    await expect(details.getByRole('region', { name: 'Run' })).toContainText('Machine')
    expect(await details.evaluate((element) => getComputedStyle(element).position)).toBe(viewport.docked ? 'relative' : 'absolute')
    await expect(page.getByRole('log', { name: 'Task output' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(details).toHaveCount(0)
    await toggle.click()
    await details.getByRole('button', { name: 'Close details' }).click()
    await expect(details).toHaveCount(0)
  })
}

test('checkpoint history supports forks and explicit restore scopes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 980 })
  await page.goto('/tests/e2e/fixture/?scenario=review&incremental')
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  const history = page.getByRole('region', { name: 'Checkpoints' })
  await history.getByRole('button', { name: 'Save checkpoint' }).click()
  await expect(history.getByText('Stage · implement')).toBeVisible()
  await history.getByRole('button', { name: 'Fork here' }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await history.getByRole('button', { name: 'Restore…' }).first().click()
  const scope = history.getByLabel('Restore scope')
  await expect(scope).toHaveValue('conversation')
  await scope.selectOption('files')
  await scope.selectOption('both')
  await expect(history.getByText(/A recovery checkpoint/)).toBeVisible()
  await history.getByRole('button', { name: 'Confirm restore' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('checkpoints.png') })
  await history.getByRole('button', { name: 'Confirm restore' }).click()
  await expect(scope).toHaveCount(0)
})

test('details button falls back to an icon without a plan', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=review')
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  const details = page.getByRole('complementary', { name: 'Task details' })
  await expect(details).toBeVisible()
  await expect(details.getByRole('region', { name: 'Plan' })).toHaveCount(0)
})
