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

test('the context ring opens a measured total with an estimated breakdown', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/tests/e2e/fixture/?replay=context-compaction&paused')
  const controls = page.getByRole('banner', { name: 'Replay controls' })
  await controls.getByLabel('Speed').selectOption('16')
  await controls.getByRole('button', { name: 'Play' }).click()
  await expect(controls.getByText('Complete')).toBeVisible({ timeout: 15000 })
  const ring = page.getByRole('button', { name: 'Context: 33% used' })
  await ring.click()
  await expect(ring).toHaveAttribute('aria-expanded', 'true')
  const panel = page.getByRole('complementary', { name: 'Context', exact: true })
  await expect(panel.getByRole('meter', { name: 'Context used' })).toHaveAttribute('aria-valuenow', '33')
  await expect(panel.getByText('Compacts automatically at 75%')).toBeVisible()
  const breakdown = panel.getByRole('region', { name: 'What fills it' })
  await expect(breakdown.getByText('Estimated')).toBeVisible()
  await expect(breakdown.getByRole('listitem').filter({ hasText: 'Shell output' })).toBeVisible()
  await expect(breakdown.getByRole('listitem').filter({ hasText: 'Everything else' })).toBeVisible()
  await expect(panel.getByRole('region', { name: 'Transcript growth' }).getByRole('group')).toHaveAttribute('aria-label', /1 compaction\./)
  await page.getByRole('tab', { name: /^Changes/ }).click()
  await panel.getByRole('region', { name: 'Largest items' }).getByRole('button').first().click()
  await expect(page.getByRole('tab', { name: 'Output', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('compacting from the context view shows its busy and error states', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&contextUsage')
  await page.evaluate(() => {
    window.anvil.tasks.compact = () => new Promise((_, reject) => setTimeout(() => reject(new Error('The agent refused to compact.')), 600))
  })
  await page.getByRole('button', { name: 'Context: 67% used' }).click()
  const panel = page.getByRole('complementary', { name: 'Context', exact: true })
  await panel.getByRole('button', { name: 'Compact', exact: true }).click()
  await expect(panel.getByRole('button', { name: 'Compacting…' })).toBeDisabled()
  await expect(panel.getByRole('alert')).toContainText('The agent refused to compact.')
  await expect(panel.getByRole('button', { name: 'Compact', exact: true })).toBeEnabled()
})

test('the header stays on one row with a long title at 800px', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 })
  await page.goto('/tests/e2e/fixture/?scenario=review&checks=1')
  await expect(page.getByRole('tablist', { name: 'Task panels' })).toBeVisible()
  await page.evaluate(async () => {
    const task = (await window.anvil.tasks.list()).find((item) => item.id === 'review')!
    window.dispatchEvent(new CustomEvent('fixture:task-updated', { detail: { ...task, title: 'Rework the sidebar grouping so that long session names never push controls away' } }))
  })
  const header = page.getByRole('main').locator('header').filter({ has: page.getByRole('tablist', { name: 'Task panels' }) })
  await expect(header.getByRole('heading', { level: 1 })).toContainText('Rework the sidebar grouping')
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(48)
  expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expect(header.getByRole('button', { name: 'More actions' })).toBeInViewport()
  await expect(header.getByRole('button', { name: 'Ship to main' })).toBeInViewport()
})
