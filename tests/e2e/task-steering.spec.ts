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

test('reviews a full plan once in chat and submits the decision for that run', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1')
  await expect(page.getByRole('form', { name: 'Steer task' })).toBeVisible()
  await captureSteering(page)
  const log = page.getByRole('log', { name: 'Task output' })
  await expect(log).toHaveAttribute('aria-busy', 'false')
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const task = useStore.getState().tasks.find(task => task.id === 'output')!
    const plan = '**Review the migration**\n\n' + Array.from({ length: 40 }, (_, i) => '- Step ' + i).join('\n')
    useStore.getState().applyTaskUpdate({
      ...task, status: 'pending', endedAt: 100, deliveryStatus: 'unavailable',
      factoryRun: { id: 'factory', name: 'Factory', revision: 'v1', stage: 'plan', waitingFor: plan, gateKind: 'approval' }
    })
    for (const [id, category, text] of [['plan', 'message', plan + '\nANVIL_GATE 1'], ['wait', 'system', 'Waiting for your reply: ' + plan]]) {
      window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
        taskId: task.id, id, text, category, ts: Date.now(), stream: 'stdout', kind: 'output'
      } }))
    }
  })
  const review = log.getByRole('region', { name: 'Review plan' })
  await expect(log.locator('[data-event-id="plan"]')).toContainText('Step 39')
  await expect(page.getByText('Review the migration')).toHaveCount(1)
  expect(await review.evaluate(el => el.clientHeight > el.closest('[role="log"]')!.clientHeight)).toBe(true)
  await review.getByRole('button', { name: 'Request changes' }).click()
  await review.getByRole('textbox', { name: 'Revision feedback' }).fill('Revise step 2')
  await review.getByRole('button', { name: 'Back', exact: true }).click()
  await review.getByRole('button', { name: 'Approve plan' }).click()
  await expect.poll(() => steeringRequests(page)).toEqual([{ taskId: 'output', message: 'Approve', gateOpenedAt: 100, gateDecision: 'approve' }])
  await expect(review).toHaveCount(0)
})

test('shows how much of the request a plan covers', async ({ page }, info) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1')
  await expect(page.getByRole('form', { name: 'Steer task' })).toBeVisible()
  const review = page.getByRole('region', { name: 'Review plan' })
  const show = (run: object) => page.evaluate(async run => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const task = useStore.getState().tasks.find(task => task.id === 'output')!
    useStore.getState().applyTaskUpdate({
      ...task, status: 'pending', endedAt: 100, deliveryStatus: 'unavailable',
      factoryRun: { id: 'factory', name: 'Factory', revision: 'v1', stage: 'plan', gateKind: 'approval',
        waitingFor: '**Plan: build the importer**\n\n1. Schema and storage\n2. Import API\n3. Upload page\n4. Error reports\n\nValidate with `npm test`.', ...run }
    })
  }, run)
  const capture = (name: string) => review.locator('..').screenshot({ path: info.outputPath(name + '.png') })
  await show({ slicePlan: { included: ['Schema and storage'], omitted: ['Import API', 'Upload page', 'Error reports'] } })
  await expect(review).toContainText('Covers 1 of 4 slices')
  await expect(review).toContainText('Left out: Import API, Upload page, Error reports')
  await capture('partial')
  await page.screenshot({ path: info.outputPath('page.png') })
  await show({ slicePlan: { included: ['Import API', 'Upload page', 'Error reports'], omitted: [] }, slices: [{ title: 'Schema and storage', status: 'done' }] })
  await expect(review).toContainText('Covers all 4 slices, 1 already built')
  await expect(review).not.toContainText('Left out')
  await capture('full')
  await show({
    slicePlan: { included: ['Storage', 'Upload form'], omitted: ['Error reports'], replaced: [{ title: 'Upload page', by: ['Upload form'] }] },
    slices: [{ title: 'Schema', status: 'done' }, { title: 'Import API', status: 'approved' }, { title: 'Upload page', status: 'approved' }]
  })
  await expect(review).toContainText('Covers 3 of 5 slices, 1 already built')
  await expect(review).toContainText('Left out: Error reports, Import API')
  await expect(review).toContainText('Replaced: Upload page → Upload form')
  await capture('replanned')
  await page.screenshot({ path: info.outputPath('replanned-page.png') })
  await show({ slicePlan: 'unstated' })
  await expect(review).toContainText('Slice coverage not stated')
  await capture('unstated')
  await show({})
  await expect(review).toContainText('build the importer')
  await expect(review).not.toContainText('slice')
})

test('shows a plan with an earlier progress message once and keeps the composer open for messages', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1')
  await expect(page.getByRole('form', { name: 'Steer task' })).toBeVisible()
  await captureSteering(page)
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const task = useStore.getState().tasks.find(task => task.id === 'output')!
    const messages = ['Checking the toolchain first.', '**Plan: build the importer**']
    const waitingFor = messages.join('\n')
    useStore.getState().applyTaskUpdate({
      ...task, status: 'pending', endedAt: 100, deliveryStatus: 'unavailable',
      factoryRun: { id: 'factory', name: 'Factory', revision: 'v1', stage: 'plan', waitingFor, gateKind: 'approval' }
    })
    for (const [id, category, text] of [['progress', 'message', messages[0]], ['plan', 'message', messages[1]], ['wait', 'system', 'Waiting for your reply: ' + waitingFor]]) {
      window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
        taskId: task.id, id, text, category, ts: Date.now(), stream: 'stdout', kind: 'output'
      } }))
    }
  })
  await expect(page.getByRole('region', { name: 'Review plan' }).getByRole('button', { name: 'Approve plan' })).toBeVisible()
  await expect(page.getByText('Plan: build the importer')).toHaveCount(1)
  const input = page.getByRole('form', { name: 'Steer task' }).getByRole('textbox', { name: 'Message to agent' })
  await expect(input).toHaveAttribute('placeholder', 'Ask about the plan or say what should change…')
  await input.fill('Why SQLite?')
  await input.press('Enter')
  await expect.poll(() => steeringRequests(page)).toEqual([{ taskId: 'output', message: 'Why SQLite?' }])
})

test('takes session plan feedback above the composer and targets the child run', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/tests/e2e/fixture/?scenario=output&sessions&steering=1&task=session-roadmap')
  const log = page.getByRole('log', { name: 'Task output' })
  await expect(log).toBeVisible()
  await captureSteering(page)
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    const task = useStore.getState().tasks.find(task => task.id === 'running')!
    useStore.getState().applyTaskUpdate({
      ...task, status: 'pending', endedAt: 101, deliveryStatus: 'unavailable',
      factoryRun: { id: 'factory', name: 'Factory', revision: 'v1', stage: 'plan', waitingFor: 'Update the sidebar', gateKind: 'approval' }
    })
  })
  const review = page.getByRole('region', { name: 'Needs you' }).getByRole('region', { name: 'Review plan' })
  await expect(log.getByRole('region', { name: 'Review plan' })).toHaveCount(0)
  await expect(review).toContainText('Update the sidebar')
  await expect(page.getByRole('region', { name: 'Active runs' })).toHaveCount(0)
  await page.getByRole('button', { name: /^Session overview · / }).click()
  const runs = page.getByRole('complementary', { name: 'Session overview' }).getByRole('region', { name: 'Active runs' })
  await expect(runs.getByRole('article', { name: 'Build streaming support' })).toBeVisible()
  await expect(runs).not.toContainText('Update the sidebar')
  await page.keyboard.press('Escape')
  await expect(runs).toHaveCount(0)
  const reply = page.getByRole('form', { name: 'Reply to task' }).getByRole('textbox', { name: 'Message to agent' })
  await expect(reply).toHaveAttribute('placeholder', 'Ask about the plan or say what should change…')
  await reply.fill('Include keyboard navigation')
  await reply.press('Enter')
  await expect.poll(() => steeringRequests(page)).toEqual([{ taskId: 'running', message: 'Include keyboard navigation' }])
})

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
    const stop = composer.getByRole('button', { name: 'Stop task' })
    if (running) {
      await expect(stop).toBeEnabled()
      await expect(submit).toHaveCount(0)
      await input.fill('Draft')
      await expect(stop).toBeEnabled()
      await expect(submit).toBeEnabled()
    } else {
      await expect(stop).toHaveCount(0)
      await expect(submit).toBeDisabled()
    }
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
    if (running) await expect(submit).toHaveCount(0)
    else await expect(submit).toBeDisabled()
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
  await expect(queuedIndicator.locator('svg')).toHaveAttribute('data-glyph', 'queued')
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
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()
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
