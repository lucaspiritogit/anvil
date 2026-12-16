import { expect, test, type Page } from '@playwright/test'

async function captureSteering(page: Page): Promise<void> {
  await page.evaluate(() => {
    const requests: unknown[] = []
    Object.assign(window, { steeringRequests: requests })
    window.addEventListener('fixture:steering', (event) => requests.push((event as CustomEvent).detail))
  })
}

async function captureQueue(page: Page): Promise<void> {
  await page.evaluate(() => {
    const requests: unknown[] = []
    Object.assign(window, { queueRequests: requests })
    window.addEventListener('fixture:queue', (event) => requests.push((event as CustomEvent).detail))
  })
}

async function steeringRequests(page: Page): Promise<unknown[]> {
  return page.evaluate(() => (window as unknown as { steeringRequests: unknown[] }).steeringRequests)
}

for (const running of [false, true]) {
  test(`compact composer ${running ? 'steers an active turn' : 'continues a finished task'}`, async ({ page }) => {
    await page.goto(`/tests/e2e/fixture/?scenario=output&steering=1${running ? '&running=1' : ''}`)
    const composer = page.getByRole('form', { name: 'Steer task' })
    const input = composer.getByRole('textbox', { name: 'Message to agent' })
    await expect(input).toBeEnabled()
    await expect(input).toHaveAttribute('placeholder', running ? 'Message this task while it runs…' : 'Follow up…')
    await expect(composer.getByRole('combobox')).toHaveCount(0)
    await expect(composer.getByText(/thinking/)).toHaveCount(0)
    const submit = composer.getByRole('button', { name: running ? 'Steer message' : 'Send message' })
    await expect(submit).toBeDisabled()
    await expect(submit).toHaveText('')
    await expect(submit).toHaveAttribute('title', /↵/)
    await expect(composer.getByRole('button', { name: 'As new task' })).toHaveCount(0)
    const log = page.getByRole('log')
    const outputBounds = await log.boundingBox()
    const composerBounds = await composer.boundingBox()
    expect(composerBounds!.y).toBeLessThan(outputBounds!.y + outputBounds!.height)
    expect(composerBounds!.y + composerBounds!.height).toBeLessThanOrEqual(outputBounds!.y + outputBounds!.height + 1)
    const padding = await log.evaluate((element) => parseFloat(getComputedStyle(element).paddingBottom))
    expect(padding).toBeGreaterThanOrEqual(composerBounds!.height)
    await captureSteering(page)
    await input.fill('  Validate the empty state too  ')
    await input.press('Enter')
    await expect(composer.getByRole('button', { name: running ? 'Steer message' : 'Send message' })).toBeDisabled()
    await expect(input).toHaveValue('')
    expect(await steeringRequests(page)).toEqual([running
      ? { taskId: 'output', message: 'Validate the empty state too', mode: 'steer' }
      : { taskId: 'output', message: 'Validate the empty state too' }])
    const task = await page.evaluate(async () => (await window.anvil.tasks.list()).find((task) => task.id === 'output'))
    expect(task?.sessionId).toBe('latest-session')
    expect(task?.model).toBe('task-model')
    expect(task?.prompt).toBe('Layout test task')
    await expect(page.getByRole('heading', { name: 'Layout test task' })).toBeVisible()
  })
}

test('agents without live steering queue while running', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&unsupported=1&running=1')
  const composer = page.getByRole('form', { name: 'Steer task' })
  const input = composer.getByRole('textbox')
  await expect(input).toBeEnabled()
  await captureSteering(page)
  await input.fill('Resume the work')
  await expect(composer.getByRole('button', { name: 'Steer message' })).toHaveCount(0)
  await expect(composer.getByRole('button', { name: 'Queue message' })).toHaveText('')
  await expect(composer.getByRole('button', { name: 'Queue message' })).toHaveAttribute('title', /↵/)
  await input.press('Enter')
  await expect(input).toHaveValue('')
  expect(await steeringRequests(page)).toEqual([{ taskId: 'output', message: 'Resume the work', mode: 'queue' }])
  await expect(composer.getByRole('list', { name: 'Queued for after this turn' }).getByRole('button', { name: 'Open queued message: Resume the work' })).toBeVisible()
})

for (const size of [{ width: 900, height: 600 }, { width: 560, height: 520 }]) {
  test(`floating composer stays reachable at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1')
    const composer = page.getByRole('form', { name: 'Steer task' })
    const input = composer.getByRole('textbox', { name: 'Message to agent' })
    await expect(input).toBeVisible()
    await input.fill('Line one\nLine two\nLine three\nLine four')
    const send = composer.getByRole('button', { name: 'Steer message' })
    await expect(send).toBeEnabled()
    const bounds = await send.boundingBox()
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(size.height)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(size.width)
    await expect(composer.getByRole('button', { name: 'Attach file' })).toBeInViewport()
  })
}

test('sessions start the composer message as a new task in the session', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?sessions')
  await page.getByRole('button', { name: 'Open session: Roadmap and triage', exact: true }).click()
  const composer = page.getByRole('form', { name: 'Steer task' })
  const asNewTask = composer.getByRole('button', { name: 'As new task' })
  await expect(asNewTask).toBeDisabled()
  await composer.getByRole('textbox', { name: 'Message to agent' }).fill('Split the sidebar search')
  await asNewTask.click()
  await expect.poll(() => page.evaluate(() => window.composerTest.starts.map(({ parentTaskId, prompt }) => ({ parentTaskId, prompt }))))
    .toEqual([{ parentTaskId: 'session-roadmap', prompt: 'Split the sidebar search' }])
  await expect(composer.getByRole('textbox', { name: 'Message to agent' })).toHaveValue('')
})

test('running tasks without a session accept input and empty input offers stop', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&noSession=1&running=1')
  await expect(page.getByRole('textbox', { name: 'Message to agent' })).toBeEnabled()
  await expect(page.getByRole('form', { name: 'Steer task' }).getByRole('button', { name: 'Stop task' })).toBeEnabled()
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1')
  const input = page.getByRole('textbox', { name: 'Message to agent' })
  await input.fill('   ')
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled()
})

test('rejected steering preserves the draft and allows retry', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&steerFailure=1')
  const input = page.getByRole('textbox', { name: 'Message to agent' })
  await input.fill('Keep this instruction')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByRole('alert')).toHaveText('The agent rejected steering')
  await expect(input).toHaveValue('Keep this instruction')
  await expect(input).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled()
})

test('pending task shows its queued indicator and accepts a recovery prompt', async ({ page }, testInfo) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&pending=1')
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  const boardTask = page.getByRole('main').getByRole('button', { name: 'Open task: Layout test task', exact: true })
  const queuedIndicator = page.getByRole('main').getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Open task: Layout test task', exact: true }) }).getByTitle('Queued', { exact: true })
  await expect(queuedIndicator).toHaveClass(/text-idle/)
  await expect(queuedIndicator).toContainText('□')
  await boardTask.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Open output' }).click()
  const input = page.getByRole('textbox', { name: 'Message to agent' })
  await expect(input).toBeEnabled()
  await expect(input).toHaveAttribute('placeholder', 'Follow up…')
  await captureSteering(page)
  await input.fill('Fix the already running error')
  await page.screenshot({ path: testInfo.outputPath('pending-task.png') })
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(input).toHaveValue('')
  expect(await steeringRequests(page)).toEqual([{ taskId: 'output', message: 'Fix the already running error' }])
})

test('alt+enter and the queue button queue while running', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1')
  const composer = page.getByRole('form', { name: 'Steer task' })
  const input = composer.getByRole('textbox', { name: 'Message to agent' })
  const queueButton = composer.getByRole('button', { name: 'Queue message' })
  await expect(queueButton).toBeDisabled()
  await captureSteering(page)
  await input.fill('After this, add tests')
  await input.press('Alt+Enter')
  await expect(input).toHaveValue('')
  await input.fill('Then update docs')
  await queueButton.click()
  await expect(input).toHaveValue('')
  expect(await steeringRequests(page)).toEqual([
    { taskId: 'output', message: 'After this, add tests', mode: 'queue' },
    { taskId: 'output', message: 'Then update docs', mode: 'queue' }
  ])
  const chips = composer.getByRole('list', { name: 'Queued for after this turn' })
  await expect(chips.getByRole('button', { name: /^Open queued message/ })).toHaveText(['After this, add tests', 'Then update docs'])
})

test('queued chips open, edit, steer now, and remove', async ({ page }, testInfo) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1&queued=1')
  const composer = page.getByRole('form', { name: 'Steer task' })
  const chips = composer.getByRole('list', { name: 'Queued for after this turn' })
  const first = 'Also update the README with the new keyboard shortcuts once the tests pass'
  await expect(chips.getByRole('button', { name: /^Open queued message/ })).toHaveCount(2)
  await captureQueue(page)
  await chips.getByRole('button', { name: `Open queued message: ${first}` }).click()
  const detail = composer.getByRole('group', { name: 'Queued message' })
  await expect(detail).toContainText(first)
  await expect(detail).toContainText('#1 in the queue')
  await page.screenshot({ path: testInfo.outputPath('queued-chips.png') })
  await detail.getByRole('button', { name: 'edit' }).click()
  const editor = detail.getByRole('textbox', { name: 'Edit queued message' })
  await expect(editor).toHaveValue(first)
  await editor.fill('Update the README')
  await detail.getByRole('button', { name: 'save' }).click()
  await expect(detail).toHaveCount(0)
  await expect(chips.getByRole('button', { name: 'Open queued message: Update the README' })).toBeVisible()
  await chips.getByRole('button', { name: 'Steer now: Update the README' }).click()
  await expect(chips.getByRole('button', { name: 'Open queued message: Update the README' })).toHaveCount(0)
  await chips.getByRole('button', { name: 'Remove queued message: Run the e2e suite' }).click()
  await expect(composer.getByRole('region', { name: 'Queued messages' })).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { queueRequests: unknown[] }).queueRequests)).toEqual([
    { action: 'edit', taskId: 'output', id: 'queued-1', message: 'Update the README' },
    { action: 'steer', taskId: 'output', id: 'queued-1' },
    { action: 'remove', taskId: 'output', id: 'queued-2' }
  ])
})

test('queued chips hide steer now once the task stops', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&queued=1')
  const chips = page.getByRole('list', { name: 'Queued for after this turn' })
  await expect(chips.getByRole('button', { name: /^Remove queued message/ })).toHaveCount(2)
  await expect(chips.getByRole('button', { name: /^Steer now/ })).toHaveCount(0)
})

async function chooseTaskModel(page: Page, name: string): Promise<void> {
  const composer = page.getByRole('form', { name: 'Steer task' })
  await composer.getByRole('button', { name: /^Model: / }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose model', exact: true })
  await expect(dialog.getByRole('navigation', { name: 'Providers' })).toHaveCount(0)
  await dialog.getByRole('group', { name: 'Models', exact: true }).getByTitle(name, { exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

for (const viewport of [{ width: 520, height: 600 }, { width: 1100, height: 700 }]) {
  test(`queueing while running carries the chosen model at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1')
    const composer = page.getByRole('form', { name: 'Steer task' })
    const input = composer.getByRole('textbox', { name: 'Message to agent' })
    await expect(composer.getByRole('button', { name: 'Model: Task Model' })).toHaveAttribute('title', /Applies from the next turn/)
    await captureSteering(page)
    await chooseTaskModel(page, 'gpt-5-mini')
    await input.fill('Then tidy up')
    await expect(composer).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath('task-composer-running.png') })
    await input.press('Alt+Enter')
    await expect(input).toHaveValue('')
    expect(await steeringRequests(page)).toEqual([
      { taskId: 'output', message: 'Then tidy up', mode: 'queue', model: 'gpt-5-mini', reasoningEffort: 'high' }
    ])
    await composer.getByRole('button', { name: 'Open queued message: Then tidy up' }).click()
    await expect(composer.getByRole('group', { name: 'Queued message' })).toContainText('GPT 5.0 Mini')
  })
}

test('steer composer attaches files and keeps the draft across navigation', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1')
  const composer = page.getByRole('form', { name: 'Steer task' })
  const input = composer.getByRole('textbox', { name: 'Message to agent' })
  await input.fill('Half typed instruction')
  await composer.locator('input[type="file"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  const files = composer.getByRole('list', { name: 'File attachments' })
  await expect(files.getByText('notes.txt')).toBeVisible()

  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(composer).toHaveCount(0)
  await page.getByRole('main').getByRole('button', { name: 'Open task: Layout test task', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Open output' }).click()
  await expect(input).toHaveValue('Half typed instruction')
  await expect(files.getByText('notes.txt')).toBeVisible()

  await captureSteering(page)
  await input.press('Enter')
  await expect(input).toHaveValue('')
  await expect(files).toHaveCount(0)
  const [request] = await steeringRequests(page) as { message: string; mode: string; attachments: { filename: string; mimeType: string }[] }[]
  expect(request).toMatchObject({ message: 'Half typed instruction', mode: 'steer', attachments: [{ filename: 'notes.txt', mimeType: 'text/plain' }] })
})
